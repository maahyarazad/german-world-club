# Implementation Plan: The platform API on ASP.NET Core 10 (`dotnet-server`)

**Branch**: `052-dotnet-server` (spec directory only; **no git branch exists yet**, the working branch is still `051-looping-video-and-marketplace-grid`) | **Date**: 2026-12-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/052-dotnet-server/spec.md`

## Summary

Build a second implementation of the platform API, in a new top-level folder `dotnet-server/`, on **ASP.NET Core 10** (Kestrel, Minimal APIs, Request Delegate Generator, built-in rate limiting, request timeouts, forwarded headers, dependency injection), organised as **vertical slices** with **DispatchR** (`DispatchR.Mediator`) as the CQRS bus. The Node server (`server/`), its tests, its workflow `deploy-server.yml` and everything else in the repository stay as they are. `dotnet-server` is published as a self-contained **Kestrel process** that `supervisor` runs on Linux; the owner will supply the deploy instruction later, so this plan authors none.

The approach is a **behaviour-preserving port with a shared database**, not a redesign:

- **The Node server is the oracle.** A route manifest, permission constants and golden vectors are *generated* from it and from `packages/contracts`; no schema is generated and Zod is not used on the .NET side (the C# DTOs are the schema, and Node's real responses, recorded as shapes, are what `dotnet-server` is compared to); the problem catalogue is the owner-supplied `Problems` class, checked against `errors.ts` entry by entry; a black-box TypeScript harness runs one suite over HTTP against both servers. Where the two differ, the difference is fixed or entered on a closed list with a reason (`contracts/http-parity.md` §2).
- **The platform plugins become one explicit pipeline.** The 16 numbered Fastify plugins whose order is semantic become one ordered file, `Platform/Pipeline.cs`, with an order test. Boot gates (no posture, budget sum, fail-closed fallback) become build-time and start-up checks.
- **Both servers coexist** on one PostgreSQL, one Redis and one media directory (shared tokens, cookies, sessions, denylist, job tables), so the cutover can go domain by domain through the reverse proxy and back (`research.md` D27). Exactly one server runs scheduled jobs.
- **Everything the user named is used as the primary mechanism**: `AddRateLimiter`/`UseRateLimiter` (plus a Redis-backed limiter, because the built-in one is per-process), the middleware pipeline, request/response operations, RDG for every endpoint (build fails on any RDG diagnostic), DI with keyed services and scope validation forced on, DispatchR for commands and queries.

Nothing was compiled or run to produce this plan. Evidence is marked **[doc]**, **[pkg]**, **[repo]** or **[known]** in `research.md`; every **[known]** claim is attached to a spike (S1–S15) that must be answered by code before the slice that depends on it.

## Technical Context

**Language/Version**: C# 14 on .NET 10 (`net10.0`), SDK pinned in `global.json`. No Native AOT (the Request Delegate Generator is enabled explicitly without it, `research.md` D2).

**Primary Dependencies**: ASP.NET Core 10 Minimal APIs with `MapGroup` and endpoint filters; `DispatchR.Mediator` 2.3.1 **[pkg]**; EF Core 10.0.16 with `Npgsql.EntityFrameworkCore.PostgreSQL` 10.0.4 **[pkg]** (database-first, no migrations, `contracts/data-access.md`); `StackExchange.Redis`; `NSec.Cryptography` 26.4.0 **[pkg]** (Ed25519, libsodium) with an in-house compact-JWS verifier; Argon2id by `Konscious.Security.Cryptography.Argon2` 1.3.1 **[pkg]** or libsodium (decided by spike S4 after an owner-run census); `NetVips` 3.2.0 + `NetVips.Native.linux-x64` 8.18.8 **[pkg]**; Polly v8; Serilog; FluentValidation; MailKit; `FirebaseAdmin`; Cronos; `libphonenumber-csharp`. Packages marked **[pkg]** were read on 2026-12-16 (the two EF Core packages on 2026-12-17, when their behaviour was also run); the rest are named from knowledge and pinned at implementation. The NuGet id `DispatchR` (no suffix) is an unrelated package and a build check refuses it.

**Storage**: the existing PostgreSQL (shared, **no schema change by this feature**), the existing Redis (denylist key `denylist:sid:<sid>`; rate-limit counters, per server), the existing `FILE_STORAGE_PATH` media directory. `server/migrations/*.sql` stays the single schema source (`data-model.md` §A); EF Core reads and writes it through a scaffolded model and never changes it.

**Testing**: xUnit for unit, handler (scratch PostgreSQL) and pipeline tests; `WebApplicationFactory` for in-memory pipeline checks **and** a real-socket `KestrelFixture` for everything in-memory hides (timeouts, forwarded headers, uploads, HEAD, case); an architecture-test project; a standalone TypeScript parity harness (Vitest) that runs the same suite against Node and .NET. SQL suites skip loudly without a database, as the Node suites do. The EF model is checked against the database by `tools/Gwc.ModelTool check` (T018) and the traps found while running EF are pinned by T034.

**Target Platform**: Linux x64 (glibc assumed; musl would need different native packages), self-contained publish, Kestrel on loopback behind the reverse proxy, run by `supervisor` (SIGTERM drain, stdout JSON logs). Development on macOS arm64 and Linux.

**Project Type**: web-service: a second implementation of an existing HTTP API, with a generated-contract and parity-test toolchain beside it.

**Performance Goals**: no regression against the Node server on the same hardware and database. Concrete numbers that already exist **[repo]**: first Threads feed page p95 ≤ 300 ms and Activity ≤ 150 ms (`bench:feed`, feature 010 SC-006); the two-character search worst case about 71 ms at 50,000 listings (`bench:search`); a 25 MB upload at 5 Mbps inside the 25 s `media-upload` deadline (SC-007); `thumb` derivative ≤ 8 KB from a 2 MB source. No new target is invented; the first task of each benchmark is to record Node's number on the benchmark host.

**Constraints**: nothing outside `dotnet-server/` and `specs/052-dotnet-server/` changes (SC-009); no schema change; the parity harness is not an npm workspace (FR-021); wire behaviour equals Node's except for the closed list of differences; `Σ(outbound budgets) < deadline < REQUEST_TIMEOUT_MS`; no library default decides a failure (Principle V, list below); no secret committed; one job scheduler at a time.

**Scale/Scope**: 25 modules, about 201 route declarations over about 153 unique paths, 17 route classes, 17 rate-limit buckets, 12 scheduled jobs, 53 migrations (read, not written), 11 outbound call budgets with the per-dependency policies of `config/breakers.ts`. The Node server is about 37,000 lines in 307 files with 280 test files; the shared contracts package is about 5,500 lines in 32 files. The port is large; it is phased so that each phase is independently useful and the Node server remains the fallback at every step.

### Library defaults that must be set explicitly (Principle V)

"No library default may decide what happens when something fails." Each of these has a default that is either undocumented on the pages read or wrong for this platform, so each is set in code and asserted by a boot or unit test:

| Setting | Why not the default |
|---------|---------------------|
| `RateLimiterOptions.RejectionStatusCode` and `OnRejected` | default status **not stated** on the page; the framework writes no problem body and no `RateLimit-*` headers **[doc]** |
| Per-bucket store-failure behaviour | the built-in limiter has none (in-memory); the Redis limiter's `OnStoreError` is a `required` property |
| `RequestTimeoutPolicy.TimeoutStatusCode` and `WriteTimeoutResponse` | a handler that writes nothing gets **504** by default **[doc]**; the contract is 503 `request-deadline-exceeded` |
| `RouteHandlerOptions.ThrowOnBadRequest` | `true` only in Development **[doc]**; elsewhere a binding failure writes a bare 400 that bypasses our envelope |
| `ForwardedHeaders`, `ForwardLimit`, `KnownProxies`, `KnownNetworks`, `AllowedHosts` | defaults are `None`/1/loopback/all hosts **[doc]**; a wrong value silently collapses every per-address limit |
| Kestrel `KeepAliveTimeout`, `RequestHeadersTimeout`, `MaxRequestBodySize`, `MinRequestBodyDataRate`, `MaxConcurrentConnections` | defaults not on the pages read; keep-alive additionally has no production default by constitution |
| `HostOptions.ShutdownTimeout` vs supervisor `stopwaitsecs` | a mismatch means `SIGKILL` mid-drain (S14) |
| DI scope and build validation | on by default **only in Development** **[doc]**; forced on in every environment through `UseDefaultServiceProvider` **[known]** |
| `ExceptionHandlerOptions.SuppressDiagnosticsCallback` | .NET 10 suppresses diagnostics for handled exceptions by default **[doc]**; fault recording depends on seeing them |
| `HttpClient` timeout, Npgsql command timeout, pool size, Redis timeouts, Polly breaker windows | each must derive from the route-class budgets, not from a library constant (`statement_timeout` = tightest deadline − 100 ms) |
| Keyed-service lookup | in .NET 10 `GetKeyedService(KeyedService.AnyKey)` throws **[doc]**; never used |

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.* Checked against `.specify/memory/constitution.md` **v5.0.0**. The owner amended it on 2026-12-17, which removed the one-shared-package clause of Principle I; re-read in full that day.

### Initial check (spec only, before research)

| Principle | Initial verdict | Reason |
|-----------|-----------------|--------|
| I. One Rule Set, Three Clients | **pass** (5.0.0; it was a justified violation of 4.0.0) | rules stay server-side; request, response and error types and permission constants have one typed definition per language: the .NET ones are C# (the catalogue by hand, the constants generated) and are held to `@gwc/contracts` by tests; the few functions that must exist in both languages (`checkMobile`, `profilingSteps`, `sniffImageType`) are held to recorded vectors |
| II. Declare every posture | pass if designed as intended | endpoints without posture must not boot; this needs a gate that sees *every* endpoint, including ones a third-party package registers |
| III. Published state matches real state | pass if designed as intended | ASP.NET routing differs from Fastify's on case, trailing slash and `HEAD`; static-file and SPA-fallback helpers would break "a success response carrying fallback content is prohibited" |
| IV. Integrity lives in the database | pass | no schema change, same triggers, same role; nothing moves into application code. EF Core (owner instruction, 2026-12-17) is the data-access library and neither owns the schema nor bypasses a guarantee: run against the real `thread_post_media_guard`, the append-only `thread_posts` trigger and row and advisory locks (`contracts/data-access.md` §6 to §9) |
| V. Failure is explicit and bounded | **at risk** | ASP.NET defaults are different from Fastify's and several are undocumented (table above) |
| VI. The server shapes what leaves it | pass if designed as intended | needs a response allow-list, a log scrubber, and a media pipeline whose limits are proven |
| Baseline: no silent default for proxy depth, canonical origin, keep-alive | **at risk** | the Node code gives keep-alive a 72 s default (found in `env.ts`) while the constitution forbids a default |

### Re-check after Phase 1 design

Each row names the design element and the automated check that fails the build, because "a principle with no test is an aspiration" (Development Workflow & Quality Gates).

| Principle | Verdict | Design element | Automated check that fails the build |
|-----------|---------|----------------|---------------------------------------|
| **I** | **Pass** under 5.0.0 | Permission constants, cookie names/TTLs, media constants, the route manifest and golden vectors are **generated** from `packages/contracts` and committed; the problem catalogue is **hand-written** (the owner-supplied `Problems` class) and held to `errors.ts` by a test; problem bodies are one closed typed family; logic that must be duplicated is held to recorded vectors; wire DTOs are C# records and `GwcJsonContext` is the only serialiser (it replaces the resolver, so an unregistered type fails); no schema is generated | `ProblemCatalogueTests` and `ProblemResponseCoverageTests` (T023: every entry equals `errors.ts`, both directions; the family is closed and registered); `ExportFreshnessTests` (T019: generated constants equal `@gwc/contracts`); the shape comparison (T105: the shape of every response equals Node's); `NoOpenResponseShapesTests` (T036); the vector tests (`MobileVectorTests`, `ProfilingVectorTests` and the others, each ported function equals the TypeScript output); manifest equality (T107, SC-001); `constitution-compliance.md` (T191) maps each to Principle I's three replacement checks |
| **II** | **Pass** | `Declare(Posture, RouteClass, Buckets…)` is the only way to attach metadata; `PostureGate` enumerates `EndpointDataSource` before `app.Run()` and refuses to boot naming `METHOD /pattern`; third-party maps (OpenAPI, static assets, health) are registered inside a group that declares its posture once; permissions are resolved per request from the database; target-dependent rules run in the handler inside the transaction (404 for ownership refusals) | `PostureGateTests`; ported access matrix over HTTP (SC-002); crawl-posture coverage in the SEO crawl; architecture test that `Map*` is literal and every call is followed by `Declare` |
| **III** | **Pass** | `CaseExactRoutes`, trailing-slash rejection, `HeadAsGet` (D12); canonical-origin middleware before routing; no `MapFallback*`; sitemap and structured data read live; `UseStaticFiles` is not used (it creates no endpoint and bypasses the gate), `MapStaticAssets` or an explicit scoped branch is | not-found corpus (`routing-corpus.test`); HTTP SEO crawl of the real sitemap (SC-006); golden-header test; `RouteManifestComparisonTests` (T107), which also fails on any fallback endpoint |
| **IV** | **Pass** | no migration in the port; same role as Node (revoked `audit_log` grants apply); the same `FOR UPDATE`/`SKIP LOCKED`/advisory-lock order; deterministic `requestId`s kept for redemptions; the .NET server only *reads* `schema_migrations` | the ported SQL suites run through the harness against a real database (trigger refusals, unique indexes, capacity, redemption exactness, counters); `NoSelectStarTests`; boot refuses a missing migration |
| **V** | **Pass, with open spikes** | every default in the table above is set in code; `BudgetGate` ports `assertBudgets`; `Bucket.OnStoreError` and `DependencyPolicy.Unavailable` are `required`; `FailClosedGate` has no fallback parameter; business rejections never reach a breaker; bulk pacing (push batches of 100 with a 1 s pause, mail batches of 50) is ported with the Node `dispatch.test.ts` (T154, T155) | `BudgetGateTests`; induced-dependency-failure suite on a real socket (S3, S6); boot-refusal matrix (`quickstart` §2); `PipelineOrderTests` |
| **VI** | **Pass, with open spikes** | DTOs are `sealed record`s listed in one source-generated `GwcJsonContext` (the response allow-list); queries name columns; central Serilog scrubber and `q` masking; content-sniffed uploads with bounded decoded size and metadata stripping; the original is never served | `NoOpenResponseShapesTests` (T036: no member can carry an undeclared key), `ProblemResponseCoverageTests` (T023: an unregistered response type throws), the shape comparison (T105: a key Node does not write fails); log scan (seed a secret, scan every line); ported media suites and "no response references the original"; S7 answers pixel limit and strip |
| **Baseline** | **Pass, stricter than Node** | `KEEP_ALIVE_TIMEOUT_MS`, `TRUST_PROXY`, `CANONICAL_ORIGIN` have no production default and a missing one stops the boot; `TRUST_PROXY=true` refused; Argon2id with parameters honoured from the stored PHC string; one session per device stays a partial unique index; secrets git-ignored in `dotnet-server/.gitignore` | boot-refusal matrix; cross-sign tests (SC-004); `GitIgnoreTests` (T019) over `git check-ignore` for the secret patterns |
| **Workflow gates** | **Pass** | all six required gate classes (access matrix, crawl posture, not-found corpus, induced dependency failure, log scan, payload checks) are ported into the harness or the .NET suites; every job is individually enableable and records start, end and outcome (`contracts/jobs.md`) | `JobRegistryTests`, `JobProtocolTests`, harness suites |

**Gate result: PASS, no violations.** Principle I was a justified violation of constitution 4.0.0 until the owner amended it to 5.0.0 on 2026-12-17 (see its Sync Impact Report); with that amendment in force there is nothing to justify.

## Project Structure

### Documentation (this feature)

```text
specs/052-dotnet-server/
├── plan.md              # this file
├── spec.md              # /speckit-specify output (8 user stories, FR-001..FR-021, SC-001..SC-010, Q1..Q5)
├── research.md          # Phase 0: decisions D1..D28, spikes S1..S15, evidence marks
├── data-model.md        # Phase 1: the shared surface (frozen) and the new in-process types
├── quickstart.md        # Phase 1: validation guide by phase; no deploy steps
├── contracts/
│   ├── http-parity.md               # what "identical" means, the closed list of allowed differences
│   ├── route-manifest.schema.json   # JSON Schema 2020-12 for the generated manifest
│   ├── auth-interop.md              # tokens, cookies, hashes, OTP, CSRF: both-direction compatibility
│   ├── configuration.md             # env var map, boot refusals, proxy-trust mapping
│   ├── jobs.md                      # 12 jobs, double-run evidence, queue replacement, ownership switch
│   └── slice-conventions.md         # layout, dependency rules, endpoint and DispatchR conventions
├── tasks.md             # /speckit-tasks output: 194 tasks in 11 phases (created after this plan)
└── spike-results.md     # created by the first task of tasks.md; one section per spike
```

### Source Code (repository root)

New, and the only place code is added:

```text
dotnet-server/
├── README.md
├── global.json
├── Directory.Build.props             # net10.0, Nullable, TreatWarningsAsErrors, EnableRequestDelegateGenerator, RDG* as errors
├── Directory.Packages.props          # central versions (one place to pin DispatchR.Mediator)
├── Gwc.slnx
├── .gitignore                        # .env*, *.pem, firebase/service-account json, logs/, var/, file_storage/, bin/, obj/, publish/
├── src/Gwc.Server/
│   ├── Program.cs
│   ├── Platform/                     # Pipeline.cs, Config, Auth, Authz, Cqrs, Errors, Http, Logging, Persistence,
│   │                                 # RateLimiting, Resilience, Budgets, Health, Jobs, Observability, Gates
│   ├── Integrations/                 # Sms, Mail, Push, Geocoding, Payments, Rag, Media (NetVips/ffmpeg)
│   ├── Features/                     # 25 domains, one folder each, a folder per use case (contracts/slice-conventions.md)
│   └── Generated/                    # Permissions.g.cs, Constants.g.cs, Model/ (the scaffolded EF Core model and its enum layer); committed, freshness-checked; no Problems.g.cs, see Platform/Errors/Problems.cs
├── tests/
│   ├── Gwc.Server.Tests/             # unit, handler (scratch DB), in-memory pipeline, KestrelFixture
│   └── Gwc.Architecture.Tests/       # slice isolation, no SELECT *, persistence rules, entities stay inside, literal Map*, no `DispatchR` package id
├── parity/                           # standalone npm project (NOT a workspace): harness, exporters, corpus, golden/
├── tools/                            # check-touch-boundary.sh (+ boundary-base.txt), Gwc.ModelTool/ (EF model refresh and check), verify-publish.sh, local-supervisor-smoke.sh
├── docs/                             # cutover-checks.md (what the owner validates; no deploy steps)
├── contracts-generated/              # route-manifest.json, vectors/, shapes.node.json (committed)
├── cutover/route-ownership.json      # node | dotnet per route (feeds the manifest `owner`)
└── deploy/                           # reserved and EMPTY: the owner's instruction will go here
```

Nothing else in the repository is edited. The exact boundary:

| Path | Rule |
|------|------|
| `dotnet-server/**`, `specs/052-dotnet-server/**` | created and edited by this feature |
| `server/**`, `client/**`, `expo-client/**`, `packages/**` | **never modified** (read by the exporters) |
| root `package.json`, `package-lock.json`, `.gitignore`, `CLAUDE.md` | **never modified**; a `CLAUDE.md` section is a proposal for the owner, not an edit |
| `.specify/memory/constitution.md` | amended **once**, by the owner's instruction, to 5.0.0 on 2026-12-17, outside this feature's tasks; the touch-boundary check (T007) allow-lists that exact path and nothing else under `.specify/` |
| `.github/workflows/deploy-*.yml` | **never modified**; no deploy workflow is authored |
| `.github/workflows/dotnet-server-ci.yml` | **optional**, new, path-filtered to `dotnet-server/**`; build and test only. Not assumed; the owner decides (spec Q5, below) |
| `.specify/feature.json` | git-ignored machine state, repointed to this feature by the spec scaffold script (the one pre-existing file touched) |

**Structure Decision**: one web project plus two test projects and a standalone TypeScript parity project, under a new sibling of `server/`. One web project, not one per slice, because projects add build time and no isolation that the architecture tests do not already give (`research.md` D3). The parity project sits outside every npm workspace glob, because the root workspaces include `packages/*` and the existing deploy runs `npm ci` per workspace; a new workspace changes `package-lock.json` and can break that deploy (FR-021, SC-009).

## Phases

Each phase ends with something that is independently valuable and leaves the Node server fully in charge of whatever is not yet moved. A phase is done only when its exit criteria pass against a real database and a real Kestrel socket.

| Phase | Scope | Exit criteria |
|-------|-------|---------------|
| **P0 Foundation** (US1) | solution and props; `Platform/*` (config, pipeline, errors, logging, rate limiting, deadlines, resilience, shedding, health, gates); `Declare` and `PostureGate`; `BudgetGate`; CSRF and `/health` slices; generators (problems, permissions, constants, config tables, surfaces, vectors, migrations and SMS countries) and the parity harness skeleton; architecture tests; spikes **S1, S2, S3, S6, S8, S9, S10, S15** | quickstart §1–§3 and §6 green; the first slice passes through RDG (proved by the generated-file test); boot-refusal matrix green; `PipelineOrderTests` green |
| **P1 Identity** (US2, US3) | `auth`, sessions, OTP and SMS gateway with country policy, mail outbox (enqueue and render) and the SMTP sender with `SendMailInstantly`, permission resolver and cache, the route manifest, schema generators and ownership switching; spikes **S4, S5, S5b, S11 (SMS)** | cross-sign 4 of 4 and every negative vector; ported access matrix 0 differences (SC-002); a member can sign in on one server and refresh on the other |
| **P2 Member core** (US4) | `onboarding`, `profiling`, `cities`, `profile`, `devices`, `events`, `referrals`, `media` (images), `threads`, `messaging`, `marketplace`; spikes **S7, S13** | parity suite green per domain; `bench:feed` equivalent within Node's p95; media payload checks (no original served, thumb budget) |
| **P3 Commerce and push** (US5) | `organisations`, `merchant-cities`, `offer-categories`, `offers`, `stores`, `redemptions`, `push` (Expo and FCM, outbox, receipts), video derivatives and the table-driven worker; spike **S11 (push)** | induced-failure suite green; a double run of `push.deliver` sends at most once per device; video worker handles a `processing` asset written by Node |
| **P4 Public, staff, jobs** (US6, US7) | `public`, `seo` (landing pages with `peekViewer` markers, sitemap, `/r/<code>`, well-known files), `admins`, `admin-dashboard`, `server-faults`, `rag`, the job scheduler, the video worker, OpenAPI and `/admin/docs`; spike **S12** | HTTP SEO crawl 0 problems (SC-006); 12 jobs match the registry; `/swagger-ui` is a 404 outside Development |
| **P5 Cutover** (US8) | publish and supervisor behaviour (SIGTERM drain, **S14**), route-ownership switching, rehearsal on staging with the owner's instruction, job-ownership switch, rollback drill | one domain flips to .NET and back with nobody signed out (SC-010); `job_runs` shows no overlap after the switch |

Order inside P2 to P4 is by blast radius, lowest first (`research.md` D27): read-mostly and reference domains before write-heavy ones, `/auth` with CSRF and the unsafe routes together, public pages last because they carry the SEO risk, jobs last.

## Risk register

| ID | Risk | Mitigation | Evidence or spike |
|----|------|------------|-------------------|
| R1 | A route behaves differently in a corner nobody listed | manifest equality, response shapes recorded from Node, one suite over both servers, a **closed** list of allowed differences | SC-001..SC-003 |
| R2 | A rule that exists twice drifts (`checkMobile`, `profilingSteps`, `sniffImageType`, category modes); `libphonenumber-csharp` and `libphonenumber-js` ship different metadata | golden vectors recorded from TypeScript; a recorded accepted-difference list for phone metadata; owner decision if S13 finds a live one | S13, FR-017 |
| R3 | RDG falls back to reflection silently, or does not cover `MapGroup`, extension wrappers or `HEAD` | RDG diagnostics are errors; endpoints literal; generated-file test counts endpoints against the manifest; no `MapMethods` | S1, D2 |
| R4 | Two job schedulers (Node takes no cross-process lock) | `JOBS_ENABLED` has no default; one owner; advisory lock protects .NET against .NET only; audit `onboarding.auto-approve` and `push.receipts` before any overlap | `contracts/jobs.md` |
| R5 | DispatchR: one maintainer, four releases in about nine weeks, README-only docs, and the wrong NuGet id exists | pin the version; DispatchR touches only `Platform/Cqrs` (two interfaces and one registration call), so replacing it changes no slice; build check forbids the package id `DispatchR` | S2, D4 |
| R6 | Forwarded headers silently ignored when the proxy is not trusted: every client becomes the proxy and all per-address limits collapse | `TRUST_PROXY=N` maps to `ForwardLimit=N` plus trusted networks; effective values logged at boot; one-time warning on an untrusted forwarder | S8, D23 |
| R7 | Argon2 memory under concurrency (about 19 MiB per hash; Node's thread pool of 4 capped it implicitly); library may not verify every stored parameter set | `MAX_CONCURRENT_HASHES` (default 4); owner-run census of stored parameters before choosing the library; benchmark | S4, D11 |
| R8 | Native dependencies and licences: libvips is **LGPL-3.0-or-later**; the host must provide `ffmpeg` (GPL `libx264`, a decision feature 051 already recorded); libsodium; glibc vs musl | owner decisions recorded, not assumed; `FFMPEG_PATH` unset means video upload answers 503 rather than a failed job | D19, A-005 |
| R9 | The in-memory `TestServer` hides Kestrel behaviour (timeouts, uploads, forwarded headers, `HEAD`); Node already paid for this once | a real-socket fixture is mandatory for those categories | S6, D7 |
| R10 | Serialisation fidelity: 3-digit ISO dates, `bigint`/`numeric` as strings, `null` vs omitted, empty arrays | explicit converters; the rules in `contracts/http-parity.md` §4; response schema validation on every parity response | D14, D16 |
| R11 | Routing differs: case, trailing slash, `HEAD` (Fastify exposes it for `GET`, Minimal APIs do not), 405 vs 404 | `CaseExactRoutes`, `HeadAsGet`, a corpus run against both servers | S9, D12 |
| R12 | The deploy recipe is not known; supervisor and proxy details are the owner's | nothing authored; a self-contained `linux-x64` publish is **assumed** (A-001); `dotnet-server/deploy/` reserved empty; quickstart §8 verifies behaviour only | A-001 |
| R13 | Node's keep-alive default contradicts the constitution's Baseline | `dotnet-server` follows the constitution on keep-alive; Node's default is listed in `node-drift-notes.md` | Q4 |
| R14 | Scale: about 201 routes; a long port can be abandoned half-done | strangler by domain; Node stays authoritative for unmoved routes; every phase has a stop-here property | D27 |
| R15 | The EdDSA token verifier is hand-written security-critical code (no Ed25519 in the .NET 10 BCL; `Microsoft.IdentityModel` has none; the nearest packages are stale or unconfirmed) | about 100 lines, one file, `alg` pinned, negative-vector suite, cross-sign both ways, reviewed as security code | S5, D10 |
| R16 | EF Core is database-first over a schema it does not own. Its scaffolder skips PostgreSQL enum columns (49) and every key that includes one, and EF's defaults hide three traps found by running them: an automatic SAVEPOINT breaks `thread_post_media_guard`, a raw `text` parameter makes a `citext` lookup case-sensitive, and a null parameter compiled to `IS NULL` shows city-less content to a city-less viewer. Cold start is about 1.3 s (debug build). | T018 generates the enum layer and its `check` fails on drift; T025 turns automatic savepoints off; the `Citext` helper and the `InViewerCity` guard; each trap has a test in T034; `ModelWarmUp` pays the cold start before ready. Throughput against Node is not measured until T195. |

## Complexity Tracking

### Violation of a principle

None. Principle I was listed here while constitution 4.0.0 was in force, because a C# server cannot import `@gwc/contracts`. The owner amended the constitution to 5.0.0 on 2026-12-17; its Sync Impact Report states what replaces the removed clause, and `constitution-compliance.md` (T191) maps each replacement to its test.

**Residual risk, recorded as one.** Nothing compiles a TypeScript client against the C# types once the Node server is retired, so a renamed or retyped field is caught by the recorded shapes (`contracts-generated/shapes.node.json`), the golden headers and the clients' own tests, not by `tsc`. That baseline needs an owner and a rule that regenerating it is a human decision.

### Complexity beyond the framework default

Not principle violations; recorded because each is custom code where a first-party feature almost fits, and each has a reason beside it in `research.md`:

| Custom piece | Why the framework default is not enough | Simpler option rejected because |
|--------------|-----------------------------------------|---------------------------------|
| Redis-backed `RateLimiter` plus two-stage evaluation | the built-in limiters keep counters in memory per instance and have no shared store **[doc]**; the platform refuses to boot in production without Redis for this reason; keys other than the address need a principal or body (D5) | built-in limiters only: grants N× every limit and lets a revoked session live out its token across instances |
| In-house compact-JWS verifier over NSec | no Ed25519 in the BCL and none in `Microsoft.IdentityModel` (D10) | switch to RS256/ES256: invalidates every live token and breaks Node-to-.NET interop |
| `CaseExactRoutes`, trailing-slash rejection, `HeadAsGet` | ASP.NET routing is case-insensitive and ignores a trailing slash, and Minimal APIs do not expose `HEAD` for `GET` (D12) | accept the differences: breaks "a URL that does not exist returns not-found" and crawler `HEAD` requests |
| `PostureGate` over `EndpointDataSource` | the framework has no "every endpoint must have this metadata" check, and third-party maps create endpoints with none | a code-review convention: the constitution calls silence a build failure |
| Table-driven video worker instead of pg-boss | pg-boss has no .NET client and its tables are internal | port pg-boss's schema: brittle, versioned internals |
| Dual-run coexistence rules (shared keys, one job owner, per-server limiter counters) | the user asked to keep the current server and deploy job | big-bang cutover: the largest possible batch before any feedback |

## Open questions and owner actions

The questions are the specification's Q1 to Q5 (`spec.md`, Open Questions); this plan records only what it decided about each:

- **Q1** Principle I: **resolved** on 2026-12-17; the owner amended the constitution to 5.0.0 (spec A-008).
- **Q2** Cutover shape: domain by domain is recommended; the owner's deploy instruction decides.
- **Q3** Migrations after Node is retired: deferred.
- **Q4** Keep-alive: `dotnet-server` follows the constitution; fixing Node's default is the owner's call.
- **Q5** CI: no workflow is added by default; the boundary, freshness and gitignore checks run under `dotnet test` (T019).

Actions only the owner can take, none of which this command did:

1. Supply the deploy instruction (and confirm self-contained `linux-x64` publish, the `supervisor` program settings, the proxy, and where the client shells live for `CLIENT_DIST_PATH`).
2. Run the **read-only Argon2 parameter census** on the production database (query in `research.md` D11) so S4 can choose a library.
3. Decide the **libvips LGPL** and **ffmpeg / `libx264` GPL** questions for the host binary (D19).
4. Decide whether to fix Node's keep-alive default.
5. `git switch -c 052-dotnet-server` before implementation; this command created a spec directory, not a branch.

## Post-design Constitution re-check: result

Re-evaluated after Phase 1 design with the table above. **No new violation appeared.** Two findings changed the design:

- **Baseline (keep-alive)**: reading the constitution against `env.ts` showed the Node code defaults `KEEP_ALIVE_TIMEOUT_MS` to 72 000 ms while the constitution forbids a default. The .NET design now refuses to boot in production without it (`contracts/configuration.md`, spec Q4).
- **Principle V**: the first design leaned on framework defaults in several places; the table in Technical Context lists each default that is now set explicitly.

No principle is violated: Principle I is met under 5.0.0 by one typed definition per language and the three replacement checks above. **GATE: PASS.**
