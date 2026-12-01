import { Expo } from 'expo-server-sdk'
import type { ExpoPushMessage, ExpoPushReceipt, ExpoPushTicket } from 'expo-server-sdk'
import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import type { Message, Messaging } from 'firebase-admin/messaging'
import { readServiceAccount } from './service-account.ts'

/**
 * The push transports (feature 011; originally PUSH-NOTIFICATION-BLUEPRINT.md §3.2).
 *
 * Two providers. Each device row carries a `provider` of `expo` or `fcm`, and
 * the dispatcher sends each batch to exactly one of them. **Never send an Expo
 * token to FCM or the reverse** — it hard-fails per token, and the symptom is
 * "push is broken for one cohort of users", which is a long way from the cause.
 *
 * Implemented over `expo-server-sdk` and `firebase-admin` (feature 044), the
 * same two libraries the club's production sender uses. This file was
 * originally hand-written over `undici`; that was reversed so the transport
 * behaves like the sender already proven in production. The SDKs stay behind
 * `PushTransport`: the outbox, the claim/`sending` state and the outcome
 * classification below are unchanged, and the clients are injectable so a
 * suite needs no network.
 *
 * **Outcomes are classified, not just counted** (research R2). The dispatcher
 * guarantees at most one push per device, so it must know which failures prove
 * the provider did *not* accept a message (safe to retry) and which leave that
 * unknown (never resent):
 *
 *   sent     the provider accepted it; `providerRef` is the Expo ticket id
 *   failed   the provider refused this message; `permanent` = the token is dead
 *   retry    the provider refused the whole request (429/5xx), no connection
 *            was made, or the breaker is open — nothing was accepted
 *   unknown  the request may have been accepted (a timeout, a reset mid-way)
 */

export type PushProvider = 'expo' | 'fcm'

/** Arbitrary payload the client receives; every value is stringified below. */
export type PushData = Record<string, unknown>

/** One message for one device. */
export type PushMessage = {
  token: string
  title: string
  body: string
  data: Record<string, string>
}

export type MessageOutcome =
  | { status: 'sent'; providerRef: string | null }
  | { status: 'failed'; error: string; permanent: boolean }
  /** `notAttempted`: the breaker was open and nothing was sent, so no attempt is spent. */
  | { status: 'retry'; error: string; notAttempted?: boolean }
  | { status: 'unknown'; error: string }

export type ReceiptOutcome =
  | { status: 'ok' }
  | { status: 'error'; error: string; permanent: boolean }

/** What the dispatcher and the receipts job talk to. Injectable, so suites need no network. */
export type PushTransport = {
  /** Outcomes in the same order as `messages`. Never throws. */
  send(provider: PushProvider, messages: readonly PushMessage[]): Promise<MessageOutcome[]>
  /** Expo receipts by ticket id. Ids absent from the result are not ready yet. */
  receipts(ids: readonly string[]): Promise<Record<string, ReceiptOutcome>>
}

/** A breaker, as far as this module is concerned: `app.breakers.<name>`. */
export type BreakerLike = { run<T>(fn: (signal?: AbortSignal) => Promise<T>): Promise<T> }

/** Transport credentials, read from the validated environment. */
export type PushConfig = {
  expoAccessToken?: string
  /** A service-account key file (feature 044). Wins over the three fields below. */
  fcmServiceAccountFile?: string
  fcmProjectId?: string
  fcmClientEmail?: string
  fcmPrivateKey?: string
}

/** `catch` binds unknown under strict; this is the one place that unwraps it. */
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Expo accepts at most 100 messages per send request. */
export const EXPO_CHUNK = 100

// Defined once in @gwc/contracts (feature 012) so the app's development log
// masks a token exactly as the server does. Imported for use below, and
// re-exported for existing callers.
import { tokenPreview } from '@gwc/contracts/push'
export { tokenPreview }

/**
 * Remove every push token from provider text before it is stored or logged.
 *
 * Expo's ticket errors quote the token ("ExponentPushToken[…] is not a
 * registered push notification recipient"). Stored as-is, the delivery history
 * would become a second copy of every dead token, which FR-029 forbids.
 */
export function redactTokens(text: string, tokens: readonly string[] = []): string {
  let out = text.replace(/Expo(?:nent)?PushToken\[[^\]]*\]/g, '[token]')
  for (const token of tokens) if (token.length >= 8) out = out.split(token).join('[token]')
  return out.slice(0, 500)
}

