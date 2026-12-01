import { COOKIES, ACCESS_TOKEN_TTL_SECONDS, REFRESH_TTL_DAYS } from '@gwc/contracts/auth'
/**
 * Just the two reply methods used, structurally. The auth controller holds a
 * bare FastifyReply and the onboarding controller the app's HTTP/2-typed
 * GwcReply (types/handlers.ts); both satisfy this, and neither needs a cast.
 */
type CookieReply = {
  setCookie(name: string, value: string, options: Record<string, unknown>): unknown
  clearCookie(name: string, options: Record<string, unknown>): unknown
}

/**
 * The browser face's session cookies.
 *
 * Shared by sign-in and by onboarding's mobile verification, which opens a
 * session too. Two copies of these options would drift — and the one that
 * drifted would be the one nobody tested on a real browser.
 */
export function setAuthCookies(
  reply: CookieReply,
  { accessToken, refreshToken, secure, persistent = true }:
    { accessToken: string; refreshToken?: string | null; secure: boolean; persistent?: boolean },
) {
  // `persistent: false` ("Keep me signed in" unticked) writes every cookie
  // WITHOUT a lifetime, which makes it a browser-session cookie: closing the
  // browser ends the session. The server-side session and refresh token keep
  // their own expiry either way.
  const lifetime = (seconds: number) => (persistent ? { maxAge: seconds } : {})
  reply.setCookie(COOKIES.access, accessToken, {
    httpOnly: true, secure, sameSite: 'lax', path: '/', ...lifetime(ACCESS_TOKEN_TTL_SECONDS),
  })
  if (refreshToken) {
    // Scoped to the one path that consumes it, and SameSite=Strict: a refresh
    // token is the credential that outlives the browser session, so it
    // travels as narrowly as possible.
    reply.setCookie(COOKIES.refresh, refreshToken, {
      httpOnly: true, secure, sameSite: 'strict', path: '/auth/refresh',
      ...lifetime(REFRESH_TTL_DAYS.web * 86_400),
    })
    // Which kind of session this is, so the next refresh renews it the same way.
    // Same path and lifetime as the refresh cookie it describes; carries no credential.
    reply.setCookie(COOKIES.keep, persistent ? '1' : '0', {
      httpOnly: true, secure, sameSite: 'strict', path: '/auth/refresh',
      ...lifetime(REFRESH_TTL_DAYS.web * 86_400),
    })
  }
}

export function clearAuthCookies(reply: CookieReply) {
  reply.clearCookie(COOKIES.access, { path: '/' })
  reply.clearCookie(COOKIES.refresh, { path: '/auth/refresh' })
  reply.clearCookie(COOKIES.keep, { path: '/auth/refresh' })
}

/**
 * The browser's own id (feature 026), so each browser is one entry in the
 * member's device list. Long-lived on purpose — it names a browser, it is not a
 * credential — and scoped to /auth, where it is read at sign-in. httpOnly so
 * a script cannot read it; losing it only makes the browser a new entry.
 */
export function setBrowserCookie(reply: CookieReply, { id, secure }: { id: string; secure: boolean }) {
  reply.setCookie(COOKIES.browser, id, {
    httpOnly: true, secure, sameSite: 'lax', path: '/auth', maxAge: 400 * 86_400,
  })
}
