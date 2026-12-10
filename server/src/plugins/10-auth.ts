import fp from 'fastify-plugin'
import { PROBLEMS } from '@gwc/contracts/errors'
import { COOKIES } from '@gwc/contracts/auth'
import { query } from '../db/query.ts'
import { createDenylist, loadSession } from '../modules/auth/sessions.ts'
import { createPermissionResolver } from '../authz/permissions.ts'
import { makeRequirePermission, forbidden } from '../authz/require-permission.ts'
import type { FastifyRequest } from 'fastify'
import type { GwcApp } from '../app.ts'
import type { Problem } from '@gwc/contracts/errors'

/**
 * Authentication, and the member-side gates (FR-003, FR-010, FR-011, FR-012).
 *
 * This plugin turns a verified token into `request.principal` and then decides
 * whether that principal may proceed *at all* — status, email confirmation,
 * device approval, session revocation. It runs before Layer 1, because a
 * suspended account should never reach a permission check.
 *
 * Every one of these reads live state. None of them is a token claim, for the
 * same reason permissions are not: a member can be locked between sign-in and
 * their next request, and the next request is when it must take effect.
 */

/** The token audience each route audience expects. */
const TOKEN_AUDIENCE: Readonly<Record<string, string>> = Object.freeze({
  member: 'member',
  staff: 'admin',
  // Organisation principals ride the same session machinery — one map entry
  // each, rather than a parallel auth system that would duplicate session
  // uniqueness, the denylist and the revocation window.
  merchant: 'merchant',
  partner: 'partner',
})

/** §3.2's state machine, with the remedy each refusal carries. */
const STATUS_REFUSAL: Readonly<Record<string, { problem: Problem; detail: string }>> = Object.freeze({
  locked: { problem: PROBLEMS.ACCOUNT_LOCKED, detail: 'This account is locked. Please contact support.' },
  inactive: { problem: PROBLEMS.ACCOUNT_INACTIVE, detail: 'This account is inactive. Reset your password to reactivate it.' },
  ended: { problem: PROBLEMS.MEMBERSHIP_ENDED, detail: 'This membership has ended.' },
})