/**
 * Every value in `data` must be a string.
 *
 * FCM rejects non-string data values outright; Expo is lenient, which is worse,
 * because the client then has to handle both shapes and iOS silently drops the
 * payload. Normalised once, here, so neither client ever has to ask.
 */
export function normalizeData(data: PushData = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]))
}

const chunk = <T,>(items: readonly T[], size: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** A whole-request refusal. `statusCode` lets the breaker's errorFilter tell 4xx from 5xx. */
export class ProviderHttpError extends Error {
  readonly statusCode: number
  constructor(provider: PushProvider, statusCode: number, detail = '') {
    super(`${provider} answered HTTP ${statusCode}${detail ? `: ${detail}` : ''}`)
    this.name = 'ProviderHttpError'
    this.statusCode = statusCode
  }
}

/**
 * Connection failures that happen before a single byte of the request is
 * written. Only these — not a timeout, not a reset — prove nothing was sent.
 */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CONNECT',
])

/**
 * Decide whether a thrown request error proves the message was not accepted.
 *
 * Unwraps the breaker's DependencyUnavailableError to its cause. An open
 * breaker ran nothing at all, so it is a retry; a breaker *timeout* abandoned
 * a request that may well have landed, so it is not.
 */
export function classifyRequestError(
  err: unknown,
): { status: 'retry'; error: string; notAttempted?: boolean } | { status: 'unknown'; error: string } {
  const seen = new Set<unknown>()
  let current: any = err
  while (current && !seen.has(current)) {
    seen.add(current)
    if (current.code === 'EOPENBREAKER') return { status: 'retry', error: 'circuit open', notAttempted: true }
    // ProviderHttpError, or an SDK error that carries the HTTP status it saw.
    const statusCode = current instanceof ProviderHttpError ? current.statusCode : current.statusCode
    if (typeof statusCode === 'number') {
      const retryable = statusCode === 429 || statusCode >= 500
      return { status: retryable ? 'retry' : 'unknown', error: current.message ?? `HTTP ${statusCode}` }
    }
    if (typeof current.code === 'string' && NOT_CONNECTED.has(current.code)) {
      return { status: 'retry', error: current.code }
    }
    current = current.cause
  }
  return { status: 'unknown', error: messageOf(err) }
}

// ---- Expo -------------------------------------------------------------------

/** The slice of `expo-server-sdk`'s `Expo` this file uses, so a suite can inject a fake. */
export type ExpoClientLike = Pick<
  Expo,
  'sendPushNotificationsAsync' | 'getPushNotificationReceiptsAsync' | 'chunkPushNotificationReceiptIds'
>

export type SendExpoOptions = {
  messages: readonly PushMessage[]
  /** Required in production: the project runs with enhanced push security (R8). */
  accessToken?: string
  client?: ExpoClientLike
  breaker?: BreakerLike
}

const makeExpo = (accessToken?: string): ExpoClientLike => new Expo(accessToken ? { accessToken } : {})
const runWith = (breaker?: BreakerLike) =>
  breaker ? <T,>(fn: () => Promise<T>) => breaker.run(fn) : <T,>(fn: () => Promise<T>) => fn()

/** An SDK error that proves the whole request was refused for a reason retrying cannot fix. */
const isClientRefusal = (err: unknown): err is { statusCode: number; message: string } => {
  const status = (err as { statusCode?: unknown } | null)?.statusCode
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429
}

/**
 * Send any number of messages to Expo, 100 per request, one request in flight.
 *
 * Chunked here, in order, rather than by the SDK's `chunkPushNotifications`:
 * outcomes are matched to messages by position, and this keeps that guarantee
 * independent of how the SDK groups messages.
 */
