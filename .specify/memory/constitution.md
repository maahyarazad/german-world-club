<!--
SYNC IMPACT REPORT (5.0.0)
==========================
Version change: 4.0.0 -> 5.0.0
Bump rationale: MAJOR. A MUST is removed: Principle I's "request and response types, error
types, and permission constants MUST live in one shared package that every client imports"
no longer applies, which the versioning policy classes as MAJOR without qualification.
Adopted for feature 052 (specs/052-dotnet-server, a C# rewrite of the server) before the code
that relies on it, as Governance requires. Requested by the repository owner on 2026-12-17.

Modified clause (one):
  - Principle I, shared-package clause. A C# project cannot import the TypeScript package
    @gwc/contracts, so "one package" cannot hold for a server in another language. The clause
    now asks for one strongly typed definition per implementation language. The TypeScript
    clients and the Node server keep importing @gwc/contracts unchanged; the .NET server
    defines its own C# types, and its problem catalogue is a hand-written static class.
    Replacement: partial, in three parts.
      1. The problem catalogue, permission constants and cookie constants of any server not
         written in TypeScript are compared entry by entry with @gwc/contracts by an automated
         test that fails the build (feature 052: ProblemCatalogueTests and its siblings).
      2. While two servers coexist, a black-box suite over HTTP proves the second server's
         responses equal to the first's; the recorded golden responses stay the oracle after
         the first server is retired.
      3. Strongly typed DTOs in the server's own language are the response schema, so no
         runtime schema library is required.
    What is lost: after the Node server is retired, nothing compiles a TypeScript client
    against the C# server's types, so a rename on the server is caught by the goldens and the
    clients' own tests, not by `tsc`. That is a weaker guarantee than the one 2.0.0 kept, and
    it is recorded as one.

Unchanged: the rest of Principle I (every business rule computed on the server and never
reimplemented in a client; capability data decides display only; authorization outcome never
differs per client) and its rationale's first sentence; Principles II-VI in full; the
Technology baseline; Workflow and Governance. Workflow's "each of I-VI MUST have an automated
check" is met for Principle I by the three parts above.

Migration path: feature 052's plan recorded Principle I as a justified departure while this
amendment was pending; with it adopted that entry becomes a compliance note. Features
001-051 keep their Constitution Checks as records of what was true then.
-->

<!--
SYNC IMPACT REPORT (4.0.0)
==========================
Version change: 3.0.0 -> 4.0.0
Bump rationale: MAJOR. A MUST is downgraded: Principle VI's "one-time codes MUST NOT
appear in logs" gains a development-only exception, which the versioning policy classes as
MAJOR without qualification. Adopted for feature 027 (specs/027-settings-sessions-and-local-sms,
US4), before the code that relies on it. Requested by the repository owner on 2026-11-17.

Modified clause (one):
  - Principle VI, credentials-in-logs clause. In development, and only there, the server may
    print a one-time code in the terminal (a plain console line, NOT the structured logger)
    and still sends the SMS. Replacement: partial. The exception needs NODE_ENV=development
    AND the SMS_DEV_LOG setting (on by default in development), config/env.ts refuses to boot
    when SMS_DEV_LOG=true in production, and tests/auth/sms-dev-sink.test.ts asserts the code
    never reaches the structured log and that production refuses the flag. What is lost: a
    developer's terminal now shows codes, so a laptop pointed at a real database (as
    server/.env currently is) shows real members' codes. That is why the README and CLAUDE.md
    say a laptop .env must not point DATABASE_URL at production.

Unchanged: Principles I-V in full; the rest of VI (central redaction of the structured log
stays); the Technology baseline; Workflow and Governance.

Migration path: feature 027's plan records this as a justified departure. Features 001-026 keep
their Constitution Checks as records of what was true then.
-->

