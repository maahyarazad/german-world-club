/**
 * The HTTP client every suite uses: `fetch` with a cookie jar and CSRF handling, and no redirect followed behind a test's back.
 * (T105 adds the recording of every response's SHAPE here, so the same suite run against two servers can be compared.)
 *
 * CSRF (`contracts/auth-interop.md` §5, double submit): an UNSAFE request that carries the access or refresh cookie and no bearer
 * token must present `x-csrf-token`, which `GET /auth/csrf` returns together with the `gwc_csrf` secret cookie. By default this client
 * does it for you (`csrf: 'auto'`); a test of the refusal sends `csrf: 'none'` or a wrong value.
 */
import { requireBase } from './servers.ts'

export const COOKIE = { access: 'gwc_at', refresh: 'gwc_rt', csrf: 'gwc_csrf', browser: 'gwc_bid', keep: 'gwc_keep' } as const

export type Csrf = 'auto' | 'none' | { token: string }

export type RequestOptions = {
  headers?: Record<string, string>
  /** An object is sent as JSON; a string or bytes as they are. */
  body?: unknown
  /** `Bearer` token (without the prefix). */
  bearer?: string
  csrf?: Csrf
  /** Do not send the jar's cookies. */
  noCookies?: boolean
  signal?: AbortSignal
}

export type Reply = {
  status: number
  headers: Headers
  text: string
  /** The parsed body, or `undefined` when it is empty or not JSON. */
  json: unknown
  setCookies: string[]
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** `name=value; Path=...; HttpOnly` → `{ name, value, attributes }`; `Max-Age=0` or a past `Expires` deletes. */
export function parseSetCookie(line: string): { name: string; value: string; deleted: boolean; attributes: Map<string, string> } {
  const [pair = '', ...rest] = line.split(';')
  const eq = pair.indexOf('=')
  const attributes = new Map<string, string>()
  for (const part of rest) {
    const i = part.indexOf('=')
    attributes.set((i < 0 ? part : part.slice(0, i)).trim().toLowerCase(), i < 0 ? '' : part.slice(i + 1).trim())
  }
  const expires = attributes.get('expires')
  const deleted = attributes.get('max-age') === '0' || (expires !== undefined && Date.parse(expires) < Date.now())
  return { name: pair.slice(0, eq).trim(), value: decodeURIComponent(pair.slice(eq + 1).trim()), deleted, attributes }
}

export class Client {
  readonly jar = new Map<string, string>()
  readonly base: string
  private csrfToken: string | undefined

  constructor(base: string = requireBase()) { this.base = base }

  cookie(name: string): string | undefined { return this.jar.get(name) }

  /** A client holding the cookies of another one (a second tab of the same browser). */
  fork(): Client {
    const copy = new Client(this.base)
    for (const [k, v] of this.jar) copy.jar.set(k, v)
    copy.csrfToken = this.csrfToken
    return copy
  }

  private absorb(setCookies: string[]): void {
    for (const line of setCookies) {
      const cookie = parseSetCookie(line)
      if (cookie.deleted || cookie.value === '') this.jar.delete(cookie.name)
      else this.jar.set(cookie.name, cookie.value)
    }
  }

  /** Fetches (and remembers) the CSRF token, which also sets the secret cookie the server will compare it with. */
  async fetchCsrf(): Promise<string> {
    const reply = await this.send('GET', '/auth/csrf', { csrf: 'none' })
    const token = (reply.json as { csrfToken?: unknown } | undefined)?.csrfToken
    if (typeof token !== 'string') throw new Error(`GET /auth/csrf did not answer a token (status ${reply.status})`)
    this.csrfToken = token
    return token
  }

  async send(method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers }
    const cookieBorne = !options.noCookies && (this.jar.has(COOKIE.access) || this.jar.has(COOKIE.refresh))
    const csrf = options.csrf ?? 'auto'

    if (options.bearer !== undefined) headers.authorization = `Bearer ${options.bearer}`
    if (UNSAFE.has(method) && cookieBorne && options.bearer === undefined) {
      if (typeof csrf === 'object') headers['x-csrf-token'] = csrf.token
      else if (csrf === 'auto') headers['x-csrf-token'] = this.csrfToken ?? (await this.fetchCsrf())
    }
    if (!options.noCookies && this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ')

    let body: BodyInit | undefined
    if (options.body !== undefined) {
      if (typeof options.body === 'string' || options.body instanceof Uint8Array) body = options.body as BodyInit
      else { body = JSON.stringify(options.body); headers['content-type'] ??= 'application/json' }
    }

    const response = await fetch(this.base + path, { method, headers, body, redirect: 'manual', signal: options.signal })
    const text = await response.text()
    let json: unknown
    try { json = text === '' ? undefined : JSON.parse(text) } catch { json = undefined }
    const setCookies = response.headers.getSetCookie()
    this.absorb(setCookies)
    return { status: response.status, headers: response.headers, text, json, setCookies }
  }

  get(path: string, options?: RequestOptions) { return this.send('GET', path, options) }
  post(path: string, body?: unknown, options: RequestOptions = {}) { return this.send('POST', path, { ...options, body }) }
  put(path: string, body?: unknown, options: RequestOptions = {}) { return this.send('PUT', path, { ...options, body }) }
  patch(path: string, body?: unknown, options: RequestOptions = {}) { return this.send('PATCH', path, { ...options, body }) }
  delete(path: string, options?: RequestOptions) { return this.send('DELETE', path, options) }
}
