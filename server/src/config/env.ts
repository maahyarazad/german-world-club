import { z } from 'zod'
import { readServiceAccount } from '../modules/push/service-account.ts'

/**
 * Environment configuration.
 *
 * Constitution (Technology & Security Baseline): "Configuration MUST be
 * validated at startup, and an invalid value MUST prevent boot rather than
 * degrade behaviour." So this module throws; it never falls back.
 */

const bool = z.enum(['true', 'false']).transform((v) => v === 'true')
const int = (d) => z.coerce.number().int().positive().default(d)

/**
 * TRUST_PROXY is the one setting where both directions of error are dangerous:
 *   too low  -> every request keys to the proxy's address, so per-address rate
 *               limits treat the whole internet as one client and do nothing
 *   `true`   -> a client can forge X-Forwarded-For and bypass every limit
 * It must equal the real number of proxy hops, which only the deployment knows.
 */
const trustProxy = z
  .string()
  .refine((v) => v === 'false' || /^\d+$/.test(v), {
    message: 'must be a hop count (e.g. "1") or "false" — never "true", which lets a client forge X-Forwarded-For',
  })
  .transform((v) => (v === 'false' ? false : Number(v)))

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(3000),
    LOG_LEVEL: z.enum(['silent', 'fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    // Off by default: the redis plugin then registers no client and falls back
    // to per-process rate limits and an in-memory session denylist. The flag,
    // not the presence of REDIS_URL, decides — so a URL left in .env does not
    // quietly turn Redis on. Production refuses `false` (below).
    // A boolean default, not 'false': zod 4 returns a default as the *output*
    // without running the transform, and the string 'false' is truthy.
    REDIS_ENABLED: bool.default(false),
    REDIS_URL: z.string().min(1).optional(),

    JWT_PRIVATE_KEY: z.string().optional(),
    JWT_PUBLIC_KEY: z.string().optional(),

    // Deployment preconditions — see the production refinement below.
    CANONICAL_ORIGIN: z.string().url().optional(),
    // Comma-separated allowlist for the mobile app and any separately-hosted
    // client. An allowlist rather than a wildcard, because these routes carry
    // credentials (http-conventions.md §3).
    CORS_ORIGINS: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined)),
    TRUST_PROXY: trustProxy.optional(),
    KEEP_ALIVE_TIMEOUT_MS: int(72000),

    REQUEST_TIMEOUT_MS: int(30000),

    // Server fault records stored per minute, per instance (feature 012,
    // research R3). Beyond it faults are counted, not stored: a dependency
    // outage makes every request fail at once, and recording each one would add
    // load to the database at exactly the moment it can least take it.
    SERVER_FAULTS_PER_MINUTE: int(60),
    CONNECTION_TIMEOUT_MS: int(35000),

    MEDIA_STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    MEDIA_LOCAL_PATH: z.string().default('./var/media'),
    // Where uploaded media is kept on the server's disk (modules/media/local_storage.ts).
    FILE_STORAGE_PATH: z.string().default('./file_storage'),
    MEDIA_MAX_BYTES: int(26214400),
    MEDIA_MAX_PIXELS: int(50000000),
    // The per-account stored-byte quota (FR-063). A business quota, so it is
    // enforced through the transactional counter primitive, never the limiter.
    MEDIA_ACCOUNT_QUOTA_BYTES: int(1073741824),
    MEDIA_S3_BUCKET: z.string().optional(),
    MEDIA_S3_ENDPOINT: z.string().url().optional(),
    MEDIA_S3_REGION: z.string().default('us-east-1'),
    MEDIA_S3_ACCESS_KEY_ID: z.string().optional(),
    MEDIA_S3_SECRET_ACCESS_KEY: z.string().optional(),

    // --- SMSGlobal (OTP delivery, §6.2) ---------------------------------
    // Absent, OTP sends are logged and refused rather than silently skipped:
    // a second factor that quietly does not send is not a second factor.
    SMSGLOBAL_API_KEY: z.string().optional(),
    SMSGLOBAL_API_SECRET: z.string().optional(),
    SMSGLOBAL_ORIGIN: z.string().default('B P'),
    // Development only (feature 027): print the one-time code in the terminal as
    // well as sending the SMS (the email verification code is printed the same way,
    // decorators/mail.ts), and do not fail sign-in when the provider refuses
    // (a seeded member's number is fake). ON by default when NODE_ENV is
    // development, off everywhere else; `SMS_DEV_LOG=false` turns it off in
    // development. Production refuses to boot with it set (below), because a code
    // in a terminal is a code anyone with the terminal can use.
    SMS_DEV_LOG: bool.optional(),
    // Outbound SMS country policy (integrations/sms-country-policy.ts). Both
    // optional and read once at boot. SMS_BLOCKED_COUNTRIES is dialing codes
    // and REPLACES the shipped sanctions denylist, so a code can be removed as
    // well as added; SMS_ALLOWED_COUNTRIES is ISO alpha-2 and NARROWS the
    // allowlist. An invalid entry is logged and skipped, never fatal.
    SMS_BLOCKED_COUNTRIES: z.string().optional(),
    SMS_ALLOWED_COUNTRIES: z.string().optional(),

    // --- Mail (SMTP, through nodemailer) --------------------------------
    // All optional: without SMTP_HOST the mail.deliver job cannot send, and
    // queued mail waits in mail_outbox, retrying with backoff, until it can.
    // The email verification code is never queued, so without SMTP it cannot
    // be sent at all (503) — except in development, where it is logged.
    // Port 465 means TLS from the first byte; any other port upgrades with
    // STARTTLS. MAIL_FROM defaults to SMTP_USER.
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: int(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z.string().optional(),

    // --- Push notifications ---------------------------------------------
    // Expo needs no server credential unless the project enables enhanced
    // security. FCM needs a service account: either a key file named by
    // FCM_SERVICE_ACCOUNT_FILE (git-ignored, never committed; feature 044) or
    // the three values below. The file wins when both are set. There is no
    // default path on purpose: see push/service-account.ts.
    EXPO_ACCESS_TOKEN: z.string().optional(),
    FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
    FCM_PROJECT_ID: z.string().optional(),
    FCM_CLIENT_EMAIL: z.string().optional(),
    FCM_PRIVATE_KEY: z.string().optional(),

    // --- App links for referral links (feature 018, research R9) -----------
    // What /.well-known/* answers so a tapped https://<host>/r/CODE opens the
    // app instead of the browser. Neither is a boot precondition: the landing
    // page at /r/CODE works without them, so an unset value degrades to "opens
    // in the browser" rather than to a server that will not start.
    // The iOS app id is <Team ID>.<bundle id>; the default is the shipped app's.
    APPLE_APP_ID: z.string().regex(/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/).default('YQFY6269ZL.com.buenapublica.germanworldclub'),
    ANDROID_APP_PACKAGE: z.string().default('com.buenapublica.germanworldclub'),
    // SHA-256 signing-certificate fingerprints from EAS credentials, comma
    // separated (`AB:CD:…`). Unset: /.well-known/assetlinks.json answers 404 and
    // Android opens the link in the browser.
    ANDROID_APP_CERT_SHA256: z
      .string()
      .optional()
      .transform((v) => (v ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
      .pipe(z.array(z.string().regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/, 'must be a colon-separated SHA-256 fingerprint'))),

    // Retrieval-augmented answering (pgai). The embeddings live in whichever
    // database pgai was installed into, which need not be the application's —
    // so this is separate from DATABASE_URL and falls back to it rather than
    // being guessed.
    RAG_DATABASE_URL: z.string().min(1).optional(),
    // Optional, so an ordinary boot without it still works and the route
    // answers 503 while naming the gap in the log.
    ANTHROPIC_API_KEY: z.string().optional(),
    OLLAMA_HOST: z.string().url().default('http://host.docker.internal:11434'),
    RAG_MODEL: z.string().default('claude-sonnet-4-5'),
    RAG_EMBED_MODEL: z.string().default('nomic-embed-text'),
  })
  // Production has no safe default for the three settings that must agree with
  // infrastructure. Boot fails rather than guessing (plan.md Risk 4).
  .superRefine((v, ctx) => {
    if (v.NODE_ENV !== 'production') return
    for (const key of ['CANONICAL_ORIGIN', 'TRUST_PROXY', 'REDIS_URL', 'JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY']) {
      if (v[key] === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} has no safe default and must be set in production`,
        })
      }
    }
    if (v.SMS_DEV_LOG) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_DEV_LOG'],
        message: 'SMS_DEV_LOG must not be set in production: it prints one-time codes in the terminal',
      })
    }
    // 07-rate-limit would refuse too, but only after half the app has booted;
    // saying it here names the variable. Across N instances the fallbacks grant
    // N× every rate limit and let a revoked session live out its access token.
    if (!v.REDIS_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['REDIS_ENABLED'],
        message: 'REDIS_ENABLED must be "true" in production: without Redis, rate limits and session revocation are per-instance',
      })
    }
  })
  /**
   * Push credentials (feature 011, research R8, FR-030).
   *
   * Production needs EXPO_ACCESS_TOKEN because the Expo project runs with
   * enhanced push security: without the token every send is refused, and the
   * outbox would quietly fill with failed deliveries instead of the process
   * saying so at boot.
   *
   * FCM is all or nothing, in every environment. Two of the three set is a
   * typo, not a choice, and the symptom would be every `fcm` device failing
   * with "credentials are not configured" while the config looks filled in.
   */
  .superRefine((v, ctx) => {
    if (v.NODE_ENV === 'production' && !v.EXPO_ACCESS_TOKEN) {
      ctx.addIssue({
        code: 'custom',
        path: ['EXPO_ACCESS_TOKEN'],
        message: 'EXPO_ACCESS_TOKEN must be set in production (enhanced push security refuses unsigned sends)',
      })
    }
    if (v.FCM_SERVICE_ACCOUNT_FILE) {
      // Refused at boot, naming the path and never the contents: a key file
      // that cannot be read would otherwise surface as every FCM send failing.
      try {
        readServiceAccount(v.FCM_SERVICE_ACCOUNT_FILE)
      } catch (err) {
        ctx.addIssue({ code: 'custom', path: ['FCM_SERVICE_ACCOUNT_FILE'], message: (err as Error).message })
      }
      return
    }
    const fcm = ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY'] as const
    const set = fcm.filter((key) => Boolean(v[key]))
    if (set.length > 0 && set.length < fcm.length) {
      for (const key of fcm.filter((k) => !set.includes(k))) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} is unset while ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} set — FCM needs all three or none`,
        })
      }
    }
  })
  // Enabled with nowhere to connect is a typo, not a choice — refused in every
  // environment rather than silently running on the in-memory fallbacks.
  .refine((v) => !v.REDIS_ENABLED || v.REDIS_URL !== undefined, {
    message: 'REDIS_URL must be set when REDIS_ENABLED is "true"',
    path: ['REDIS_URL'],
  })
  // connectionTimeout must outlast requestTimeout, or the socket closes before
  // the request-level timeout can produce its 408.
  .refine((v) => v.CONNECTION_TIMEOUT_MS > v.REQUEST_TIMEOUT_MS, {
    message: 'CONNECTION_TIMEOUT_MS must exceed REQUEST_TIMEOUT_MS',
    path: ['CONNECTION_TIMEOUT_MS'],
  })

export function loadEnv(source = process.env) {
  const result = schema.safeParse(source)
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`)
  }
  const env = result.data
  return Object.freeze({
    ...env,
    // Resolved here, after validation, so "unset" can mean different things.
    SMS_DEV_LOG: env.SMS_DEV_LOG ?? env.NODE_ENV === 'development',
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    // Development convenience only; production already failed above if unset.
    canonicalOrigin: env.CANONICAL_ORIGIN ?? `http://localhost:${env.PORT}`,
    trustProxy: env.TRUST_PROXY ?? false,
  })
}

export { bool }