export async function sendExpo({
  messages, accessToken, client = makeExpo(accessToken), breaker,
}: SendExpoOptions): Promise<MessageOutcome[]> {
  const outcomes: MessageOutcome[] = []
  const run = runWith(breaker)

  for (const batch of chunk(messages, EXPO_CHUNK)) {
    const tokens = batch.map((m) => m.token)
    try {
      const tickets: ExpoPushTicket[] = await run(() =>
        client.sendPushNotificationsAsync(batch.map((m): ExpoPushMessage => ({
          to: m.token,
          title: m.title,
          body: m.body,
          data: m.data,
          sound: 'default',
          // Without it Expo delivers at default priority and Android may hold
          // the message while the phone is dozing. The club's production
          // sender sets it for the same reason.
          priority: 'high',
          // Android 8+ shows nothing on a channel that does not exist; the
          // app creates 'default' before it asks for permission (R9).
          channelId: 'default',
        }))),
      )

      batch.forEach((_message, index) => {
        const ticket = tickets[index]
        if (ticket?.status === 'ok') {
          outcomes.push({ status: 'sent', providerRef: ticket.id ?? null })
          return
        }
        const details = ticket && ticket.status === 'error' ? ticket.details : undefined
        outcomes.push({
          status: 'failed',
          permanent: details?.error === 'DeviceNotRegistered',
          error: redactTokens(
            details?.error ?? (ticket && ticket.status === 'error' ? ticket.message : '') ?? 'no ticket returned',
            tokens,
          ) || 'no ticket returned',
        })
      })
    } catch (err) {
      if (isClientRefusal(err)) {
        // A whole-request refusal such as bad credentials. Retrying the same
        // request cannot help, and each device's failure should say why.
        for (const _ of batch) {
          outcomes.push({ status: 'failed', permanent: false, error: redactTokens(err.message, tokens) })
        }
        continue
      }
      const outcome = classifyRequestError(err)
      for (const _ of batch) outcomes.push({ ...outcome, error: redactTokens(outcome.error, tokens) })
    }
  }
  return outcomes
}

/**
 * Fetch Expo receipts for ticket ids (research R6).
 *
 * A ticket only says Expo accepted the message; the receipt says whether Apple
 * or Google did. `DeviceNotRegistered` usually shows up here rather than on the
 * ticket, which is why this job exists at all.
 */
export async function fetchExpoReceipts({
  ids, accessToken, client = makeExpo(accessToken), breaker,
}: { ids: readonly string[]; accessToken?: string; client?: ExpoClientLike; breaker?: BreakerLike }) {
  const out: Record<string, ReceiptOutcome> = {}
  const run = runWith(breaker)

  for (const batch of client.chunkPushNotificationReceiptIds([...ids])) {
    const data: Record<string, ExpoPushReceipt> = await run(() => client.getPushNotificationReceiptsAsync(batch))
    for (const [id, receipt] of Object.entries(data)) {
      out[id] = receipt.status === 'ok'
        ? { status: 'ok' }
        : {
            status: 'error',
            permanent: receipt.details?.error === 'DeviceNotRegistered',
            error: redactTokens(receipt.details?.error ?? receipt.message ?? 'receipt error'),
          }
    }
  }
  return out
}

// ---- FCM --------------------------------------------------------------------

/** The slice of firebase-admin's `Messaging` this file uses, so a suite can inject a fake. */
export type FcmMessagingLike = Pick<Messaging, 'sendEach'>

/** `sendEach` accepts at most 500 messages per call. */
export const FCM_CHUNK = 500

/**
 * Per-message FCM error codes, sorted by what they prove.
 *
 * `permanent` — the token is dead (uninstalled or malformed): stop sending to it.
 * `retry` — FCM refused for load: nothing was delivered, so resending is safe.
 * `messaging/internal-error` is deliberately in neither: FCM may have
 * accepted the message, so it is `unknown` and never resent.
 */
const FCM_PERMANENT = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
])
const FCM_RETRY = new Set([
  'messaging/server-unavailable',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/topics-message-rate-exceeded',
  'messaging/quota-exceeded',
])

/** The named app keeps the club's sender clear of any default firebase-admin app. */
const FCM_APP_NAME = 'gwc-push'

/**
 * The firebase-admin client, built on first use from the key file or the three
 * environment values. Lazy, so a laptop or a test without a key boots fine and
 * only fails (as `failed`, below) when something actually tries to send.
 */
function createFcmMessaging(config: PushConfig): FcmMessagingLike | null {
  const account = config.fcmServiceAccountFile
    ? readServiceAccount(config.fcmServiceAccountFile)
    : config.fcmProjectId && config.fcmClientEmail && config.fcmPrivateKey
      ? {
          projectId: config.fcmProjectId,
          clientEmail: config.fcmClientEmail,
          // An environment variable cannot hold a real newline in every shell.
          privateKey: config.fcmPrivateKey.replace(/\\n/g, '\n'),
        }
      : null
  if (!account) return null
  const app = getApps().find((a) => a.name === FCM_APP_NAME)
    ?? initializeApp({ credential: cert(account) }, FCM_APP_NAME)
  return getMessaging(app)
}

export type SendFcmOptions = {
  messages: readonly PushMessage[]
  /** Built lazily; `null` means FCM is not configured at all. */
  messaging: () => FcmMessagingLike | null
  breaker?: BreakerLike
}

