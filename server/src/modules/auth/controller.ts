import { COOKIES } from '@gwc/contracts/auth'
import { PROBLEMS } from '@gwc/contracts/errors'
import { forbidden } from '../../authz/require-permission.ts'
import { signIn } from './application/sign-in.ts'
import { verifyOtp } from './application/verify-otp.ts'
import { loadOtpResendContext, resendOtp } from './application/resend-otp.ts'
import { refresh } from './application/refresh.ts'
import { signOut } from './application/sign-out.ts'
import { requestPasswordReset } from './application/request-password-reset.ts'
import { resolveResetContext, requestPasswordResetCode } from './application/request-password-reset-code.ts'
import { confirmPasswordResetCode } from './application/confirm-password-reset-code.ts'
import type { ResetContext } from './application/request-password-reset-code.ts'
import type { PasswordResetCodeConfirm, PasswordResetCodeRequest } from '@gwc/contracts/password-reset'
import { confirmPasswordReset } from './application/confirm-password-reset.ts'
import { loadMe } from './application/me.ts'
import { loadSession } from './application/session.ts'
import { setAuthCookies, clearAuthCookies, setBrowserCookie } from './cookies.ts'
import { readOrIssueBrowserId } from './browser-id.ts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { GwcApp } from '../../app.ts'

/** What the password-reset-by-code handlers read from the request (feature 043). */
type PasswordResetRequestShape = {
  /** `unknown`, as the route's request has it; narrowed where it is read, because the schema has validated it. */
  body: unknown
  deadlineSignal: AbortSignal
  resetContext?: ResetContext
  otpPhoneKey?: string
}
type PasswordResetReplyShape = {
  /** True once something has already answered (the deadline guard may have). */
  sent: boolean
  code(statusCode: number): { send(payload: unknown): unknown }
  send(payload: unknown): unknown
}

/** Gated and credential responses are never cached — by a browser or a proxy. */
const NO_STORE = 'private, no-store'

/** A member signing in from a device is on mobile; anyone else is a browser. */
const faceFor = (body) => (body?.deviceId ? 'mobile' : 'web')

/**
 * Every handler here does the same three things and nothing else: pull plain
 * data out of `request`, call an `application/*` function with `app` plus
 * that data, and shape the result into cookies/headers/status on `reply`.
 * None of the actual auth rules live in this file — see `application/`.
 */
