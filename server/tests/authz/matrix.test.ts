import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { buildAuthApp, createMember, createAdmin, grant, resetAuthTables, bearerFor } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { MODULES, FLAGS } from '@gwc/contracts/permissions'
import { INSTITUTIONAL_SLUGS } from '../../src/modules/public/routes.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * SC-002 — every route class × every principal kind, with zero permitted
 * combinations outside the declared matrix.
 *
 * The table **is** the test. It is written as data rather than as prose so that
 * adding a route without adding a row leaves a route untested — which the
 * posture gate and the coverage assertion below both catch. That is the same
 * deny-by-default discipline the server applies to routes, applied to the
 * tests.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })

/**
 * One row per route class this feature registers.
 *
 * `url` is the registered pattern, so the coverage assertion below compares
 * like with like; `probe` is the concrete path a request is sent to.
 */
const ROUTE_CLASSES = [
  { name: 'partner page', url: '/partners/:slug', probe: '/partners/anything', method: 'GET', audience: 'public' },
  { name: 'outlet page', url: '/outlets/:slug', probe: '/outlets/anything', method: 'GET', audience: 'public' },
  { name: 'event page', url: '/events/:slug', probe: '/events/anything', method: 'GET', audience: 'public' },
  { name: 'article page', url: '/magazine/:slug', probe: '/magazine/anything', method: 'GET', audience: 'public' },
  { name: 'committee page', url: '/committees/:slug', probe: '/committees/anything', method: 'GET', audience: 'public' },
  // Public on purpose, and the only public route that costs money per call.
  // Its compensating controls (a non-fail-open IP bucket, a bounded prompt, a
  // server-side prompt template) are asserted in tests/rag/ask.test.ts.
  { name: 'rag ask', url: '/rag/ask', method: 'POST', audience: 'public' },
  { name: 'landing', url: '/', method: 'GET', audience: 'public' },
  // The English half of the landing pair. Public and indexed, like its twin.
  { name: 'landing (en)', url: '/en', method: 'GET', audience: 'public' },
  { name: 'robots.txt', url: '/robots.txt', method: 'GET', audience: 'public' },
  { name: 'sitemap.xml', url: '/sitemap.xml', method: 'GET', audience: 'public' },
  { name: 'liveness', url: '/health/live', method: 'GET', audience: 'public' },
  { name: 'readiness', url: '/health/ready', method: 'GET', audience: 'public' },
  { name: 'sign-in', url: '/auth/sign-in', method: 'POST', audience: 'public' },
  { name: 'verify OTP', url: '/auth/verify-otp', method: 'POST', audience: 'public' },
  { name: 'resend OTP', url: '/auth/otp/resend', method: 'POST', audience: 'public' },
  { name: 'refresh', url: '/auth/refresh', method: 'POST', audience: 'public' },
  { name: 'reset request', url: '/auth/password-reset/request', method: 'POST', audience: 'public' },
  { name: 'reset confirm', url: '/auth/password-reset/confirm', method: 'POST', audience: 'public' },
  // Feature 043: reset by an SMS code, from the app. Public like the emailed-link pair above: the person has forgotten their password.
  { name: 'password reset code request', url: '/auth/password-reset/code', method: 'POST', audience: 'public' },
  { name: 'password reset code confirm', url: '/auth/password-reset/code/confirm', method: 'POST', audience: 'public' },
  // Public deliberately: the console needs a token after a page reload, before
  // it knows whether it is signed in. The token is worthless without the secret
  // cookie the same response sets, and a cross-site page can send that cookie
  // but cannot read it — which is the whole point of a double submit.
  { name: 'csrf token', url: '/auth/csrf', method: 'GET', audience: 'public' },
  { name: 'member profile', url: '/auth/me', method: 'GET', audience: 'member' },
  { name: 'member sign-out', url: '/auth/sign-out', method: 'POST', audience: 'member' },
  { name: 'staff profile', url: '/auth/staff/me', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  // The capability snapshot the console boots from. Staff-gated, but with no
  // module: knowing what you may do is not a privilege on the settings module.
  // The `anyStaff` exemption is affirmative and the posture gate refuses a
  // staff route that merely omits module and flag — see 11-rbac.js.
  { name: 'capability snapshot', url: '/auth/session', method: 'GET', audience: 'staff', anyStaff: true },
  // anyStaff: ending your own session cannot depend on a module grant.
  { name: 'staff sign-out', url: '/auth/staff/sign-out', method: 'POST', audience: 'staff', anyStaff: true },
  // The organisation principals' snapshot and sign-out, one pair per kind:
  // `/auth/session` is staff-audience and cannot also be theirs.
  { name: 'merchant capability snapshot', url: '/auth/merchant/session', method: 'GET', audience: 'merchant' },
  { name: 'merchant sign-out', url: '/auth/merchant/sign-out', method: 'POST', audience: 'merchant' },
  { name: 'partner capability snapshot', url: '/auth/partner/session', method: 'GET', audience: 'partner' },
  { name: 'partner sign-out', url: '/auth/partner/sign-out', method: 'POST', audience: 'partner' },
  // Media delivery is public — a crawler must be able to fetch the images a
  // partner page references — while ingest and management are member-gated.
  { name: 'media variant', url: '/media/:checksum/:variant.:ext', probe: '/media/deadbeef/medium.webp', method: 'GET', audience: 'public' },
  { name: 'media upload', url: '/media', method: 'POST', audience: 'member' },
  // Organisation logos (010): the same pipeline, one route per audience.
  { name: 'media upload (merchant)', url: '/media/merchant', method: 'POST', audience: 'merchant' },
  { name: 'media upload (partner)', url: '/media/partner', method: 'POST', audience: 'partner' },
  { name: 'media read', url: '/media/:id', probe: `/media/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'media delete', url: '/media/:id', probe: `/media/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  // Push: devices belong to the member holding them; broadcasting to every
  // member's phone is the `mass_messages` privilege by another transport.
  // --- Marketplace (008) -----------------------------------------------------
  // Members only. Organisations sell through `offers` (§5) and staff do not
  // sell at all — moderating a market you trade in is a conflict of interest.
  // Posting needs no per-member flag since feature 021 (`marketplace_post` was
  // retired): every onboarded member may post, after accepting the terms.
  { name: 'marketplace create listing', url: '/marketplace/listings', method: 'POST', audience: 'member' },
  { name: 'marketplace read terms', url: '/marketplace/terms', method: 'GET', audience: 'member' },
  { name: 'marketplace accept terms', url: '/marketplace/terms/accept', method: 'POST', audience: 'member' },
  { name: 'marketplace categories', url: '/marketplace/categories', method: 'GET', audience: 'member' },
  { name: 'marketplace browse', url: '/marketplace/listings', method: 'GET', audience: 'member' },
  { name: 'marketplace read listing', url: '/marketplace/listings/:id', probe: `/marketplace/listings/${randomUUID()}`, method: 'GET', audience: 'member' },
  // Attaching media to a listing is part of posting one, so it has the same
  // posture as the create route: any member (ownership is the 404 in the handler).
  { name: 'marketplace attach media', url: '/marketplace/listings/:id/media', probe: `/marketplace/listings/${randomUUID()}/media`, method: 'POST', audience: 'member' },
  { name: 'marketplace detach media', url: '/marketplace/listings/:id/media/:assetId', probe: `/marketplace/listings/${randomUUID()}/media/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  // Feature 037: the owner's whole listing in any state. Member audience; "yours"
  // is the 404 in the handler, not a route declaration.
  { name: 'marketplace read own listing', url: '/marketplace/mine/:id', probe: `/marketplace/mine/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'marketplace enquire', url: '/marketplace/listings/:id/inquire', probe: `/marketplace/listings/${randomUUID()}/inquire`, method: 'POST', audience: 'member' },
  // No `requires` on any of the three below: owning what you already posted is
  // not a second privilege, and a member whose posting flag was later revoked
  // must still be able to withdraw or edit what they posted while they held it.
  { name: 'marketplace edit listing', url: '/marketplace/listings/:id', probe: `/marketplace/listings/${randomUUID()}`, method: 'PATCH', audience: 'member' },
  { name: 'marketplace set listing state', url: '/marketplace/listings/:id/state', probe: `/marketplace/listings/${randomUUID()}/state`, method: 'POST', audience: 'member' },
  { name: 'marketplace mine', url: '/marketplace/mine', method: 'GET', audience: 'member' },
  // The one member-module route that IS public, deliberately (008 US7): counts
  // only, never a listing (FR-034/035). posture.test.ts excludes it from the
  // "every marketplace route needs a bearer" sweep for the same reason.
  { name: 'marketplace summary', url: '/marketplace/summary', method: 'GET', audience: 'public' },
  { name: 'marketplace discovery page', url: '/marktplatz', method: 'GET', audience: 'public' },
  { name: 'marketplace report listing', url: '/marketplace/listings/:id/report', probe: `/marketplace/listings/${randomUUID()}/report`, method: 'POST', audience: 'member' },

  // --- Marketplace moderation (008 US4) --------------------------------------
  // Gated on the EXISTING marketplace_moderation module — this feature adds no
  // permission, it fills a hole the matrix already has.
  { name: 'marketplace moderation reports', url: '/admin/marketplace/reports', method: 'GET', audience: 'staff', module: 'marketplace_moderation', flag: 'read' },
  // Feature 037: every member listing in every state. Read-only, on `read`.
  { name: 'marketplace moderation listings', url: '/admin/marketplace/listings', method: 'GET', audience: 'staff', module: 'marketplace_moderation', flag: 'read' },
  { name: 'marketplace moderation listing', url: '/admin/marketplace/listings/:id', probe: `/admin/marketplace/listings/${randomUUID()}`, method: 'GET', audience: 'staff', module: 'marketplace_moderation', flag: 'read' },
  { name: 'marketplace moderation hide', url: '/admin/marketplace/listings/:id/hide', probe: `/admin/marketplace/listings/${randomUUID()}/hide`, method: 'POST', audience: 'staff', module: 'marketplace_moderation', flag: 'status' },
  { name: 'marketplace moderation restore', url: '/admin/marketplace/listings/:id/restore', probe: `/admin/marketplace/listings/${randomUUID()}/restore`, method: 'POST', audience: 'staff', module: 'marketplace_moderation', flag: 'status' },
  { name: 'marketplace moderation remove', url: '/admin/marketplace/listings/:id', probe: `/admin/marketplace/listings/${randomUUID()}`, method: 'DELETE', audience: 'staff', module: 'marketplace_moderation', flag: 'delete' },
  { name: 'marketplace moderation resolve report', url: '/admin/marketplace/reports/:id/resolve', probe: `/admin/marketplace/reports/${randomUUID()}/resolve`, method: 'POST', audience: 'staff', module: 'marketplace_moderation', flag: 'status' },

  // --- Messaging (008 US5) ---------------------------------------------------
  // Member-audience and no flag: replying to someone who contacted you is not
  // a privilege a member has to be granted. Participation is a per-row rule and
  // is enforced in the application layer, where it answers 404 rather than 403.
  { name: 'messaging inbox', url: '/messages/conversations', method: 'GET', audience: 'member' },
  { name: 'messaging read', url: '/messages/conversations/:id', probe: `/messages/conversations/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'messaging reply', url: '/messages/conversations/:id/messages', probe: `/messages/conversations/${randomUUID()}/messages`, method: 'POST', audience: 'member' },

  // --- Onboarding (009) ------------------------------------------------------
  // Register and verify-mobile are public: they are how an applicant gets a
  // credential at all. Everything after is a member route carrying the
  // `onboarding` posture, which tests/onboarding/gates.test.ts exercises.
  { name: 'onboarding register', url: '/onboarding/register', method: 'POST', audience: 'public' },
  // Public like register: it is authorised by the pending challenge in the body, not a session.
  { name: 'onboarding contact change', url: '/onboarding/contact', method: 'POST', audience: 'public' },
  { name: 'onboarding verify mobile', url: '/onboarding/verify-mobile', method: 'POST', audience: 'public' },
  { name: 'onboarding status', url: '/onboarding/status', method: 'GET', audience: 'member' },
  { name: 'onboarding send email code', url: '/onboarding/email/send', method: 'POST', audience: 'member' },
  { name: 'onboarding change email', url: '/onboarding/email', method: 'PUT', audience: 'member' },
  { name: 'onboarding verify email', url: '/onboarding/email/verify', method: 'POST', audience: 'member' },
  // Deciding who becomes a member is member administration: the existing
  // `members` module, `status` for the decision.
  { name: 'application queue', url: '/admin/onboarding/applications', method: 'GET', audience: 'staff', module: 'members', flag: 'read' },
  { name: 'application approve', url: '/admin/onboarding/applications/:memberId/approve', probe: `/admin/onboarding/applications/${randomUUID()}/approve`, method: 'POST', audience: 'staff', module: 'members', flag: 'status' },
  { name: 'application deny', url: '/admin/onboarding/applications/:memberId/deny', probe: `/admin/onboarding/applications/${randomUUID()}/deny`, method: 'POST', audience: 'staff', module: 'members', flag: 'status' },

  // --- Onboarding Phase 2: profiling (013) -----------------------------------
  // Both carry the `profiling` posture, an approved-but-not-yet-profiled
  // member's equivalent of `onboarding` above — exercised in
  // tests/profiling/gate.test.ts, not here (this table only checks the
  // ordinary member/staff boundary, and this feature's test member has no
  // application row, so the profiling gate never engages for it either).
  { name: 'profiling status', url: '/profiling/status', method: 'GET', audience: 'member' },
  { name: 'profiling gwc cities', url: '/profiling/gwc-cities', method: 'GET', audience: 'member' },
  { name: 'profiling cities', url: '/profiling/cities', method: 'GET', audience: 'member' },
  { name: 'profiling submit', url: '/profiling', method: 'PATCH', audience: 'member' },
  { name: 'profiling complete', url: '/profiling/submit', method: 'POST', audience: 'member' },

  // --- Profile (009) ---------------------------------------------------------
  { name: 'own profile', url: '/profile/me', method: 'GET', audience: 'member' },
  { name: 'edit own profile', url: '/profile/me', method: 'PATCH', audience: 'member' },
  { name: 'member public profile', url: '/profile/members/:id', probe: `/profile/members/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'merchant profile', url: '/profile/merchant', method: 'GET', audience: 'merchant' },
  { name: 'partner profile', url: '/profile/partner', method: 'GET', audience: 'partner' },
  // Feature 010: handle, avatar, links, lookups and the organisation public face.
  { name: 'set handle', url: '/profile/me/handle', method: 'PUT', audience: 'member' },
  { name: 'handle available', url: '/profile/handles/:handle/available', probe: '/profile/handles/someone/available', method: 'GET', audience: 'member' },
  { name: 'profile by handle', url: '/profile/handles/:handle', probe: '/profile/handles/someone', method: 'GET', audience: 'member' },
  { name: 'set avatar', url: '/profile/me/avatar', method: 'PUT', audience: 'member' },
  { name: 'set links', url: '/profile/me/links', method: 'PUT', audience: 'member' },
  { name: 'organisation public profile', url: '/profile/organisations/:slug', probe: '/profile/organisations/some-slug', method: 'GET', audience: 'member' },
  { name: 'merchant edit public profile', url: '/profile/merchant/public', method: 'PATCH', audience: 'merchant' },
  { name: 'partner edit public profile', url: '/profile/partner/public', method: 'PATCH', audience: 'partner' },
  // Influencer designation, on the existing members module.
  { name: 'member by handle (staff)', url: '/admin/members/by-handle/:handle', probe: '/admin/members/by-handle/someone', method: 'GET', audience: 'staff', module: 'members', flag: 'read' },
  { name: 'designation history', url: '/admin/members/:id/designations', probe: `/admin/members/${randomUUID()}/designations`, method: 'GET', audience: 'staff', module: 'members', flag: 'read' },
  // Feature 050: support's lookup of where a Member was on a date; the ledger and nothing else of the Member.
  { name: 'member city history', url: '/admin/members/:id/city-changes', probe: `/admin/members/${randomUUID()}/city-changes`, method: 'GET', audience: 'staff', module: 'members', flag: 'read' },
  { name: 'grant influencer', url: '/admin/members/:id/designations/influencer', probe: `/admin/members/${randomUUID()}/designations/influencer`, method: 'POST', audience: 'staff', module: 'members', flag: 'write' },
  { name: 'revoke influencer', url: '/admin/members/:id/designations/influencer', probe: `/admin/members/${randomUUID()}/designations/influencer`, method: 'DELETE', audience: 'staff', module: 'members', flag: 'write' },

  // --- Member events (009) ---------------------------------------------------
  // Under /member, never /events: that prefix is the public, indexed page.
  { name: 'list administrators', url: '/admin/admins', method: 'GET', audience: 'staff', module: 'admins', flag: 'read' },
  { name: 'update administrator', url: '/admin/admins/:id', probe: `/admin/admins/${randomUUID()}`, method: 'PATCH', audience: 'staff', module: 'admins', flag: 'edit' },
  { name: 'admin dashboard figures', url: '/admin/dashboard/figures', method: 'GET', audience: 'staff', module: 'admins', flag: 'read' },
  { name: 'own devices', url: '/member/devices', method: 'GET', audience: 'member' },
  { name: 'end own device', url: '/member/devices/:id', probe: `/member/devices/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  // Feature 050: the city catalogue is reference data behind each audience's own door, and
  // a Member's own city is read and chosen on `city: true` routes (the only member routes a
  // Member with no city may reach). The `city` posture is pinned in its own test below.
  { name: 'member city catalogue', url: '/member/city-catalogue', method: 'GET', audience: 'member' },
  { name: 'member city', url: '/member/city', method: 'GET', audience: 'member' },
  { name: 'choose or change city', url: '/member/city', method: 'PUT', audience: 'member' },
  { name: 'merchant city catalogue', url: '/merchant/city-catalogue', method: 'GET', audience: 'merchant' },
  // Feature 050, US5: an organisation's standing per city, and the Super Admin who decides it. The staff doors
  // declare `merchant_offers` and the handler narrows both to a super admin (`request-decide.test.ts` proves it).
  { name: 'merchant cities', url: '/merchant/cities', method: 'GET', audience: 'merchant' },
  { name: 'merchant city request', url: '/merchant/cities', method: 'POST', audience: 'merchant' },
  // The same standing, asked for several cities at once (`request-many.test.ts`): one more merchant door, so one more row.
  { name: 'merchant city request (several)', url: '/merchant/cities/requests', method: 'POST', audience: 'merchant' },
  { name: 'merchant city removal', url: '/merchant/cities/:cityId', probe: '/merchant/cities/sydney-au', method: 'DELETE', audience: 'merchant' },
  { name: 'merchant team', url: '/merchant/team', method: 'GET', audience: 'merchant' },
  { name: 'merchant team city assignment', url: '/merchant/team/:userId/cities', probe: `/merchant/team/${randomUUID()}/cities`, method: 'PUT', audience: 'merchant' },
  { name: 'merchant city requests (staff queue)', url: '/admin/merchant-cities', method: 'GET', audience: 'staff', module: 'merchant_offers', flag: 'read' },
  { name: 'merchant city removal (staff)', url: '/admin/merchant-cities/:organisationId/:cityId', probe: `/admin/merchant-cities/${randomUUID()}/sydney-au`, method: 'DELETE', audience: 'staff', module: 'merchant_offers', flag: 'edit' },
  { name: 'merchant city decision', url: '/admin/merchant-cities/:organisationId/:cityId/decision', probe: `/admin/merchant-cities/${randomUUID()}/sydney-au/decision`, method: 'PUT', audience: 'staff', module: 'merchant_offers', flag: 'edit' },
  { name: 'staff city catalogue', url: '/admin/city-catalogue', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'member events', url: '/member/events', method: 'GET', audience: 'member' },
  { name: 'member event', url: '/member/events/:id', probe: `/member/events/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'event register', url: '/member/events/:id/registration', probe: `/member/events/${randomUUID()}/registration`, method: 'POST', audience: 'member' },
  { name: 'event cancel', url: '/member/events/:id/registration', probe: `/member/events/${randomUUID()}/registration`, method: 'DELETE', audience: 'member' },

  // --- Threads (009) ---------------------------------------------------------
  // No per-member flag: §7 describes Threads as the member feed, not an opt-in.
  { name: 'threads feed', url: '/threads/feed', method: 'GET', audience: 'member' },
  { name: 'threads member posts', url: '/threads/members/:id/posts', probe: `/threads/members/${randomUUID()}/posts`, method: 'GET', audience: 'member' },
  { name: 'threads view', url: '/threads/posts/:id', probe: `/threads/posts/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'threads post', url: '/threads/posts', method: 'POST', audience: 'member' },
  { name: 'threads delete own', url: '/threads/posts/:id', probe: `/threads/posts/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  { name: 'threads like', url: '/threads/posts/:id/like', probe: `/threads/posts/${randomUUID()}/like`, method: 'PUT', audience: 'member' },
  { name: 'threads unlike', url: '/threads/posts/:id/like', probe: `/threads/posts/${randomUUID()}/like`, method: 'DELETE', audience: 'member' },
  { name: 'threads repost', url: '/threads/posts/:id/repost', probe: `/threads/posts/${randomUUID()}/repost`, method: 'PUT', audience: 'member' },
  { name: 'threads unrepost', url: '/threads/posts/:id/repost', probe: `/threads/posts/${randomUUID()}/repost`, method: 'DELETE', audience: 'member' },
  { name: 'threads report', url: '/threads/posts/:id/report', probe: `/threads/posts/${randomUUID()}/report`, method: 'POST', audience: 'member' },
  { name: 'threads follow', url: '/threads/follows/:id', probe: `/threads/follows/${randomUUID()}`, method: 'PUT', audience: 'member' },
  { name: 'threads unfollow', url: '/threads/follows/:id', probe: `/threads/follows/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  // Feature 010: quotes, likers, the follow graph, Activity, blocks and mutes.
  { name: 'threads quotes', url: '/threads/posts/:id/quotes', probe: `/threads/posts/${randomUUID()}/quotes`, method: 'GET', audience: 'member' },
  { name: 'threads likers', url: '/threads/posts/:id/likes', probe: `/threads/posts/${randomUUID()}/likes`, method: 'GET', audience: 'member' },
  { name: 'threads followers', url: '/threads/members/:id/followers', probe: `/threads/members/${randomUUID()}/followers`, method: 'GET', audience: 'member' },
  { name: 'threads following', url: '/threads/members/:id/following', probe: `/threads/members/${randomUUID()}/following`, method: 'GET', audience: 'member' },
  { name: 'threads activity', url: '/threads/activity', method: 'GET', audience: 'member' },
  { name: 'threads activity unread', url: '/threads/activity/unread', method: 'GET', audience: 'member' },
  { name: 'threads activity seen', url: '/threads/activity/seen', method: 'POST', audience: 'member' },
  { name: 'threads block', url: '/threads/blocks/:id', probe: `/threads/blocks/${randomUUID()}`, method: 'PUT', audience: 'member' },
  { name: 'threads unblock', url: '/threads/blocks/:id', probe: `/threads/blocks/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  { name: 'threads mute', url: '/threads/mutes/:id', probe: `/threads/mutes/${randomUUID()}`, method: 'PUT', audience: 'member' },
  { name: 'threads unmute', url: '/threads/mutes/:id', probe: `/threads/mutes/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  { name: 'threads blocks list', url: '/threads/blocks', method: 'GET', audience: 'member' },
  { name: 'threads mutes list', url: '/threads/mutes', method: 'GET', audience: 'member' },
  // On the EXISTING threads_moderation module. `write`/`edit` are unused on
  // purpose: moderating a post must never become editing it.
  { name: 'threads moderation reports', url: '/admin/threads/reports', method: 'GET', audience: 'staff', module: 'threads_moderation', flag: 'read' },
  { name: 'threads moderation post', url: '/admin/threads/posts/:id', probe: `/admin/threads/posts/${randomUUID()}`, method: 'GET', audience: 'staff', module: 'threads_moderation', flag: 'read' },
  { name: 'threads moderation hide', url: '/admin/threads/posts/:id/hide', probe: `/admin/threads/posts/${randomUUID()}/hide`, method: 'POST', audience: 'staff', module: 'threads_moderation', flag: 'status' },
  { name: 'threads moderation restore', url: '/admin/threads/posts/:id/restore', probe: `/admin/threads/posts/${randomUUID()}/restore`, method: 'POST', audience: 'staff', module: 'threads_moderation', flag: 'status' },
  { name: 'threads moderation remove', url: '/admin/threads/posts/:id/remove', probe: `/admin/threads/posts/${randomUUID()}/remove`, method: 'POST', audience: 'staff', module: 'threads_moderation', flag: 'delete' },
  { name: 'threads moderation resolve', url: '/admin/threads/reports/:id/resolve', probe: `/admin/threads/reports/${randomUUID()}/resolve`, method: 'POST', audience: 'staff', module: 'threads_moderation', flag: 'status' },

  { name: 'push register device', url: '/push/devices', method: 'POST', audience: 'member' },
  { name: 'push list devices', url: '/push/devices', method: 'GET', audience: 'member' },
  { name: 'push delete device', url: '/push/devices/:id', probe: `/push/devices/${randomUUID()}`, method: 'DELETE', audience: 'member' },
  // Feature 011. Member routes deliberately without `onboarding`: an applicant
  // who is not yet approved must not be able to register a phone.
  { name: 'push patch device', url: '/push/devices/:id', probe: `/push/devices/${randomUUID()}`, method: 'PATCH', audience: 'member' },
  { name: 'push get preferences', url: '/push/preferences', method: 'GET', audience: 'member' },
  { name: 'push put preferences', url: '/push/preferences', method: 'PUT', audience: 'member' },
  { name: 'member offer', url: '/member/offers/:id', probe: `/member/offers/${randomUUID()}`, method: 'GET', audience: 'member' },
  { name: 'push audience', url: '/push/audience', probe: '/push/audience?kind=broadcast', method: 'GET', audience: 'staff', module: 'mass_messages', flag: 'read' },
  { name: 'push broadcast', url: '/push/campaigns', method: 'POST', audience: 'staff', module: 'mass_messages', flag: 'write' },
  { name: 'push preview', url: '/push/campaigns/preview', method: 'POST', audience: 'staff', module: 'mass_messages', flag: 'write' },
  { name: 'push history', url: '/push/campaigns', method: 'GET', audience: 'staff', module: 'mass_messages', flag: 'read' },
  { name: 'push history entry', url: '/push/campaigns/:id', probe: `/push/campaigns/${randomUUID()}`, method: 'GET', audience: 'staff', module: 'mass_messages', flag: 'read' },
  { name: 'push test list', url: '/push/test-recipients', method: 'GET', audience: 'staff', module: 'mass_messages', flag: 'read' },
  { name: 'push test add', url: '/push/test-recipients', method: 'POST', audience: 'staff', module: 'mass_messages', flag: 'edit' },
  { name: 'push test remove', url: '/push/test-recipients/:id', probe: `/push/test-recipients/${randomUUID()}`, method: 'DELETE', audience: 'staff', module: 'mass_messages', flag: 'edit' },
  // The generated OpenAPI document. Staff-gated rather than public: the shape
  // of the admin API is not something an invite-only club publishes.
  { name: 'openapi document', url: '/admin/openapi.json', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  // The docs UI renders that same document, so it carries the same posture —
  // including the static bundle, which is the route @fastify/swagger-ui's own
  // `uiHooks` would have left unauthenticated (see 15-openapi.js).
  { name: 'docs page', url: '/admin/docs/', probe: '/admin/docs/', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  { name: 'docs index redirect', url: '/admin/docs/static/index.html', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  { name: 'docs initializer', url: '/admin/docs/static/swagger-initializer.js', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  { name: 'docs document', url: '/admin/docs/json', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  { name: 'docs document (yaml)', url: '/admin/docs/yaml', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  { name: 'docs bundle', url: '/admin/docs/static/*', probe: '/admin/docs/static/swagger-ui.css', method: 'GET', audience: 'staff', module: 'settings', flag: 'read' },
  // Organisation principals. Two audiences that are neither members nor staff:
  // a merchant token is refused at a partner route at verification time, before
  // any handler, which is why these are four routes rather than two with a
  // branch inside. The `:id` pair carries the object guard — see
  // tests/seed/audiences.test.js for the scoping half, which a route table
  // cannot express.
  // Feature 035: a merchant's own store and offers. Merchant-only by audience; no
  // path takes an organisation id, so "mine" cannot be pointed at another.
  { name: 'merchant store', url: '/merchant/store', method: 'GET', audience: 'merchant' },
  { name: 'merchant store create', url: '/merchant/store', method: 'POST', audience: 'merchant' },
  { name: 'merchant store edit', url: '/merchant/store', method: 'PATCH', audience: 'merchant' },
  { name: 'merchant store cover', url: '/merchant/store/cover', method: 'PUT', audience: 'merchant' },
  { name: 'merchant store gallery', url: '/merchant/store/media', method: 'PUT', audience: 'merchant' },
  { name: 'merchant offers', url: '/merchant/offers', method: 'GET', audience: 'merchant' },
  { name: 'merchant offer create', url: '/merchant/offers', method: 'POST', audience: 'merchant' },
  { name: 'merchant offer order', url: '/merchant/offers/order', method: 'PUT', audience: 'merchant' },
  { name: 'merchant offer edit', url: '/merchant/offers/:id', probe: `/merchant/offers/${randomUUID()}`, method: 'PATCH', audience: 'merchant' },
  { name: 'merchant offer media', url: '/merchant/offers/:id/media', probe: `/merchant/offers/${randomUUID()}/media`, method: 'PUT', audience: 'merchant' },
  { name: 'merchant offer main media', url: '/merchant/offers/:id/main-media', probe: `/merchant/offers/${randomUUID()}/main-media`, method: 'PUT', audience: 'merchant' },
  { name: 'merchant offer publish', url: '/merchant/offers/:id/publish', probe: `/merchant/offers/${randomUUID()}/publish`, method: 'POST', audience: 'merchant' },
  { name: 'merchant offer withdraw', url: '/merchant/offers/:id/withdraw', probe: `/merchant/offers/${randomUUID()}/withdraw`, method: 'POST', audience: 'merchant' },
  { name: 'merchant offer categories', url: '/merchant/categories', method: 'GET', audience: 'merchant' },
  { name: 'merchant upload status', url: '/media/merchant/:id', probe: `/media/merchant/${randomUUID()}`, method: 'GET', audience: 'merchant' },
  { name: 'partner upload status', url: '/media/partner/:id', probe: `/media/partner/${randomUUID()}`, method: 'GET', audience: 'partner' },
  { name: 'merchant file delete', url: '/media/merchant/:id', probe: `/media/merchant/${randomUUID()}`, method: 'DELETE', audience: 'merchant' },
  // Feature 035: browsing and redeeming merchant offers, one mount per audience.
  { name: 'club offers (member)', url: '/member/offers', method: 'GET', audience: 'member' },
  { name: 'club offer categories (member)', url: '/member/offers/categories', method: 'GET', audience: 'member' },
  { name: 'my redemptions (member)', url: '/member/offers/redemptions', method: 'GET', audience: 'member' },
  { name: 'club store (member)', url: '/member/offers/stores/:slug', probe: '/member/offers/stores/some-store', method: 'GET', audience: 'member' },
  { name: 'redeem (member)', url: '/member/offers/:id/redemptions', probe: `/member/offers/${randomUUID()}/redemptions`, method: 'POST', audience: 'member' },
  { name: 'club offers (staff)', url: '/admin/club-offers', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'club offer categories (staff)', url: '/admin/club-offers/categories', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'my redemptions (staff)', url: '/admin/club-offers/redemptions', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'club store (staff)', url: '/admin/club-offers/stores/:slug', probe: '/admin/club-offers/stores/some-store', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'club offer (staff)', url: '/admin/club-offers/:id', probe: `/admin/club-offers/${randomUUID()}`, method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'redeem (staff)', url: '/admin/club-offers/:id/redemptions', probe: `/admin/club-offers/${randomUUID()}/redemptions`, method: 'POST', audience: 'staff', anyStaff: true },
  { name: 'club offers (merchant)', url: '/merchant/club-offers', method: 'GET', audience: 'merchant' },
  { name: 'club offer categories (merchant)', url: '/merchant/club-offers/categories', method: 'GET', audience: 'merchant' },
  { name: 'my redemptions (merchant)', url: '/merchant/club-offers/redemptions', method: 'GET', audience: 'merchant' },
  { name: 'club store (merchant)', url: '/merchant/club-offers/stores/:slug', probe: '/merchant/club-offers/stores/some-store', method: 'GET', audience: 'merchant' },
  { name: 'club offer (merchant)', url: '/merchant/club-offers/:id', probe: `/merchant/club-offers/${randomUUID()}`, method: 'GET', audience: 'merchant' },
  { name: 'redeem (merchant)', url: '/merchant/club-offers/:id/redemptions', probe: `/merchant/club-offers/${randomUUID()}/redemptions`, method: 'POST', audience: 'merchant' },
  { name: 'club offers (partner)', url: '/partner/club-offers', method: 'GET', audience: 'partner' },
  { name: 'club offer categories (partner)', url: '/partner/club-offers/categories', method: 'GET', audience: 'partner' },
  { name: 'my redemptions (partner)', url: '/partner/club-offers/redemptions', method: 'GET', audience: 'partner' },
  { name: 'club store (partner)', url: '/partner/club-offers/stores/:slug', probe: '/partner/club-offers/stores/some-store', method: 'GET', audience: 'partner' },
  { name: 'club offer (partner)', url: '/partner/club-offers/:id', probe: `/partner/club-offers/${randomUUID()}`, method: 'GET', audience: 'partner' },
  { name: 'redeem (partner)', url: '/partner/club-offers/:id/redemptions', probe: `/partner/club-offers/${randomUUID()}/redemptions`, method: 'POST', audience: 'partner' },
  { name: 'merchant redemption report', url: '/merchant/reports/redemptions', method: 'GET', audience: 'merchant' },
  { name: 'platform redemption report', url: '/admin/reports/redemptions', method: 'GET', audience: 'staff', module: 'merchant_offers', flag: 'read' },
  { name: 'stores (staff)', url: '/admin/stores', method: 'GET', audience: 'staff', module: 'merchant_offers', flag: 'read' },
  { name: 'store active (staff)', url: '/admin/stores/:id/active', probe: `/admin/stores/${randomUUID()}/active`, method: 'PUT', audience: 'staff', module: 'merchant_offers', flag: 'status' },
  { name: 'offer categories (staff)', url: '/admin/offer-categories', method: 'GET', audience: 'staff', module: 'merchant_offers', flag: 'read' },
  { name: 'offer category add (staff)', url: '/admin/offer-categories', method: 'POST', audience: 'staff', module: 'merchant_offers', flag: 'write' },
  { name: 'offer category edit (staff)', url: '/admin/offer-categories/:id', probe: `/admin/offer-categories/${randomUUID()}`, method: 'PATCH', audience: 'staff', module: 'merchant_offers', flag: 'edit' },
  // Feature 042: the posture is the module grant; the handler narrows it to a super admin (the dashboard-figures precedent). No anyStaff exemption.
  { name: 'offer main media (staff)', url: '/admin/offers/:id/main-media', probe: `/admin/offers/${randomUUID()}/main-media`, method: 'PUT', audience: 'staff', module: 'merchant_offers', flag: 'edit' },
  { name: 'merchant organisation', url: '/merchant/organisation', method: 'GET', audience: 'merchant' },
  { name: 'merchant organisation by id', url: '/merchant/organisations/:id', probe: `/merchant/organisations/${randomUUID()}`, method: 'GET', audience: 'merchant' },
  { name: 'partner organisation', url: '/partner/organisation', method: 'GET', audience: 'partner' },
  { name: 'partner organisation by id', url: '/partner/organisations/:id', probe: `/partner/organisations/${randomUUID()}`, method: 'GET', audience: 'partner' },
  { name: 'SEO read', url: '/admin/seo/:recordType/:recordId', method: 'GET', audience: 'staff', module: 'seo', flag: 'read' },
  { name: 'SEO edit', url: '/admin/seo/:recordType/:recordId', method: 'PATCH', audience: 'staff', module: 'seo', flag: 'edit' },
  // --- Server faults (012) ---------------------------------------------------
  // Read-only by design: records are never edited, and only the retention job
  // deletes them. The probe is a well-formed ULID that no fault carries, so a
  // reached route answers 404.
  { name: 'server faults list', url: '/admin/server-faults', method: 'GET', audience: 'staff', module: 'server_faults', flag: 'read' },
  // --- Referral links and XP (018) ----------------------------------------------
  // A person's own link, referrals and XP: one mount per audience (research
  // R13). The member mount carries no onboarding/profiling flag, so applicants
  // are refused by 10-auth (tests/referrals/applicant-refused.test.ts).
  { name: 'referrals summary', url: '/referrals', method: 'GET', audience: 'member' },
  { name: 'referrals replace link', url: '/referrals/link/replace', method: 'POST', audience: 'member' },
  { name: 'referrals summary (merchant)', url: '/referrals/merchant', method: 'GET', audience: 'merchant' },
  { name: 'referrals replace link (merchant)', url: '/referrals/merchant/link/replace', method: 'POST', audience: 'merchant' },
  { name: 'referrals summary (partner)', url: '/referrals/partner', method: 'GET', audience: 'partner' },
  { name: 'referrals replace link (partner)', url: '/referrals/partner/link/replace', method: 'POST', audience: 'partner' },
  // Staff earn XP too (spec Q2), so every staff member has a link of their own
  // without a grant — see the anyStaff test below for why that is the third
  // and fourth exemption rather than a module.
  { name: 'referrals summary (own, staff)', url: '/admin/referrals/me', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'referrals replace link (own, staff)', url: '/admin/referrals/me/link/replace', method: 'POST', audience: 'staff', anyStaff: true },
  { name: 'referrals list', url: '/referrals/referrals', method: 'GET', audience: 'member' },
  { name: 'referrals xp history', url: '/referrals/xp', method: 'GET', audience: 'member' },
  { name: 'referrals list (merchant)', url: '/referrals/merchant/referrals', method: 'GET', audience: 'merchant' },
  { name: 'referrals xp history (merchant)', url: '/referrals/merchant/xp', method: 'GET', audience: 'merchant' },
  { name: 'referrals list (partner)', url: '/referrals/partner/referrals', method: 'GET', audience: 'partner' },
  { name: 'referrals xp history (partner)', url: '/referrals/partner/xp', method: 'GET', audience: 'partner' },
  { name: 'referrals list (own, staff)', url: '/admin/referrals/me/referrals', method: 'GET', audience: 'staff', anyStaff: true },
  { name: 'referrals xp history (own, staff)', url: '/admin/referrals/me/xp', method: 'GET', audience: 'staff', anyStaff: true },
  // Overseeing everybody's referrals is the `referrals` module (research R12):
  // read to look, status to disable or reverse, edit to change the rate.
  { name: 'referral owners (staff)', url: '/admin/referrals/owners', method: 'GET', audience: 'staff', module: 'referrals', flag: 'read' },
  { name: 'referral owner (staff)', url: '/admin/referrals/owners/:kind/:id', probe: `/admin/referrals/owners/member/${randomUUID()}`, method: 'GET', audience: 'staff', module: 'referrals', flag: 'read' },
  { name: 'referral owner referrals (staff)', url: '/admin/referrals/owners/:kind/:id/referrals', probe: `/admin/referrals/owners/member/${randomUUID()}/referrals`, method: 'GET', audience: 'staff', module: 'referrals', flag: 'read' },
  { name: 'referral owner xp (staff)', url: '/admin/referrals/owners/:kind/:id/xp', probe: `/admin/referrals/owners/member/${randomUUID()}/xp`, method: 'GET', audience: 'staff', module: 'referrals', flag: 'read' },
  { name: 'referral link disable (staff)', url: '/admin/referrals/links/:linkId/disable', probe: `/admin/referrals/links/${randomUUID()}/disable`, method: 'POST', audience: 'staff', module: 'referrals', flag: 'status' },
  { name: 'xp reverse (staff)', url: '/admin/referrals/xp/:entryId/reverse', probe: `/admin/referrals/xp/${randomUUID()}/reverse`, method: 'POST', audience: 'staff', module: 'referrals', flag: 'status' },
  { name: 'xp rate (staff)', url: '/admin/referrals/xp-rate', method: 'GET', audience: 'staff', module: 'referrals', flag: 'read' },
  { name: 'xp rate change (staff)', url: '/admin/referrals/xp-rate', method: 'PUT', audience: 'staff', module: 'referrals', flag: 'edit' },
  // Public, never indexed (surfaces `referral-landing`, `app-links`): anyone
  // holding a link must be able to open it, and an OS must be able to read the
  // two app-link files without credentials (research R8, R9).
  { name: 'referral landing', url: '/r/:code', probe: '/r/zzzz9999', method: 'GET', audience: 'public' },
  { name: 'referral landing (English)', url: '/r/:code/en', probe: '/r/zzzz9999/en', method: 'GET', audience: 'public' },
  { name: 'iOS app-link file', url: '/.well-known/apple-app-site-association', method: 'GET', audience: 'public' },
  { name: 'Android app-link file', url: '/.well-known/assetlinks.json', method: 'GET', audience: 'public' },
  { name: 'server fault by request id', url: '/admin/server-faults/by-request/:requestId', probe: '/admin/server-faults/by-request/01J8Z3K2QX0000000000000000', method: 'GET', audience: 'staff', module: 'server_faults', flag: 'read' },
  // The console's SPA shell. Public because it IS public: an empty application
  // shell with no member content, no capability data and no principal in it.
  // The surface it opens is gated — modules/seo/surfaces.js declares /konsole gated and
  // never indexed — but the shell itself discloses nothing, which is what
  // tests/console/spa-fallback.test.js asserts directly.
  { name: 'console shell', url: '/konsole', method: 'GET', audience: 'public' },
  { name: 'console deep link', url: '/konsole/*', probe: '/konsole/admin/seo', method: 'GET', audience: 'public' },
  // Institutional pages are one route class served at several declared slugs.
  ...INSTITUTIONAL_SLUGS.map((slug) => ({
    name: `institutional /${slug}`, url: `/${slug}`, method: 'GET', audience: 'public',
  })),
]

/** Routes whose handler needs the database, so a 500 here is an environment fact. */
const NEEDS_DATABASE = new Set(['/sitemap.xml', '/health/ready'])

describe('the declared matrix', () => {
  it('matches the route table the server actually registered', () => {
    const declared = app.routePostures()
    for (const route of ROUTE_CLASSES) {
      const found = declared.find(
        (r) => r.url === route.url && [].concat(r.method).includes(route.method),
      )
      expect(found, `${route.method} ${route.url} is not registered`).toBeDefined()
      expect(found.auth.audience).toBe(route.audience)
      if (route.audience === 'staff') {
        if (route.anyStaff) {
          // A module-less staff route must say so affirmatively and must not
          // also carry a module — two postures on one route would leave no way
          // to tell which governs.
          expect(found.auth.anyStaff).toBe(true)
          expect(found.auth.module).toBeUndefined()
          expect(found.auth.flag).toBeUndefined()
        } else {
          expect(found.auth.module).toBe(route.module)
          expect(found.auth.flag).toBe(route.flag)
        }
      }
    }
  })

  /**
   * The coverage assertion. A route registered without a row here is a route
   * nobody asserted the posture of, which is exactly the gap the posture gate
   * exists to prevent at the other end.
   */
  it('has a row for every registered route — adding a route without a row fails here', () => {
    const covered = new Set(ROUTE_CLASSES.map((r) => `${r.method} ${r.url}`))
    const uncovered = app
      .routePostures()
      // @fastify/static registers one route per file in the static root, and
      // which files exist changes with every client build. Their posture is
      // declared once for the whole scope (see app.js), so they are excluded
      // by that marker rather than by guessing at file extensions.
      .filter((r) => !r.staticFile)
      .flatMap((r) => [].concat(r.method).map((m) => `${m} ${r.url}`))
      // HEAD is registered automatically alongside every GET.
      .filter((k) => !k.startsWith('HEAD '))
      .filter((k) => !covered.has(k))

    expect(uncovered).toEqual([])
  })

  /**
   * `city: true` lifts the city gate, so it is the narrowest exemption the platform has and
   * it is written out in full: choosing a city needs it and nothing else does. A route that
   * quietly gained it would be reachable by a Member the club has not yet placed.
   */
  it('lifts the city gate on exactly the three routes that choose a city, and only on member routes', () => {
    const lifted = app
      .routePostures()
      .filter((r) => r.auth.city === true)
      .flatMap((r) => [].concat(r.method).map((m) => `${m} ${r.url}`))
      .filter((k) => !k.startsWith('HEAD '))
      .sort()
    expect(lifted).toEqual(['GET /member/city', 'GET /member/city-catalogue', 'PUT /member/city'])
    for (const route of app.routePostures().filter((r) => r.auth.city !== undefined)) {
      expect(route.auth.audience, `${route.url}`).toBe('member')
    }
  })

  it('declares only known modules and flags on staff routes', () => {
    for (const route of app.routePostures()) {
      if (route.auth.audience !== 'staff') continue
      // A module-less staff route is permitted ONLY against an affirmative
      // `anyStaff: true`. Silence is still a declaration error, so this branch
      // widens what a route may say without widening what it may leave unsaid.
      if (route.auth.anyStaff === true) {
        expect(route.auth.module, `${route.method} ${route.url}`).toBeUndefined()
        expect(route.auth.flag, `${route.method} ${route.url}`).toBeUndefined()
        continue
      }
      expect(MODULES).toContain(route.auth.module)
      expect(FLAGS).toContain(route.auth.flag)
    }
  })

  /**
   * The exemption must stay rare and must stay deliberate.
   *
   * Two routes genuinely have no module, and both are about the caller's own
   * session rather than about any part of the system: reading what you may do,
   * and stopping being signed in. Gating either on a module means a staff
   * member can be locked out of their own session by a grant somebody else
   * controls.
   *
   * This list is written out in full so growing it is a decision, not a drift.
   * If a third route appears here, `anyStaff` has become the easy way past the
   * gate rather than the narrow answer to two specific problems.
   *
   * Grown deliberately by feature 018: a staff member's OWN referral link
   * (`/admin/referrals/me`: the link, replacing it, the referrals and the XP history). The same shape as the first two —
   * about the caller's own record, nothing else in the system — and the spec
   * decided (Q2) that every staff member earns XP, so making it a module grant
   * would let somebody else's grant decide whether a staff member may refer at
   * all. Overseeing OTHER people's referrals stays on the `referrals` module.
   *
   * Grown deliberately by feature 035: a staff member browsing and redeeming
   * merchant offers (`/admin/club-offers`). The owner decided that any active
   * account may redeem, staff included, and what they do there is act as a person
   * — browse, redeem, list their OWN redemptions — so no module describes it and
   * a module grant would let somebody else's decide whether a staff member may
   * use the club's offers. Nothing on these routes reads or changes another
   * account's data; the staff reports are on `merchant_offers`.
   */
  it('uses the anyStaff exemption only on routes about the caller\'s own session or own referral link', () => {
    const exempt = app
      .routePostures()
      .filter((r) => r.auth.anyStaff === true)
      .flatMap((r) => [].concat(r.method).map((m) => `${m} ${r.url}`))
      .filter((k) => !k.startsWith('HEAD '))
      .sort()

    expect(exempt).toEqual([
      // Feature 050: reference data with nothing about anyone in it, like the club offers
      // staff browse. It is for list filters on several modules, so no one module is right.
      'GET /admin/city-catalogue',
      'GET /admin/club-offers',
      'GET /admin/club-offers/:id',
      'GET /admin/club-offers/categories',
      'GET /admin/club-offers/redemptions',
      'GET /admin/club-offers/stores/:slug',
      'GET /admin/referrals/me',
      'GET /admin/referrals/me/referrals',
      'GET /admin/referrals/me/xp',
      'GET /auth/session',
      'POST /admin/club-offers/:id/redemptions',
      'POST /admin/referrals/me/link/replace',
      'POST /auth/staff/sign-out',
    ])
  })
})

describe('anonymous reaches public routes and nothing else', () => {
  const gated = ROUTE_CLASSES.filter((r) => r.audience !== 'public')

  it.each(gated.map((r) => [`${r.method} ${r.url}`, r]))('refuses %s', async (_name, route) => {
    const url = (route.probe ?? route.url).replace(':recordType', 'partner').replace(':recordId', randomUUID())
    const response = await app.inject({ method: route.method, url, payload: route.method === 'POST' ? {} : undefined })
    expect(response.statusCode).toBeGreaterThanOrEqual(401)
    expect(response.statusCode).toBeLessThan(500)
  })

  it.each(ROUTE_CLASSES.filter((r) => r.audience === 'public' && r.method === 'GET').map((r) => [r.probe ?? r.url, r]))(
    'admits an anonymous GET to %s',
    async (_url, route) => {
      const response = await app.inject({ method: 'GET', url: route.probe ?? route.url })
      // The claim is that the route was *reached*: 404 for a record that does
      // not exist is a public answer, and so is a 500 from a route whose
      // handler needs a database this run has none of. 401 and 403 would not be.
      expect(response.statusCode).not.toBe(401)
      expect(response.statusCode).not.toBe(403)
      if (!NEEDS_DATABASE.has(route.url)) expect(response.statusCode).toBeLessThan(500)
    },
  )
})

describe.skipIf(!hasDatabase)('the live matrix, per principal kind (SC-002)', () => {
  let member: Record<string, unknown>
  let departmentAdmin
  let superadmin

  beforeAll(async () => {
    await resetAuthTables(app.pg)
    member = await createMember(app.pg)
    departmentAdmin = await createAdmin(app.pg, { grants: { settings: { read: true } } })
    superadmin = await createAdmin(app.pg, { isSuperadmin: true })
    app.permissions.invalidateAll()
  })

  const call = async (route, headers) => {
    const url = (route.probe ?? route.url).replace(':recordType', 'partner').replace(':recordId', randomUUID())
    const response = await app.inject({ method: route.method, url, headers, payload: route.method === 'POST' || route.method === 'PATCH' ? {} : undefined })
    return response.statusCode
  }

  /**
   * "Reached the handler", not "succeeded".
   *
   * This suite is about the authorization matrix, so anything that is the
   * handler's own answer counts as reached: 404 for a probe id that does not
   * exist, 409/422 for a business rule, 406/415 for a content type the route
   * declines (the upload route wants multipart and these probes send JSON).
   * Only 401 and 403 mean the principal was turned away, which is what the
   * matrix is actually asserting about.
   */
  const permitted = (status) => ![401, 403].includes(status) && status < 500

  /**
   * A fresh credential per probe.
   *
   * Some route classes in the sweep are destructive to the credential itself —
   * sign-out revokes the session — so reusing one bearer across the loop would
   * make every route after it fail on a revoked session rather than on its own
   * posture. Re-minting keeps each row of the matrix an independent assertion.
   */
  const sweep = async (account, routes, assert) => {
    for (const route of routes) {
      const headers = await bearerFor(app, account)
      await assert(route, await call(route, headers))
    }
  }

  it('admits a member to member routes and refuses every staff route', async () => {
    const account = { accountId: member.id, accountKind: 'member' }
    // Only the rows with no per-member flag. A route declaring `requires` has
    // a SECOND gate, and asserting a plain member reaches it would assert the
    // opposite of what §7's permission flag is for.
    const ungated = ROUTE_CLASSES.filter((r) => r.audience === 'member' && !r.requires)
    await sweep(account, ungated, (route, status) => {
      expect(permitted(status), `member should reach ${route.name}`).toBe(true)
    })
    await sweep(account, ROUTE_CLASSES.filter((r) => r.audience === 'staff'), (route, status) => {
      expect(status, `member must not reach ${route.name}`).toBe(403)
    })
  })

  it('no member route is gated on a per-member flag today (feature 021)', () => {
    // §7's marketplace_post was the only one, and feature 021 retired it.
    // `config.auth.requires` still works in 10-auth; adding a flag-gated
    // member route must change this pin on purpose, together with a sweep
    // that refuses a member without the flag and admits one holding it.
    const gated = ROUTE_CLASSES.filter((r) => r.audience === 'member' && r.requires)
    expect(gated.map((r) => r.name)).toEqual([])
  })

  it('admits a member with NO flags to the posting routes — the counter-assertion', async () => {
    // Without this the pin above would pass against a server that still
    // refused flagless members while the matrix rows merely forgot to say so.
    const posting = ROUTE_CLASSES.filter((r) =>
      ['marketplace create listing', 'marketplace attach media', 'marketplace detach media'].includes(r.name))
    expect(posting).toHaveLength(3)
    await sweep({ accountId: member.id, accountKind: 'member' }, posting, (route, status) => {
      expect(status, `a member with no flags must reach ${route.name}`).not.toBe(403)
    })
  })

  it('admits a department admin only where the module flag is granted', async () => {
    const headers = await bearerFor(app, { accountId: departmentAdmin.id, accountKind: 'admin' })
    // settings.read was granted; seo.* was not — absence is denial.
    expect(permitted(await call(ROUTE_CLASSES.find((r) => r.name === 'staff profile'), headers))).toBe(true)
    expect(await call(ROUTE_CLASSES.find((r) => r.name === 'SEO read'), headers)).toBe(403)
    expect(await call(ROUTE_CLASSES.find((r) => r.name === 'SEO edit'), headers)).toBe(403)
  })

  it('admits a superadmin everywhere, with no module row at all (FR-008)', async () => {
    const { rows } = await app.pg.query('SELECT count(*)::int AS n FROM admin_permissions WHERE admin_user_id = $1', [superadmin.id])
    expect(rows[0].n).toBe(0)
    const account = { accountId: superadmin.id, accountKind: 'admin' }
    await sweep(account, ROUTE_CLASSES.filter((r) => r.audience === 'staff'), (route, status) => {
      expect(permitted(status), `superadmin should reach ${route.name}`).toBe(true)
    })
  })

  it('refuses a department admin whose grant is the WRONG flag on the right module', async () => {
    await grant(app.pg, departmentAdmin.id, 'seo', { read: true })
    app.permissions.invalidate(departmentAdmin.id)
    const headers = await bearerFor(app, { accountId: departmentAdmin.id, accountKind: 'admin' })
    // seo.read now granted; seo.edit still is not.
    expect(await call(ROUTE_CLASSES.find((r) => r.name === 'SEO edit'), headers)).toBe(403)
  })
})