export async function sendFcm({ messages, messaging, breaker }: SendFcmOptions): Promise<MessageOutcome[]> {
  let client: FcmMessagingLike | null
  try {
    client = messaging()
  } catch (err) {
    // A key file that cannot be read: failed, not retried — waiting fixes nothing.
    return messages.map(() => ({ status: 'failed', permanent: false, error: messageOf(err).slice(0, 200) }))
  }
  if (!client) {
    // env.ts refuses a partial set at boot, so this is "no FCM at all". Failed,
    // not retried: no amount of waiting configures credentials.
    return messages.map(() => ({ status: 'failed', permanent: false, error: 'FCM credentials are not configured' }))
  }
  const fcm = client
  const run = runWith(breaker)
  const outcomes: MessageOutcome[] = []

  for (const batch of chunk(messages, FCM_CHUNK)) {
    const tokens = batch.map((m) => m.token)
    try {
      const response = await run(() =>
        fcm.sendEach(batch.map((m): Message => ({
          token: m.token,
          notification: { title: m.title, body: m.body },
          data: m.data,
          android: { priority: 'high', notification: { sound: 'default', channelId: 'default' } },
          apns: { payload: { aps: { sound: 'default' } } },
        }))),
      )
      batch.forEach((_message, index) => {
        const item = response.responses[index]
        if (item?.success) {
          outcomes.push({ status: 'sent', providerRef: item.messageId ?? null })
          return
        }
        const code = item?.error?.code ?? ''
        const text = redactTokens(item?.error?.message ?? code ?? 'no response returned', tokens)
        if (FCM_PERMANENT.has(code)) outcomes.push({ status: 'failed', permanent: true, error: 'UNREGISTERED' })
        else if (FCM_RETRY.has(code)) outcomes.push({ status: 'retry', error: text })
        else if (code === 'messaging/internal-error' || !item) outcomes.push({ status: 'unknown', error: text })
        else outcomes.push({ status: 'failed', permanent: false, error: text })
      })
    } catch (err) {
      const outcome = classifyRequestError(err)
      for (const _ of batch) outcomes.push({ ...outcome, error: redactTokens(outcome.error, tokens) })
    }
  }
  return outcomes
}

// ---- Transports -------------------------------------------------------------

/**
 * The real transport, each provider behind its own breaker (research R7).
 *
 * `breakers` is `app.breakers`; absent (a unit test), calls run bare. `expo`
 * and `fcm` inject fake clients so a suite needs no network.
 */
export function createPushTransport({
  config = {}, breakers, expo, fcm,
}: {
  config?: PushConfig
  breakers?: Record<string, BreakerLike>
  expo?: ExpoClientLike
  fcm?: FcmMessagingLike
} = {}): PushTransport {
  const expoClient = expo ?? makeExpo(config.expoAccessToken)
  // Built once, on the first FCM send. A throw (an unreadable key) is not
  // cached, so fixing the file takes effect without a restart.
  let built: FcmMessagingLike | null | undefined
  const messaging = () => {
    if (fcm) return fcm
    if (built === undefined) built = createFcmMessaging(config)
    return built
  }

  return {
    async send(provider, messages) {
      if (messages.length === 0) return []
      if (provider === 'expo') {
        return sendExpo({ messages, accessToken: config.expoAccessToken, client: expoClient, breaker: breakers?.pushExpo })
      }
      return sendFcm({ messages, messaging, breaker: breakers?.pushFcm })
    },
    async receipts(ids) {
      if (ids.length === 0) return {}
      return fetchExpoReceipts({ ids, client: expoClient, breaker: breakers?.pushExpo })
    },
  }
}

/**
 * Development without credentials: log what would have been sent (research R8).
 *
 * The same bargain queued mail makes in development — onboarding and staff
 * sends can be finished on a laptop. Only the token *preview* is logged; the
 * token itself never reaches a log line (tests/ops/logging-redaction.test.ts).
 */
export function createLoggingTransport(log: { info(obj: object, msg: string): void }): PushTransport {
  return {
    async send(provider, messages) {
      for (const message of messages) {
        log.info(
          { provider, tokenPreview: tokenPreview(message.token), title: message.title, data: message.data },
          'push (logging transport): would send',
        )
      }
      return messages.map(() => ({ status: 'sent', providerRef: null }))
    },
    async receipts() {
      return {}
    },
  }
}