export function createAuthController(app: GwcApp) {
  const secureCookies = app.env.isProduction

  return {
    csrf: async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', NO_STORE)
      return reply.send({ csrfToken: reply.generateCsrf() })
    },

    signIn: async (request: FastifyRequest, reply: FastifyReply) => {
      const { email, password, deviceId, deviceLabel, keepSignedIn } = request.body
      const face = faceFor(request.body)
      // A browser gets an id of its own so each browser is one entry in the
      // member's device list; a phone already has one.
      const browser = face === 'web' ? readOrIssueBrowserId(request.cookies?.[COOKIES.browser]) : null
      const result = await signIn(app, {
        email, password, deviceId, deviceLabel, face, browserKey: browser?.key,
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        requestId: request.id,
        signal: request.deadlineSignal,
      })

      if (result.outcome === 'authenticated') {
        if (result.face === 'web') {
          setAuthCookies(reply, {
            accessToken: result.token, refreshToken: result.refreshToken, secure: secureCookies,
            persistent: keepSignedIn !== false,
          })
          if (browser?.issued) setBrowserCookie(reply, { id: browser.id, secure: secureCookies })
          return reply.send({ outcome: 'authenticated', expiresIn: result.expiresIn, principal: result.principal })
        }
        return reply.send({
          outcome: 'authenticated',
          accessToken: result.token,
          refreshToken: result.refreshToken,
          expiresIn: result.expiresIn,
          principal: result.principal,
        })
      }

      return reply.send(result)
    },

    verifyOtp: async (request: FastifyRequest, reply: FastifyReply) => {
      const { challengeId, code, deviceId, deviceLabel } = request.body
      const result = await verifyOtp(app, {
        challengeId, code, deviceId, deviceLabel,
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        requestId: request.id,
        signal: request.deadlineSignal,
      })
      return reply.send(result)
    },

    /** `preHandler` for POST /auth/otp/resend — loads the rate-limit key before the limiter runs. */
    loadOtpResendPreHandler: async (request: FastifyRequest) => {
      const { challenge, phoneKey } = await loadOtpResendContext(app, request.body?.challengeId, request.deadlineSignal)
      request.otpChallenge = challenge
      request.otpPhoneKey = phoneKey
    },

    resendOtp: async (request: FastifyRequest, reply: FastifyReply) => {
      const result = await resendOtp(app, {
        challenge: request.otpChallenge,
        phoneKey: request.otpPhoneKey,
        signal: request.deadlineSignal,
      })
      // The deadline guard may already have answered while the send ran; a
      // second answer is the "Reply was already sent" error, not a response.
      if (reply.sent) return reply
      if (result.outcome === 'too_soon') {
        reply.header('retry-after', String(result.retryAfter))
        throw forbidden(PROBLEMS.RATE_LIMITED, `Wait ${result.retryAfter}s before requesting another code.`)
      }
      return reply.code(202).send({
        resent: result.resent, cooldownSeconds: result.cooldownSeconds, challengeId: result.challengeId,
      })
    },

    refresh: async (request: FastifyRequest, reply: FastifyReply) => {
      const presented = request.body?.refreshToken ?? request.cookies?.[COOKIES.refresh]
      const face = request.body?.refreshToken ? 'mobile' : 'web'
      const result = await refresh(app, { presented, face, requestId: request.id })

      if (result.outcome === 'missing') throw result.problem
      if (result.outcome === 'replayed' || result.outcome === 'invalid') {
        clearAuthCookies(reply)
        throw result.problem
      }

      if (result.face === 'web') {
        // Renewed as the kind of session it is: a session opened without "Keep me
        // signed in" stays a browser-session cookie. No `keep` cookie at all (a
        // session from before it existed) counts as kept, so nobody is signed out
        // by this change.
        setAuthCookies(reply, {
          accessToken: result.token, refreshToken: result.refreshToken, secure: secureCookies,
          persistent: request.cookies?.[COOKIES.keep] !== '0',
        })
        return reply.send({ expiresIn: result.expiresIn })
      }
      return reply.send({ accessToken: result.token, refreshToken: result.refreshToken, expiresIn: result.expiresIn })
    },

    signOut: async (request: FastifyRequest, reply: FastifyReply) => {
      await signOut(app, { principal: request.principal, requestId: request.id })
      clearAuthCookies(reply)
      return reply.code(204).send()
    },

    /**
     * Staff sign out through the same mechanism, declared separately because a
     * route's audience is part of its posture and cannot be two things at
     * once. Ending your own session is not a privilege on the settings
     * module, so this route authenticates as any staff principal and audits
     * nothing beyond what `signOut` itself would — matching the original
     * behaviour of never writing a `session_revoked` audit entry here.
     */
    staffSignOut: async (request: FastifyRequest, reply: FastifyReply) => {
      await signOut(app, { principal: request.principal, requestId: request.id, audit: false })
      clearAuthCookies(reply)
      return reply.code(204).send()
    },

    me: async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', NO_STORE)
      const result = await loadMe(app, { principal: request.principal, signal: request.deadlineSignal })
      return reply.send(result)
    },

    session: async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', NO_STORE)
      const result = await loadSession(app, {
        principal: request.principal,
        permissions: request.permissions,
        signal: request.deadlineSignal,
      })
      return reply.send(result)
    },

    requestPasswordReset: async (request: FastifyRequest, reply: FastifyReply) => {
      const result = await requestPasswordReset(app, { email: request.body.email, signal: request.deadlineSignal })
      return reply.code(202).send(result)
    },

    /**
     * `preHandler` for POST /auth/password-reset/code (feature 043): resolves the member
     * and the limiter's key BEFORE the per-number limiter runs, the same pattern as
     * `loadOtpResendPreHandler`. The key is the member's number, which is not in the body.
     */
    // Typed by the shape each handler actually reads, not by `FastifyRequest` (whose default
    // generics do not match this app's HTTP/2 server, which is why every other registration in
    // routes.ts carries a type error): a structural parameter is assignable to the route's own
    // request type, so a new route adds none.
    loadPasswordResetPreHandler: async (request: PasswordResetRequestShape) => {
      const body = request.body as PasswordResetCodeRequest
      const context = await resolveResetContext(
        app, 'email' in body ? { email: body.email } : { mobile: body.mobile }, request.deadlineSignal,
      )
      request.resetContext = context
      request.otpPhoneKey = context.phoneKey
    },

    requestPasswordResetCode: async (request: PasswordResetRequestShape, reply: PasswordResetReplyShape) => {
      const result = await requestPasswordResetCode(app, {
        context: request.resetContext!,
        deviceId: (request.body as PasswordResetCodeRequest).deviceId,
      })
      // The deadline guard may already have answered; a second answer is an error, not a response.
      if (reply.sent) return reply
      return reply.code(202).send(result)
    },

    /** Complete a reset with the texted code and a new password (feature 043); see the application function. */
    confirmPasswordResetCode: async (request: { body: unknown; id: string }, reply: PasswordResetReplyShape) => {
      const result = await confirmPasswordResetCode(app, {
        ...(request.body as PasswordResetCodeConfirm),
        requestId: request.id,
      })
      return reply.send(result)
    },

    confirmPasswordReset: async (request: FastifyRequest, reply: FastifyReply) => {
      // No try/catch here: an invalid/expired token throws before any
      // session is touched, and the original behaviour never clears cookies
      // on that path — only a successful reset does, because it is the one
      // that revokes every session.
      const result = await confirmPasswordReset(app, {
        token: request.body.token,
        password: request.body.password,
        requestId: request.id,
      })
      clearAuthCookies(reply)
      return reply.send(result)
    },
  }
}
