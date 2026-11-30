# Specification Quality Checklist: Real-time delivery over WebSocket (notifications, messages and XP)

**Purpose**: Validate specification completeness and quality before proceeding to tasks
**Created**: 2026-11-30
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details in the stories and success criteria. The spec names no library; it does name the two existing badge endpoints and the existing message shape, because the requirement is to *stop* calling them and to send *the same object*. The mechanism (library, hub, bus) is in the plan and research.
- [x] Focused on user value and business needs: live messages, live notifications, a current XP page, no constant requests, and a safe production rollout.
- [x] Written so that a non-engineer can follow the stories and the success criteria; the functional requirements are necessarily more technical because the feature is infrastructure.
- [x] All mandatory sections completed.

## Requirement Completeness

- [x] No `[NEEDS CLARIFICATION]` markers remain. The open points are defaults in "Decisions taken on the requester's behalf", each with its reason in research.md and each repeated under "Open items".
- [x] Requirements are testable and unambiguous (every FR maps to an acceptance scenario or a named automated check in the plan).
- [x] Success criteria are measurable (SC-001 to SC-010 each state a number or a binary outcome and how it is measured).
- [x] Success criteria are technology-agnostic where they can be. SC-008 states a connection count and a latency; SC-009 and SC-010 are about logs and gates the repo already defines.
- [x] All acceptance scenarios are defined for each story.
- [x] Edge cases are identified (revocation, expiry, duplicates, background tabs, two instances, Redis down, abusive clients, a locked staff account, non-member kinds).
- [x] Scope is clearly bounded: "Out of Scope" lists receipts, typing, push changes, the staff-wide reports, applicants, content push, offline queues and public pages.
- [x] Dependencies and assumptions are identified (the proxy, Redis, one origin, token lifetime, HTTP/1.1, member-only messaging).

## Feature Readiness

- [x] Every functional requirement has clear acceptance criteria: FR-001 to FR-012 map to US1; FR-020 to FR-027 to US1 to US4; FR-030 to FR-035 to US2 to US5; FR-040 to FR-046 to the operating and gate checks in the plan and quickstart.
- [x] User scenarios cover the primary flows: connect, messages, notifications, XP, and the fallback.
- [x] The feature meets the measurable outcomes in the Success Criteria.
- [x] The constitution is satisfied principle by principle, each with an automated check (plan, Constitution Check), and every departure is recorded with its rejected simpler alternative (plan, Complexity Tracking).

## Notes

- **Answered by the requester on 2026-11-30:** "XP report" is Refer & earn (and its data is now pushed, not hinted); the requester sets up the proxy and its timeout; the app's Messages indicator is in scope; the two endpoints and the all-conversations Messages badge are approved. What remains open is in the plan's "Still open".
- **(Superseded) Needed the requester's answer before implementation** (it changes what is built or how it is switched on): Open items 1 (what "XP report" means), 2 (the production proxy), and 5 (the corrected Messages badge and the two endpoints). Items 3, 4 and 7 are defaults that can simply be confirmed.
- **Found while reading the code and folded in:** the app's `use-unread` is called from two places, each with its own 60 s timer; the web's Messages badge counts only the newest inbox page; an open conversation in the app never updates; the app has no unread-messages indicator; `ReportView` and `RecentRedemptions` do **not** loop (checked), so the "constant XHR" on the XP pages is the layout's badge polling.
- **A hazard outside this feature that it depends on:** `server/migrations/delete-member.sql` makes `/health/ready` report a pending migration on production (Open item 6). Recommended to fix first.
- **Verified in the code, not assumed:** the server is plain HTTP/1.1; React Native applies handshake `headers` on both platforms; `jwtVerify` accepts the cookie or a bearer header; the deadline plugin races only handlers that return a thenable and exempts only `health`; production already requires Redis; the console and API share one origin; the CSP has no `connect-src`; the existing CORS allowlist is `CORS_ORIGINS ?? [canonicalOrigin]`. **Marked "verify first" in research** because they could not be checked without installing the library: a plain `GET` to a socket route; the under-pressure and rate-limit hooks on an upgrade; where the library must sit relative to the static scopes.