<!--
SYNC IMPACT REPORT (3.0.0)
==========================
Version change: 2.0.0 -> 3.0.0
Bump rationale: MAJOR. A MUST is downgraded ("at most one session per account" becomes "at most
one session per device for members"), which the versioning policy classes as MAJOR without
qualification. Adopted for feature 026 (specs/026-device-sessions), before any code that
relies on it, as Governance requires. Approved by the repository owner on 2026-11-17.

Modified clause (one):
  - Technology & Security Baseline, credentials clause: one active session per account -> one
    active session per DEVICE for member accounts; staff and organisation accounts keep one per
    account. Replacement: partial. Uniqueness is still a database constraint (a partial unique
    index per device), so Principle IV's "session uniqueness by constraint" holds. What is lost:
    a member's other devices are no longer ended by a new sign-in, so the member's own device
    list (feature 026, US2/US3) is what limits exposure, together with a 30-day idle expiry.

Unchanged: Principles I-VI in full; every other clause of the baseline; Workflow and Governance.

Automated checks affected: server/tests/auth/sessions.test.ts and device-approval.test.ts are
rewritten by feature 026 to assert the per-device rule AND that staff accounts still supersede.

Migration path: feature 026's plan records this as a justified violation in its Complexity
Tracking. Features 001-025 keep their Constitution Checks as records of what was true then.
-->

<!--
SYNC IMPACT REPORT (2.0.0)
==========================
Version change: 1.0.1 -> 2.0.0
Bump rationale: MAJOR. Three MUSTs are downgraded, which the versioning policy below classifies
as MAJOR without qualification. Adopted for feature 007 (TypeScript migration and runtime
validation removal), which converts the codebase to TypeScript and removes Zod. The amendment
lands BEFORE the removal merges, as Governance requires: amendments "are never made implicitly
by a feature that declines to comply."

Modified clauses (three; each carries an inline amendment note stating what replaces it):
  - Principle I, shared-package clause: runtime schemas -> types. Divergence detection moves
    from runtime to `tsc --noEmit`. Replacement: partial.
  - Principle VI, response-serialization clause: REMOVED. Replacement: NONE. A column added
    later can now leak. This is the most consequential line in the amendment and it is stated
    plainly rather than softened.
  - Technology & Security Baseline, configuration clause: all-configuration validation ->
    named-precondition checks. Replacement: partial (preconditions, TRUST_PROXY transform,
    timeout invariant and all coercion survive by hand).

Unchanged: Principles II, III, IV, V in full; every other clause of I and VI; the whole of the
Development Workflow & Quality Gates and Governance sections.

Automated checks to withdraw with the removal (Workflow requires every principle to have a
passing check; a red suite nobody may fix is worse than a withdrawn one):
  - server/tests/authz/route-posture.test.js -- RETARGET, do not delete. Its `config.auth`
    assertions still hold and still guard Principle II; only its response-schema assertions go.
  - server/tests/ops/openapi-ui.test.js -- DELETE. Its subject (/admin/docs, /swagger-ui) is
    withdrawn with the OpenAPI document, which was generated from the removed schemas.
  - server/tests/http/error-envelope.test.js -- RETARGET. RFC 9457 shaping is unaffected; only
    its Zod import goes.
  - server/tests/ops/logging-redaction.test.js -- RETARGET. Redaction is central and survives;
    this suite must stay green.

Migration path for work already shipped:
  - Features 001-006 each recorded a Constitution Check against 1.0.x. Those checks remain
    valid as records of what was true when they were made. They are NOT re-opened: none of
    them relied on the three amended clauses for a passing verdict, because the response
    schemas they declared were an implementation of Principle VI rather than a dependency on
    it. Feature 006 in particular reorganised routes without changing their postures.
  - The precedent for this handling is the 1.0.0 report below, which voided feature 002's
    "PASS (vacuous)" explicitly rather than leaving it ambiguous.
  - Feature 007's own Constitution Check is recorded as FAIL-with-justification in
    specs/007-typescript-migration/plan.md, with the rejected simpler alternative named for
    each of the three violations, as Governance requires.

-- previous report retained below --

Version change: (unratified template) -> 1.0.0
Bump rationale: MINOR-from-nothing is not applicable; this is the initial ratification of a
document that previously contained only unfilled bracketed placeholder tokens. No prior principles
existed, so nothing was redefined or removed. Adopted as 1.0.0.

Modified principles: none (no prior principles existed)

Added sections:
  - Core Principles I-VI (six principles; the resolved scaffold offered five slots, extended
    to six because Principle VI encodes a governance rule supplied in this session that none
    of the other five subsumes)
  - Technology & Security Baseline (SECTION_2)
  - Development Workflow & Quality Gates (SECTION_3)
  - Governance (amendment procedure, versioning policy, compliance review)

Removed sections: none

Source of derived content:
  - BUSINESS_DESCRIPTION.md Section 12 ("Cross-cutting business rules to preserve", rules 1-15)
  - BUSINESS_DESCRIPTION.md Sections 1.2, 10.1, 10.2, 10.4, 10.6, 10.9, 10.10, 11
  - specs/002-server-platform/plan.md "Self-imposed gates applied in the constitution's absence"
  - User input in this session (Principle VI, payload shaping)

Follow-up TODOs:
  - RESOLVED 2026-09-17 (PROJECT_NAME_CONFLICT): The canonical brand is **German World Club
    (GWC)**, confirmed by explicit instruction during feature 003. The Experts Circle / German
    Emirates Club client, its palette, its copy and its domain have been removed from the
    repository; `/` now serves a GWC landing page, and the RFC 9457 problem-type namespace moved
    from german-emirates-club.com to german-world-club.com. This constitution already used
    "German World Club", so no principle changes — hence PATCH.
  - Ratification date recorded as the date of this adoption. If the project considers an
    earlier date authoritative, amend as a PATCH.

Compliance consequences for work already planned (informational, not part of this document):
  - Feature 002 recorded its Constitution Check as "PASS (vacuous)". That is now void; it must
    be re-checked against these six principles.
  - Principle VI is not currently satisfied by feature 002 (no media pipeline exists, and
    response serialization schemas are scheduled in its final phase).
-->

# German World Club Platform Constitution

## Core Principles

### I. One Rule Set, Three Clients

Every business rule MUST be computed on the server and MUST NOT be reimplemented in any client.

- Entitlement, pricing, capacity, quota, and moderation decisions MUST be resolved server-side.
- Request and response **types**, error types, and permission constants MUST each have one
  strongly typed definition per implementation language. The TypeScript server and every
  TypeScript client import `@gwc/contracts`; a server written in another language defines its
  own types in its own language, and its typed DTOs are its response schema, so it needs no
  runtime schema library. Its problem catalogue, permission constants and cookie constants MUST
  be compared entry by entry with `@gwc/contracts` by an automated test that fails the build.
  While two servers coexist, a black-box suite over HTTP MUST prove the second server's
  responses equal to the first's, and the recorded golden responses remain the oracle once the
  first server is retired. A business rule expressed in two places is a defect, not a
  convenience. *(Amended 5.0.0: this clause required one shared package that every client
  imports, which a server in another language cannot satisfy. What is lost: once the Node
  server is retired, nothing compiles a TypeScript client against the C# server's types, so a
  rename on the server is caught by the goldens and the clients' own tests, not by `tsc`.
  Amended 2.0.0: runtime schemas were removed in favour of types, which is why no schema
  library is asked for here.)*
- A client MAY use server-supplied capability data to decide what to *display*. It MUST NOT use
  it to decide what is *allowed*; the server re-checks every operation.
- Authentication *mechanism* MAY differ per client (cookies for browsers, bearer tokens for
  mobile). Authorization *outcome* MUST NOT.

**Rationale**: The legacy system's most persistent defects came from the web and mobile layers
implementing the same rule twice and drifting apart. Where a shared contract package can be
imported it makes divergence structurally harder than correctness; where it cannot (a server in
another language), automated comparison and recorded golden responses take its place.

### II. Declare Every Posture; Silence Fails The Build

Every route MUST declare an access posture and every public surface MUST declare a crawl posture.
An undeclared posture MUST fail startup or fail the build — never default to permissive or
restrictive.

- A route is made public by an affirmative declaration that appears in a diff, never by omission.
- Gated surfaces MUST be excluded from indexing by a crawl directive *in addition to* access
  control, because URL shapes leak through referrers and shared links.
- Authorization MUST be resolved from server-held state at request time, never read from claims
  embedded in a credential, so that a revoked permission takes effect on the next request.
- Rules that depend on the *target* of an operation MUST be enforced against the loaded target,
  inside the transaction — route-level declarations cannot express them.

**Rationale**: "Silence is not an acceptable default in either direction" is already the stated
rule for crawl posture. The same discipline applied to authorization converts the most common
authorization defect — a route added under time pressure that nobody guarded — from a review
checklist item into an un-mergeable failure.

### III. Published State Must Match Real State

The system MUST NOT advertise anything its own state does not support.

- A URL that does not exist MUST return a not-found status. A success response carrying fallback
  content is prohibited.
- Structured data, share previews, and sitemaps MUST be generated from live state, never from a
  cached, denormalised, or optimistic copy.
- Exactly one canonical origin MUST be served; all other host and scheme variants permanently
  redirect to it.
- Indexed URLs are an asset. They MUST be preserved or permanently redirected, never silently
  dropped.
- Public URLs MUST be human-readable and slug-based, never bare internal identifiers.

**Rationale**: Publishing an event as available after registration closed, or a partner as active
after their contract lapsed, is both a search penalty and a factual misstatement to members.
Partner visibility is a paid deliverable, so accuracy here is a contractual obligation, not a
quality preference.

### IV. Integrity Lives In The Database

Correctness-critical invariants MUST be enforced by database constraints and transactions, not by
application-level checks.

- Quotas, counters, capacity, and session uniqueness MUST be enforced by constraints, row locks,
  or transactions that make a violation impossible rather than unlikely.
- Member records MUST NOT be deleted. Ending a membership is a status transition that preserves
  history, and the prohibition MUST be enforced at the database level so it survives an ad-hoc
  query.
- Operations that may be retried MUST carry a deterministic reference so a retry cannot duplicate
  their effect.
- Audit records MUST be append-only, enforced by revoked grants rather than by convention.

**Rationale**: Invitation quotas, event capacity across multiple sources, card validity windows,
and redemption counters are all concurrency-sensitive. An application-level check is a race
condition with extra steps.

### V. Failure Is Explicit And Bounded

No library default may decide what happens when something fails.

- Every request MUST have a bounded time budget. For any request, the sum of the outbound budgets
  it may incur MUST be strictly less than its own budget, asserted at startup.
- Every outbound dependency MUST be isolated behind a failure detector with a declared
  unavailable-behaviour. A dependency's *business rejections* MUST NOT count toward tripping it.
- Where a protective mechanism can itself fail, its failure behaviour MUST be configured
  explicitly per route class — permissive where availability outweighs the control, restrictive on
  every credential path.
- Bulk communication MUST pace itself, capping batch size and send rate to protect deliverability.
- Protective limits MUST NOT be set so tightly that they refuse legitimate traffic the business
  depends on being served.

**Rationale**: A protection that fails closed on a busy evening of legitimately declined cards is
an outage caused by the safety mechanism. Explicit, per-dependency policy is the only way to tell
the two apart.

### VI. The Server Shapes What Leaves It

Nothing leaves the server in a shape or size the server did not choose.

- Uploaded media MUST be transformed at ingest into delivery-appropriate derivatives. Clients MUST
  NOT be served an unoptimized original as the default rendering path.
- Every image reference MUST carry explicit dimensions, and every derivative MUST record its own
  width, height, and byte size.
- Uploads MUST be validated by content inspection, never by filename or client-declared type, and
  MUST have bounded decoded size. Embedded location and device metadata MUST be stripped.
- Responses are serialized from the handler's return value. *(Amended 2.0.0: this clause read
  "Responses MUST be serialized through an explicit schema, so a column added later cannot
  leak." Feature 007 removed the schemas. **Nothing replaces this protection.** The amendment
  procedure requires naming what replaces a removed protection; the honest answer here is that
  nothing does. A column added to a table and picked up by a `SELECT *` will now reach the
  client. The only remaining discipline is a convention — queries in `application/` name their
  columns explicitly, checked by a test rather than by the framework. This is a real reduction
  in the platform's guarantees and is recorded as such.)*
- Credentials, tokens, one-time codes, and member contact details MUST NOT appear in logs, error
  bodies, or responses. Redaction MUST be configured centrally so it applies to code not yet
  written.
  *(Amended 4.0.0: one exception. When `NODE_ENV` is `development` and `SMS_DEV_LOG` is on —
  the default there — the server writes a one-time code to the terminal as a plain console
  line, never to the structured logger, and still sends the SMS. Production refuses to boot with
  the setting on. Replacement: partial — see the sync impact report.)*
- Member-only content MUST NOT be rendered, even partially, to an unauthenticated requester for
  the purpose of search visibility.

**Rationale**: Images are the dominant weight on public pages and unsized images are the most
common cause of layout shift, so payload discipline is directly a performance and ranking concern
for visibility the club has sold. The same principle governs disclosure: an unshaped response is
how member personal data reaches a surface that was never meant to carry it. Upload handling is
also the sharpest attack surface the platform exposes, which is why validation and metadata
stripping are stated as absolutes.

## Technology & Security Baseline

- **Stack**: One API serves all clients. PostgreSQL is the single relational store. Real-time
  transport is additive — a message MUST be persisted before it is delivered, so a dropped
  connection never loses data.
- **Public rendering**: Public pages MUST deliver meaningful content in the initial response
  without requiring client-side JavaScript execution. Link-preview and non-search crawlers execute
  no JavaScript, and partner visibility is a sold deliverable.
- **Gated surfaces** MAY remain client-rendered; they are never indexed.
- **Passwords** MUST use a modern, salted, memory-hard hash. The legacy system's unsalted MD5
  values MUST NOT be accepted for authentication under any migration strategy; they are treated as
  already public.
- **Credentials** MUST be short-lived and server-revocable. At most one session per *device* is
  active for a member; a new sign-in on a device terminates that device's previous session.
  Staff and organisation accounts keep one session per account. Replay of a single-use
  credential MUST be treated as compromise, not as a retry. *(Amended 3.0.0: this clause read
  "At most one session per account is active; a new sign-in terminates the previous one."
  Feature 026 lets a member use the web and a phone at once. Replacement: partial — uniqueness
  per device is still a database constraint; a member can see and end every device, and an
  unused session ends after 30 days.)*
- **Settings that must agree with infrastructure** — trusted-proxy depth, canonical origin, and
  keep-alive versus proxy idle timeout — MUST have no silent default. Production startup MUST fail
  when they are unset.
- **Secrets** MUST NOT be committed. Configuration that must agree with infrastructure MUST be
  checked at startup, and a missing or contradictory value MUST prevent boot rather than degrade
  behaviour. *(Amended 2.0.0: this clause required **all** configuration to be validated at
  startup. Feature 007 removed schema validation of the environment. What survives, by
  hand-written check: the three deployment preconditions still refuse to boot when unset; the
  `TRUST_PROXY` hop-count transform still rejects the literal `"true"`; the
  `CONNECTION_TIMEOUT_MS > REQUEST_TIMEOUT_MS` invariant still throws; and every coercion and
  default is preserved, because turning `"3000"` into `3000` is behaviour, not validation. What
  is lost: type validation of individual values. An unrecognised or malformed setting that does
  not trip one of the named checks now reaches the application rather than stopping the boot.)*

## Development Workflow & Quality Gates

- **Specification first**: features are specified, planned, and decomposed into tasks before
  implementation. Each feature records its Constitution Check against this document, and
  "vacuous pass" is no longer an available outcome.
- **Every principle is verifiable**: each of I-VI MUST have at least one automated check that
  fails the build when violated. A principle with no test is an aspiration, not a rule.
- **Required gate classes**: access-control matrix coverage across every route and principal kind;
  crawl-posture coverage across every declared surface; not-found correctness against a corpus of
  known-bad paths; induced dependency failure against declared budgets; a log scan proving no
  credential or contact detail is emitted; and payload checks proving no client is served an
  unoptimized original.
- **Measurability over intent**: search posture, metadata uniqueness, structured-data validity,
  status-code correctness, and Core Web Vitals MUST be checked automatically in the delivery
  pipeline, the same way functional behaviour and accessibility are.
- **Staff-editable where the business owns it**: presentation attributes that staff are
  accountable for — search metadata, slugs, share images — MUST be editable under the permission
  system rather than requiring engineering work.
- **Scheduled work is auditable**: every job MUST be individually enableable, and every run MUST
  record its start, end, and outcome.

## Governance

This constitution supersedes conflicting practices, plans, and task lists. Where a feature's
design conflicts with a principle here, the design changes — not the principle, and not by
reinterpretation or silent omission.

**Amendment procedure**: Amendments MUST be proposed as an explicit change to this document,
stating the principle affected, the rationale, and the migration path for work already planned or
shipped. An amendment that weakens a principle MUST state what replaces the protection it removes.
Amendments are adopted by updating this file and its version line; they are never made implicitly
by a feature that declines to comply.

**Versioning policy**: Semantic versioning applies to governance.

- **MAJOR** — a principle is removed or redefined in a backward-incompatible way, or a MUST is
  downgraded.
- **MINOR** — a principle or section is added, or existing guidance is materially expanded.
- **PATCH** — clarification, wording, or typo correction that does not change what is required.

**Compliance review**: Every plan MUST record a Constitution Check before design begins and
re-check it after design. Every review MUST confirm that each principle the change touches has a
passing automated check. Complexity that violates a principle MUST be justified in writing against
the specific principle, with the simpler rejected alternative named; an unjustified violation
blocks the change.

**Version**: 5.0.0 | **Ratified**: 2026-09-15 | **Last Amended**: 2026-12-17