export default fp(
  async function auth(app: GwcApp) {
    const denylist = createDenylist(app.redis)
    const permissions = createPermissionResolver(app.pg)

    app.decorate('denylist', denylist)
    app.decorate('permissions', permissions)
    app.decorateRequest('principal', null)
    app.decorateRequest('permissions', null)

    /** One place every denial is recorded from, so FR-015 cannot be half-applied. */
    app.decorate('auditDenial', async (request: FastifyRequest, { requiredPermission = null, targetType = null, targetId = null, reason = null } = {}) => {
      try {
        await app.audit({
          action: 'permission_denied',
          outcome: 'denied',
          requestId: request.id,
          actorId: request.principal?.id ?? null,
          actorKind: request.principal?.kind ?? null,
          targetType,
          targetId,
          requiredPermission,
          detail: reason ? { reason } : null,
        })
      } catch (err) {
        // An audit failure must not convert a clean 403 into a 500; the denial
        // still stands and the write failure is itself logged.
        request.log.error({ err }, 'audit write failed')
      }
    })

    /**
     * The session behind a token, or null when it has ended. The denylist
     * closes the window between a revocation and the token's own expiry
     * (`ACCESS_TOKEN_TTL_SECONDS`); the row is the record. Shared by `authenticate` and
     * `peekViewer`, so "signed in" means one thing.
     */
    async function liveSession(sid: string, signal?: AbortSignal) {
      if (await denylist.has(sid)) return null
      const session = await loadSession(app.pg, sid, { signal })
      return session && session.revoked_at === null ? session : null
    }

    /** Load the live member row behind a token. */
    async function loadMember(memberId: string, signal?: AbortSignal) {
      // LEFT JOIN: most members never applied (invited, legacy), and for them
      // `application_state` is NULL — which gates nothing.
      const { rows } = await query(
        app.pg,
        // `city_id` is read here, per request, and never from the token: a change made on
        // another device applies to the next request on this one (feature 050).
        `SELECT m.id, m.email_confirmed_at, m.status, m.display_name, m.permissions,
                a.state AS application_state,
                p.completed_at AS profiling_completed_at,
                c.city_id
           FROM members m
           LEFT JOIN membership_applications a ON a.member_id = m.id
           LEFT JOIN member_profiling p ON p.member_id = m.id
           LEFT JOIN member_cities c ON c.member_id = m.id
          WHERE m.id = $1`,
        [memberId],
        { signal },
      )
      return rows[0] ?? null
    }

    /**
     * The authentication preHandler. Registered per route by `app.authenticate`
     * rather than globally, so a public route costs nothing.
     */
    app.decorate('authenticate', async function authenticate(request) {
      const auth = request.routeOptions?.config?.auth
      if (!auth || auth.audience === 'public') return

      const expected = TOKEN_AUDIENCE[String(auth.audience)]

      let claims
      try {
        claims = await app.verifyAccessToken(request, expected!)
      } catch (err) {
        // A member token on a staff route fails HERE — at verification, before
        // any handler — which is what FR-003 asks for.
        //
        // It is a 403, not a 401: the credential is valid, it simply is not for
        // this audience. Answering 401 would invite the client to re-
        // authenticate, which cannot help, and would blur the distinction
        // http-conventions.md §2 draws between the two.
        if ((err as { code?: string })?.code === 'FST_JWT_BAD_AUDIENCE') {
          await app.auditDenial(request, { requiredPermission: `audience:${expected}`, reason: 'audience-mismatch' })
          throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'This credential is not valid for this interface.')
        }
        throw forbidden(PROBLEMS.UNAUTHENTICATED, 'A valid access token is required.')
      }

      const session = await liveSession(String(claims.sid), request.deadlineSignal)
      if (!session) throw forbidden(PROBLEMS.SESSION_REVOKED, 'This session has been ended.')

      request.principal = {
        id: String(claims.sub),
        kind: String(claims.aud),
        sid: claims.sid,
        deviceId: session.device_id ?? null,
      }

      if (claims.aud === 'member') {
        await applyMemberGates(request, auth)
      } else if (claims.aud === 'merchant' || claims.aud === 'partner') {
        await applyOrganisationGates(request)
      }
    })

    /**
     * The organisation equivalent of the member state gates.
     *
     * It exists for the same reason: an access token outlives the state it was
     * issued against. A principal suspended, or an organisation whose contract
     * ended, five minutes after signing in still holds a valid token for
     * another ten, and sign-in checks alone would honour it.
     *
     * It also attaches `organisationId`, which every organisation-scoped query
     * filters on. Reading it here — from the database, per request — rather
     * than from the token is the same rule the rest of the server follows:
     * authorization is never read from the token.
     */
    async function applyOrganisationGates(request: FastifyRequest) {
      // authenticate() has already run and set this; the gates are only
      // reached on an authenticated route.
      const principal = request.principal!
      const { rows } = await query(
        app.pg,
        `SELECT ou.id, ou.status, ou.role, ou.display_name,
                o.id AS organisation_id, o.kind, o.status AS organisation_status
           FROM organisation_users ou
           JOIN organisations o ON o.id = ou.organisation_id
          WHERE ou.id = $1`,
        [principal.id],
        { signal: request.deadlineSignal },
      )
      const row = rows[0]
      if (!row) throw forbidden(PROBLEMS.SESSION_REVOKED, 'This account no longer exists.')

      const refusal = STATUS_REFUSAL[String(row.status)]
      if (refusal) throw forbidden(refusal.problem, refusal.detail)

      // A suspended or ended organisation takes its people with it. The
      // alternative — leaving them signed in against a dead contract — is the
      // state §5 says must not exist.
      //
      // `pending` is let through, matching sign-in (`sign-in.ts` admits it on
      // purpose): an organisation being onboarded has people who must be able
      // to reach their portal. Refusing it here as well meant a pending
      // merchant could sign in and then be refused on every request after —
      // including sign-out. What pending may NOT do is publish (003
      // data-model: "Only active may publish"), and that is a check for the
      // publishing route against `organisationStatus`, not for this gate.
      if (row.organisation_status !== 'active' && row.organisation_status !== 'pending') {
        throw forbidden(
          PROBLEMS.ACCOUNT_INACTIVE,
          'This organisation is not active. Please contact your GWC contact.',
        )
      }

      // The token's audience and the organisation's kind are two independent
      // facts, and a mismatch means one of them is wrong. Refusing beats
      // guessing which.
      if (row.kind !== principal.kind) {
        throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'This credential is not valid for this interface.')
      }

      principal.organisationId = row.organisation_id
      principal.role = row.role
      request.permissions = { kind: row.kind, role: row.role, displayName: row.display_name }
    }

    /** FR-010, FR-011, FR-012 — state gates, not permissions. */
    async function applyMemberGates(
      request: FastifyRequest,
      auth: { audience?: string; requires?: string; onboarding?: boolean; profiling?: boolean; city?: boolean },
    ) {
      // As above: principal is set by authenticate() before any gate runs.
      const principal = request.principal!
      const member = await loadMember(principal.id!, request.deadlineSignal)
      if (!member) throw forbidden(PROBLEMS.SESSION_REVOKED, 'This account no longer exists.')

      const refusal = STATUS_REFUSAL[String(member.status)]
      if (refusal) throw forbidden(refusal.problem, refusal.detail)

      /**
       * The onboarding routes (feature 009) are the one place an applicant who
       * is not yet approved may be. They exist to *finish* the steps the gates
       * below check, so applying those gates to them would make onboarding
       * impossible to complete. Status still applies above: a locked account
       * does not get to finish applying.
       *
       * Declared per route as `onboarding: true`, which 11-rbac only accepts on
       * a member route, so it cannot quietly widen a staff one.
       */
      if (auth.onboarding === true) {
        request.permissions = { kind: 'member', flags: {}, displayName: member.display_name }
        return
      }

      // Before the email check, so a denied applicant is told they were denied
      // rather than asked to confirm an address that no longer matters.
      if (member.application_state === 'denied') {
        throw forbidden(PROBLEMS.APPLICATION_DENIED, 'This membership application was not approved.')
      }

      if (member.email_confirmed_at === null) {
        throw forbidden(PROBLEMS.PROFILE_INCOMPLETE, 'Confirm your email address to continue.')
      }

      // Every face, not only mobile: web has no device, and without this an
      // applicant whose email is confirmed would reach the portal unreviewed.
      if (member.application_state === 'pending') {
        throw forbidden(PROBLEMS.APPROVAL_PENDING, 'This membership application is waiting for approval.')
      }

      // Feature 026: there is no per-request device check. Whether a phone may
      // sign in is decided at sign-in (a new phone proves the mobile number with
      // an SMS code), and a device the member ends is refused here because its
      // session is revoked and denylisted, which is checked above on every
      // request. A second check would only re-ask a question already answered.

      /**
       * Onboarding Phase 2 (feature 013): the profiling routes are the one
       * place an approved-but-not-yet-profiled member may be, for the same
       * reason the onboarding escape hatch above exists — they exist to
       * *finish* the check right below. Declared per route as
       * `profiling: true`, validated member-only by 11-rbac.
       */
      if (auth.profiling === true) {
        request.permissions = { kind: 'member', flags: {}, displayName: member.display_name }
        return
      }

      // Only an applicant who came through Phase 1 approval is subject to
      // this: `application_state` is NULL for invited/legacy members, who are
      // untouched by profiling entirely (same reasoning as the checks above).
      if (member.application_state === 'approved' && member.profiling_completed_at === null) {
        throw forbidden(PROBLEMS.PROFILING_INCOMPLETE, 'Complete your profile to continue.')
      }

      /**
       * The city step (feature 050) comes third, after approval and profiling, so a
       * Member is asked for one only once they are otherwise admitted. A state gate and
       * not a permission, like the two above: an organisation or staff account has no
       * city and never reaches this function. Routes that declare `city: true` are the
       * ones a Member with no city must be able to use to choose one.
       *
       * `principal.cityId` is the Member's city as read a moment ago from the database;
       * the content rules (feature 050, US2) read it from here and never from a token.
       */
      principal.cityId = member.city_id ?? null
      if (auth.city !== true && principal.cityId === null) {
        throw forbidden(PROBLEMS.CITY_REQUIRED, 'Choose your city to continue.')
      }

      // Per-member permission flags (§7). Members have no module matrix; these
      // are the whole of their grantable capability set.
      const granted = member.permissions ?? {}
      request.permissions = { kind: 'member', flags: granted, displayName: member.display_name }

      if (auth.requires && granted[auth.requires] !== true) {
        await app.auditDenial(request, { requiredPermission: auth.requires })
        throw forbidden(PROBLEMS.PERMISSION_REQUIRED, `This action requires the '${auth.requires}' permission.`)
      }
    }

    /**
     * Who is looking at a PUBLIC page, if anyone (feature 022) — the landing
     * pages show a signed-in visitor their avatar instead of "Anmelden".
     *
     * The same rules as the console, not a lighter copy: a verified access
     * token of any audience, a live session, and the same gates `authenticate`
     * applies — run here against a stand-in request, so the real one is never
     * touched. A public route must not start behaving like an authenticated
     * one: this sets no `request.principal`, writes no `request.permissions`,
     * and records no denial (a stale cookie on the landing page is not an
     * access attempt). Every failure is `null`, which renders the anonymous
     * page. No cookie at all costs nothing.
     */
    app.decorate('peekViewer', async function peekViewer(request: FastifyRequest) {
      if (!request.cookies?.[COOKIES.access]) return null
      try {
        const claims = await app.verifyAccessToken(request, undefined as unknown as string)
        const session = await liveSession(String(claims.sid), request.deadlineSignal)
        if (!session) return null

        const kind = String(claims.aud)
        const principal = { id: String(claims.sub), kind, sid: claims.sid, deviceId: session.device_id ?? null }
        // The gates read and write these three; nothing else of the request.
        const standIn = { principal, permissions: null, deadlineSignal: request.deadlineSignal } as unknown as FastifyRequest

        if (kind === 'member') {
          // As an ordinary member console route: not `onboarding`/`profiling`,
          // and no `requires`, so nothing here can audit.
          await applyMemberGates(standIn, { audience: 'member' })
        } else if (kind === 'merchant' || kind === 'partner') {
          await applyOrganisationGates(standIn)
        } else if (kind === 'admin') {
          const snapshot = await permissions.resolve(principal.id, { signal: request.deadlineSignal })
          if (!snapshot?.exists || !snapshot.isActive) return null
        } else {
          return null
        }
        return { id: principal.id, kind }
      } catch {
        return null
      }
    })

    app.decorate('requirePermission', makeRequirePermission(app))

    /**
     * The hook chain every non-public route uses. One value, so a route cannot
     * apply authentication without authorization — the pair travels together.
     *
     * Attached at **onRequest**, not `preHandler`: schema validation runs
     * between the two, and an unauthenticated caller must be told 401 rather
     * than handed a 400 describing the body the route expects. Answering the
     * validation error first would let anyone map the admin API's shape
     * without a credential.
     */
    app.decorate('guard', [app.authenticate, app.requirePermission])
  },
  { name: 'auth', dependencies: ['jwt', 'db', 'redis', 'deadline'] },
)
