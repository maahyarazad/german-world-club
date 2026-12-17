# Research: The platform API on ASP.NET Core 10

**Feature**: 052-dotnet-server | **Date**: 2026-12-16

How to read the evidence marks used below:

| Mark | Meaning |
|------|---------|
| **[doc]** | stated on a Microsoft Learn page that was read in full |
| **[doc-trunc]** | stated on a page whose tail was cut off; the tail came from a model summary and is less reliable |
| **[pkg]** | read from a NuGet or GitHub package page (version and date as shown on 2026-12-16) |
| **[repo]** | read in this repository's code |
| **[known]** | my own knowledge of a .NET API; **not** on any page read here; each is attached to a spike |
| **[not on page]** | the page was read and does not say; treat as unknown |

Nothing here was run: no Node server was booted (its `.env` may point at a real database, and its jobs would
send real mail and push), and no .NET code exists yet. Every "spike" below is a question that code must answer
before the slice that depends on it.

---

## 1. What exists today (the thing being ported)

All **[repo]**.

| Fact | Value |
|------|-------|
| Server source | ~37,200 lines, 307 files; 25 modules under `src/modules/` (`admin-dashboard admins auth cities devices events marketplace media merchant-cities messaging offer-categories offers onboarding organisations profile profiling public push rag redemptions referrals seo server-faults stores threads`) |
| HTTP surface | ~201 route declarations over ~153 unique paths; prefixes: `/admin` 46, `/merchant` 22, `/threads` 21, `/auth` 16, `/marketplace` 15, `/push` 14, `/profile` 11, `/member` 10 |
| Tests | 280 files, ~36,700 lines; 207 files skip loudly without a database; 182 use `app.inject` (in-process, no socket), 2 use a real socket |
| Schema | 53 plain-SQL migrations in `server/migrations/`, applied by a 100-line runner into `schema_migrations(filename)`; triggers, partial unique indexes, deferred constraint triggers and `FOR UPDATE` are load-bearing |
| Shared contracts | `packages/contracts`: 32 files, 5,485 lines, **Zod 4 schemas** plus constants plus *logic* (`checkMobile`, `profilingSteps`, `sniffImageType`, `playableVideoOf`, `aspectOf`, `CATEGORY_DEFS`, `isExpoPushToken`) |
| Bootstrap | 16 numbered plugins (00 request-context … 15 openapi); order is semantic |
| Auth | EdDSA (Ed25519) JWT, 24 h; opaque refresh token stored as SHA-256; Argon2id (explicit 19456/2/1); OTP digest `sha256("<challengeId>:<code>")`; Redis denylist `denylist:sid:<sid>` |
| Jobs | 12 cron jobs via `croner` (`protect: true` = in-process overlap only), `enabled` read from `job_definitions` on every tick, runs logged to `job_runs`; **two** durable queues via pg-boss (video derivatives; push kick) |
| Outbound | SMSGlobal (SDK), SMTP (nodemailer), Expo push + FCM (`expo-server-sdk`, `firebase-admin`), geocoding, payments stub, pgai/Anthropic *inside PostgreSQL* (RAG), `sharp`, `ffmpeg` (spawned) |
| Deploy | `deploy-server.yml` (manual): `npm ci --omit=dev`, rsync `server/` + `packages/contracts` + `node_modules` over ssh, then `pkill -f "[g]wc-server.ts"` and PM2 restarts it. Root `workspaces` = `server`, `client`, `packages/*`, `expo-client/...` |

Two things found while reading that this feature does **not** change but the owner should know:

1. `CRAWLER_ALLOWLIST` says crawlers are "verified by reverse DNS in production"; `isAllowlistedCrawler` only checks the `User-Agent` substring, which anyone can send to skip the `public-read` limit. Ported as it is.
2. `docker-compose.yml` is a `pgai` vectorizer worker, unrelated to the API; the RAG route calls `ai.ollama_embed` / `ai.anthropic_generate` in SQL. No Anthropic SDK is needed in .NET.

---

## 2. Decisions

### D1 — Platform: .NET 10, ASP.NET Core 10, Minimal APIs on Kestrel, no controllers

**Decision**: `net10.0`, C# 14, `WebApplication`, endpoints by `MapGroup` + `Map{Get,Post,Put,Patch,Delete}`.
**Rationale**: The Request Delegate Generator turns `Map*` calls into request delegates **[doc]**; MVC controllers are not part of that. Minimal APIs also give endpoint metadata, groups and endpoint filters, which is where posture, route class and buckets attach.
**Alternatives**: MVC controllers (RDG does not apply; heavier model binding); FastEndpoints/Carter (a second abstraction over the thing the user asked to use directly).

### D2 — Request Delegate Generator: on, without Native AOT, and its diagnostics are build errors

**Decision**: `<EnableRequestDelegateGenerator>true</EnableRequestDelegateGenerator>`; **no** `PublishAot`. Every endpoint is a literal `Map*` call whose handler is a method group or a `static` lambda. `RDG002` and `RDG004`–`RDG013` go in `WarningsAsErrors`. No data-driven endpoint registration.
**Rationale** **[doc]**:
- RDG "turns each Map method into a RequestDelegate", for `MapGet/MapPost/MapPatch/MapPut/MapDelete`; with Native AOT it is compiled at build time, without it the delegates are "compiled in memory … when the app starts".
- It is "implicitly enabled" with `PublishAot` or trimming, and "can be manually enabled even when not using Native AOT" to cut start-up time.
- Diagnostics are **warnings** that "don't prevent the app from building"; for RDG002 the framework "falls back to generating the request delegate at runtime". Handlers must be "a lambda expression, method group references, or references to read-only fields or variables".

A silent fallback is exactly the failure mode this repository refuses elsewhere ("silence fails the build"), so the warnings are promoted.
**Caveats**:
- **[not on page]**: how `MapGroup`, an extension method that wraps `Map*`, or a `Map*` inside a loop behaves. The slice convention (`contracts/slice-conventions.md`) uses extension methods per slice; spike **S1** proves RDG still sees them.
- **[not on page]**: the pages list `MapGet/Post/Patch/Put/Delete` only. Routes that need `HEAD` or several verbs (`MapMethods`) may stay on the runtime path. See D12 for the one place this matters.
- **[not on page]**: no test recipe. Spike S1 defines one from `EmitCompilerGeneratedFiles`, which **[doc]** says writes generated files under `obj/Debug/<tfm>/generated/`.
- The Native AOT page's compatibility table **[doc]** marks Minimal APIs "Partial", MVC "Not supported", and says incompatible features "throw exceptions at run time". This, plus the native libraries (NetVips, NSec) and `FirebaseAdmin`, is why AOT is not pursued. The user asked for RDG, not AOT.
**Alternatives**: leave RDG implicit (silent reflection fallback); AOT (constrains every library for no stated gain).

### D3 — Vertical Slice Architecture, one web project, enforced by architecture tests

**Decision**: one project `Gwc.Server`; `Features/<Domain>/<UseCase>/` holds the endpoint, request, handler, validator and response of one use case. `Platform/` holds what the Fastify `plugins/`, `decorators/` and `hooks/` held. Rules in `contracts/slice-conventions.md`; an architecture test (NetArchTest or hand-rolled reflection over the assembly, **version to pin at implementation**) fails the build when a slice references another slice's handler.
**Rationale**: The Node layout (`routes` → `controller` → `application/`) is already one folder per domain with one file per use case, so the mapping is mechanical: module → `Features/<Domain>`, `application/<x>.ts` → `<X>/Handler.cs`, `routes.ts` + `controller.ts` → `<X>/Endpoint.cs`. One project, not one per slice, because projects add build cost and no isolation the test does not give.
**Alternatives**: layered Clean Architecture (the repo already moved off layers in feature 006 toward modules; re-layering is the opposite of the request); one project per domain (cross-domain reuse such as `VISIBLE_POST` and `inViewerCity` then needs published contracts projects, which is overhead at this size).

### D4 — CQRS: DispatchR, `ValueTask<T>` everywhere, our own `ICommand`/`IQuery` markers

**Decision**: package **`DispatchR.Mediator`** (+ `DispatchR.Mediator.Abstractions`), pinned centrally. All handlers return `ValueTask<TResult>`. `Platform/Cqrs` declares `ICommand<TSelf,TResult>` and `IQuery<TSelf,TResult>` deriving from DispatchR's `IRequest<TSelf, ValueTask<TResult>>`. Pipeline, in `options.PipelineOrder`: logging → validation → transaction (commands only). Authorization is **not** a pipeline step: object-level rules need the loaded target inside the transaction (Principle II). Post-commit effects use `INotification`, published after the transaction commits (persist-before-notify).
**Rationale** **[pkg]**:
- `DispatchR.Mediator` 2.3.1, 11 Jul 2026, MIT, targets `net8.0;net9.0;net10.0` (net10 added in 2.2.0). Reflection at registration only; "zero runtime reflection after registration" is its claim. No numeric benchmark in the README text (images only).
- API shape: `IRequest<TRequest, ValueTask<TResponse>>`, `IRequestHandler<TRequest, ValueTask<TResponse>>` with `Handle(request, cancellationToken)`; registration `AddDispatchR(assembly, withPipelines: true, withNotifications: true)` or an options overload with `PipelineOrder`.
- Pipeline behaviours are a chain (`NextPipeline` set by DI), one generic behaviour **per return kind**; the README warns a bare `Task`/`ValueTask` "may stop pipelines from triggering" (and elsewhere says it "supports void, Task, or ValueTask": the two statements conflict). Standardising on `ValueTask<T>` needs one behaviour family and avoids the conflict.
- Notifications publish sequentially; there is no `INotificationPublisher` equivalent. Stream requests exist (`IStreamRequest`).
**Risks (recorded, not hidden)**:
- **The NuGet id `DispatchR` is a different, unrelated 2023 package.** The right id is `DispatchR.Mediator`. A build check fails on any `csproj` or `Directory.Packages.props` entry named exactly `DispatchR`.
- One maintainer, 56 commits, 417 stars, ~355k downloads, no wiki, README is the only documentation; outside contributors appear only in release notes; four releases in about nine weeks (2.1.2 on 8 May, 2.2.0 on 9 May, 2.3.0 on 29 May, 2.3.1 on 11 Jul 2026), so expect churn. Mitigation: the only DispatchR-coupled surface is two marker interfaces and one registration call, so replacing it is a change to `Platform/Cqrs`, not to slices. Pin the version; review each bump.
- **[not on page]** handler lifetime options. The README registers handlers scoped. Spike **S2**: a scoped handler with a scoped `GwcDbContext` per request, `ICommand`-only behaviours (does an open-generic behaviour with a `where TRequest : ICommand<…>` constraint bind correctly?), and the order list.
**Alternatives**: MediatR (licence change to commercial for new versions is the reason many teams left; not verified here, so not used as an argument); hand-rolled dispatch (the user named DispatchR); direct handler injection with no mediator (loses the pipeline).

### D5 — Rate limiting: the built-in middleware with a Redis-backed limiter and two stages

**Decision**: `AddRateLimiter` / `UseRateLimiter` for the whole feature. Limiters are `System.Threading.RateLimiting` limiters; a custom `RedisFixedWindowLimiter : RateLimiter` (Lua `INCR`+`PEXPIRE`, the same fixed-window the Node plugin uses) backs the named buckets in production; an in-memory twin is used in development and tests. A bucket is a C# record with `required` `Dimension`, `Max`, `Window` and `OnStoreError` (`FailOpen` | `FailClosed`), so omitting the failure mode **does not compile** (today `assertBuckets` does it at boot). Two stages:
1. **Middleware stage** (`ip` dimension): one `PartitionedRateLimiter<HttpContext>` per bucket, chained into `GlobalLimiter` with `PartitionedRateLimiter.CreateChained`; returns "no limit" when the matched endpoint does not list that bucket.
2. **Endpoint-filter stage** (`account`, `phone`, `challenge`, `session` dimensions): an `IEndpointFilter` that runs after authentication and binding and acquires the same limiter objects. This is Fastify's `hookFor`: only `ip` can be keyed at `onRequest`; the others need a principal or a parsed body.
Both stages write the same `rate-limited` problem, `retry-after`, and the draft `ratelimit-limit/remaining/reset` headers on **every** response (a `Response.OnStarting` callback), because Node's `addHeaders` emits them on success too.
**Rationale**:
- **[doc]** `UseRateLimiter` "must be called after `UseRouting` when rate limiting endpoint specific APIs are used" (global-only limiters may come before routing). It places it after routing and before authentication, which keeps the existing rule "rate limits before authentication so an unauthenticated flood is cheap to refuse". The page says nothing about placement relative to authentication or CORS.
- **[doc]** "The rate limiting middleware keeps its counters in memory in each app instance … there is no built-in shared store". Redis is not mentioned. The existing server refuses to boot in production without Redis for this reason, so a Redis-backed limiter is required, not optional. The page's own advice is "a custom limiter with a shared store".
- **[doc]** Combining: `PartitionedRateLimiter.CreateChained(a, b)` "runs all the input limiters in sequence" for the global limiter; `RateLimiter.CreateChained(...)` inside a policy requires "a lease from every limiter in the chain", disposing earlier leases in reverse if one rejects; time-based limiters "do not return permits already taken, so order matters". Two named policies on one route: **[not on page]**. We avoid the question by owning the stacking.
- **[doc]** `OnRejected(context, ct)`; `RejectionStatusCode` shown as 429, **default not stated**; `Retry-After` is written by hand from `lease.TryGetMetadata(MetadataName.RetryAfter, …)`; the framework does **not** add `RateLimit-*` headers; `FixedWindowRateLimiter` reports `RetryAfter` metadata only in 11/12 docs, not 10, so our limiter supplies it itself.
- **[doc]** warnings: partitioning on user input enables DoS and each distinct key allocates a limiter that can "exhaust memory"; partitioning by IP is spoofable (BCP 38). Our keys are bounded (a hash of the email or number, TTL'd in Redis, no per-key in-process limiter for the Redis kind).
- The crawler allow-list is `RateLimitPartition.GetNoLimiter` **[known]**; the page does not mention it.
**Not changed**: the sign-in "independent second bucket" workaround disappears; each bucket is an explicit acquire, so there is no once-per-request marker to clear. Business quotas stay in PostgreSQL (`db/counters.ts`), never here.
**Spike S3**: `GetNoLimiter`, global chaining with a custom `RateLimiter`, two-stage keys, success-path headers, Redis failure honouring `OnStoreError`, and the 429 body.
**Alternatives**: in-memory built-in limiters only (violates "limits across instances" and the production-Redis rule; acceptable only if the owner declares one instance forever); `AspNetCoreRateLimit` (third-party, would duplicate the first-party feature the user asked for).

### D6 — Middleware order is written once, in one file, and tested

**Reconciled against a running Node server (T041, 2026-12-17).** The first draft of this decision followed the plugin filenames and put canonical-origin and legacy-redirects before routing AND before everything else. `server/src/app.ts` (lines 216 to 292) registers them after load shedding, CORS, CSRF, JWT and auth. Fastify runs global `onRequest` hooks in registration order, and route-level hooks (the rate limiter, `app.guard`, validation) after all of them, so what answers first is decided by that order, and it was recorded, not assumed. **[run]** on a Node server with `NODE_ENV=test` and a scratch database holding four `legacy_redirects` rows, canonical host `localhost:3101`, non-canonical host `127.0.0.1:3101`:

| Request | Node answers | Which means |
|---|---|---|
| `GET /ABOUT` on the non-canonical host | `301` to `http://localhost:3101/about`, `cache-control: public, max-age=3600` | canonical-origin runs before routing |
| `GET /about/`, `GET /about?utm=1` | `301` to `/about` | trailing slash and unknown query are stripped |
| `GET /NO/SUCH` on the non-canonical host | `404` problem, NO redirect | an unmatched path is gated (`postureFor`), and a gated path is exempt |
| `GET //about` | `404`, NO redirect | the posture lookup does not match `//about`, so it is gated and exempt |
| `GET /health/live` on the non-canonical host | `200` | `/health/` is exempt by prefix (`startsWith`, case-sensitive) |
| `GET /Health/Live` | `404` | not exempt by prefix, folded nowhere (health is VERBATIM), and routing is case-exact |
| `GET /old-page` (legacy) on either host | `301` to `/about`, `cache-control: private, no-store` | legacy-redirects; on the non-canonical host the canonical redirect answers first |
| `GET /retired` (legacy, status 410) | `410` | |
| `GET /member/events` and `GET /admin/admins` (legacy rows on GATED routes), anonymous | `301` to `/about` | **legacy runs before the route-level guard, on any path** |
| the same, with `Authorization: Bearer garbage` or `Cookie: gwc_at=garbage` | `301` | **authentication does not refuse at the global hook level**; the refusal is the route's `app.guard` |
| `POST /old-page` with no cookie | `301` | **legacy applies to every method, not only GET and HEAD** |
| `HEAD /old-page` | `301` | |
| `POST /old-page`, `POST /ABOUT`, `POST /auth/sign-in` each with `Cookie: gwc_at=garbage` and no token | `403` | **the CSRF check answers before legacy and before routing** |
| `OPTIONS /ABOUT` on the non-canonical host, `Origin` and `Access-Control-Request-Method` set | `204` | **the CORS preflight answers before canonical-origin** |
| any redirect above | carries `vary: origin`, `access-control-allow-credentials`, `access-control-expose-headers` and the full security-header set, and NO `ratelimit-*` | CORS and security headers apply to every response; the per-route rate limiter has not run yet |

**Decision**: `Platform/Pipeline.cs` calls every `app.Use…` in the order below; `PipelineOrder.Sequence` is the same list as data, `PipelineOrderTests` asserts what `Pipeline.Build` applied is that sequence with the not-yet-built slots left out, and `PostureGate` refuses to boot on a different one.

```
1  ForwardedHeaders            (before anything that reads scheme, host or client IP)         [doc]
2  RequestId                   (ULID TraceIdentifier; client's id kept as x-client-request-id)
3  RequestLogging / redaction
4  ExceptionHandler            (IExceptionHandler -> problem+json, server_faults row)         [doc: early]
5  SecurityHeaders + CSP nonce (every response, including redirects and the exception handler's)
6  Compression                 (wraps the body of everything below, redirects included)
7  ETag
8  LoadShedding                (503 first; /health/* exempt)                                  [run: Node's under-pressure precedes CORS]
9  Cors                        (the preflight answers here, and the CORS headers go on every response)
10 Csrf                        (unsafe method + access/refresh cookie + no Bearer -> 403, route-agnostic)
11 CanonicalOrigin (301)       (GET/HEAD, public posture only)
12 LegacyRedirects             (ANY method, ANY path, 301 or 410)
13 HeadAsGet                   (see D12)
14 Routing
15 CaseExactRoutes             (404 when the path differs from the pattern's literals by case)
16 RequestTimeouts             (after UseRouting)                                              [doc]
17 RateLimiter                 (after UseRouting, before authentication)                       [doc]
18 Authentication              (EdDSA token -> session -> principal)
19 Authorization               (posture, gates, permissions)
20 Endpoints
```

**What changed from the first draft, and why each is observable:** (a) load shedding moved ahead of CORS, CSRF, canonical and legacy, because Node's `under-pressure` hook is registered before them, so a shed request is never redirected; (b) CORS moved from after routing to before canonical, because the preflight is answered there (`204`, not a redirect or a 404), and its headers are on every response; (c) CSRF moved from "the authorization step" to its own pre-routing slot, because `registerCsrfHook` reads only the method, the two cookies and the `Authorization` prefix, never the route, and answers before legacy-redirects; (d) legacy-redirects stays before routing but is understood to apply to every method and path, gated ones included, and to run AFTER CSRF; (e) compression and ETag moved ahead of the redirects, because the redirects are responses too.

**Rationale** **[doc]**: forwarded headers first and before HSTS; exception handling early; `UseRequestTimeouts` after exception handling and routing; `UseRateLimiter` after routing. `UseCors` with a default policy may sit before routing. The page's numbered list is for Razor/MVC; the order above is derived from Node's behaviour, not copied. **[doc]** custom middleware: "Don't call `next.Invoke` during or after the response is sent"; setting headers after the response starts throws, which is why headers that must appear on every response go through `OnStarting`. Convention-based middleware takes scoped services as `InvokeAsync` parameters, not constructor parameters **[doc-trunc]** (DI page).
**Alternatives**: spread `Use` calls across extension methods (the order is then invisible, which the current numbering was invented to avoid); keep the first draft's order (rejected: it answers `403`, `204` and `503` as `301` in the cases above).

### D7 — Deadlines: `AddRequestTimeouts` policy per route class

**Decision**: one named policy per route class in `ROUTE_BUDGETS` (17), attached by the endpoint's route-class declaration; `TimeoutStatusCode = 503`; `WriteTimeoutResponse` writes the `request-deadline-exceeded` problem. `BudgetGate` ports `assertBudgets` and runs before `app.Run()`. Every handler and every `NpgsqlCommand`, `HttpClient` and Redis call receives the request's cancellation token. Kestrel: `RequestHeadersTimeout`, `MinRequestBodyDataRate`, `KeepAliveTimeout` from env, per-route `MaxRequestBodySize` for uploads.
**Rationale** **[doc]**: `AddRequestTimeouts`/`UseRequestTimeouts`; `RequestTimeoutPolicy` has `Timeout`, `TimeoutStatusCode` (example 503) and `WriteTimeoutResponse` (can set content type and write the body; whether it sets the status is not said, so set both); `.WithRequestTimeout("policy")`; the signal is `HttpContext.RequestAborted`; `Abort()` is **not** called automatically and the app "may still produce a success or failure response"; if it produces none, **504** by default; the middleware does not fire under a debugger; it must come after `UseRouting`.
**Differences from Fastify that matter** (Fastify's deadline *races* the handler so the caller is always answered on time, **[repo]** `12-deadline.ts`):
- A handler that ignores the token is not pre-empted by this middleware **[doc]** (it is unclear what the client then sees). Spike **S6** tests it on a real socket and, if the answer is late, adds a `Task.WhenAny` race with the same caveat Fastify has (the work is not killed, the answer is on time).
- The Fastify deadline includes the time the upload takes (headers to end of handler); whether the .NET timer covers body upload is **[not on page]**; S6 measures it with a 25 MB body over a throttled socket, mirroring `tests/media/app-upload-shape.test.ts`.
- Fastify's `requestTimeout` (whole request received within 30 s) has no Kestrel twin. The closest are `RequestHeadersTimeout` and `MinRequestBodyDataRate`; the route-class deadline is the ceiling. `CONNECTION_TIMEOUT_MS > REQUEST_TIMEOUT_MS` is re-expressed as `deadline < RequestHeadersTimeout + upload ceiling` and asserted.
**Tests**: in-memory `TestServer` cannot see Kestrel timeouts or request-body streaming (Node's own history: `app.inject` hid a bug that aborted every POST with a body; `tests/ops/deadline-over-http.test.js` exists because of it). A `KestrelFixture` binding an ephemeral port is mandatory for D7, D12 and upload tests.
**Alternatives**: a hand-written deadline middleware (duplicates a first-party feature the user listed); Polly timeout only (inbound deadline is a pipeline concern, outbound is Polly's).

### D8 — Outbound dependencies: Polly v8 pipelines, keyed, with fail-closed enforced by shape

**Decision**: one `ResiliencePipeline` per dependency (`payments`, `sms`, `mail`, `geocoding`, `redis`, `mediaImage`, `mediaVideo`, `pushExpo`, `pushFcm`, `rag*`), registered as keyed services (`[FromKeyedServices("sms")]`); thresholds copied from `config/breakers.ts` (`errorThresholdPercentage` → `FailureRatio`, `volumeThreshold` → `MinimumThroughput`, `resetTimeout` → `BreakDuration`, timeout → `TimeoutStrategy`). `ShouldHandle` excludes business rejections (today's `errorFilter`). A dependency's `UnavailableBehaviour` is a `required` property. `FailClosedGate.RunAsync` has **no** fallback parameter, so "a fallback on a fail-closed dependency" cannot be written (today it throws at run time).
**Rationale**: keyed DI **[doc-trunc]**: `AddKeyedSingleton/Scoped/Transient`, `[FromKeyedServices]` on minimal-API parameters and middleware; *.NET 10 change*: `GetKeyedService` (singular) with `KeyedService.AnyKey` now throws, so never use `AnyKey`.
**Unverified**: Polly and `Microsoft.Extensions.Resilience` versions and the exact option names for the circuit breaker are **[known]**, not read; pin and confirm at implementation. Opossum's rolling-window defaults differ from Polly's `SamplingDuration`; thresholds are a starting point to be exercised by the induced-failure suite.
**Alternatives**: `Microsoft.Extensions.Http.Resilience` handlers only (covers `HttpClient`, not Redis/SMTP/ffmpeg); bare `try/catch` (loses the gate).

### D9 — Load shedding: a small middleware over thread-pool and memory signals

**Decision**: `LoadSheddingMiddleware`: refuse with 503 `service-unavailable` + `Retry-After: 10` when `ThreadPool.PendingWorkItemCount`, working set or GC heap cross thresholds; `/health/live` and `/health/ready` exempt.
**Rationale**: Node's signals (event-loop delay and utilisation) do not exist in .NET; thread-pool queue length is the nearest analogue **[known]**. **[doc]** `ConcurrencyLimiter` caps concurrent requests but does not measure pressure. Starting numbers: heap 1 GiB and RSS 1.5 GiB from `08-under-pressure.ts`; the queue threshold is **unknown** and must come from `bench:*`. Not a doc fact; recorded as a hypothesis to measure (S15).

### D10 — Authentication: a custom scheme, EdDSA through NSec, our own small JWS verifier

**Decision**: `AuthenticationHandler<GwcAuthOptions>` (scheme `gwc`) reads `gwc_at` or `Authorization: Bearer`, verifies an Ed25519 JWS, then runs the same liveness check as `liveSession` (Redis `denylist:sid:<sid>`, then the `sessions` row). The verifier is ~100 lines in `Platform/Auth/AccessTokenVerifier.cs`: accept **only** `alg = "EdDSA"` and `typ = "access"` (never `none`, never an HMAC variant), verify the signature with NSec over `base64url(header).base64url(payload)`, check `exp`/`iat` with 30 s skew, compare `aud` with the route's expected audience *later*, at authorization, so a wrong audience is 403 (as today) and anything else is the `unauthenticated` problem.
**Rationale**:
- **[pkg]** there is **no** Ed25519 type in `System.Security.Cryptography` for .NET 10 or 11: dotnet/runtime #63174 "Add support for Ed25519" is open, milestone *Future*; .NET 10 added ML-KEM, ML-DSA and SLH-DSA instead. `Microsoft.IdentityModel` has no shipped EdDSA (issue #2426 open since 2023).
- **[pkg]** candidates: `NSec.Cryptography` 26.4.0 (30 Apr 2026, MIT, Ed25519 `SignatureAlgorithm`, native libsodium ≥1.0.22 <1.0.23; net9 listed, net10 "computed"); `ScottBrady.IdentityModel` 4.1.0 (Nov 2024, EdDSA JWT for `Microsoft.IdentityModel`, BouncyCastle underneath, net8/net9 only); `BouncyCastle.Cryptography` 2.7.0 (managed; Ed25519 not shown on the page); `jose-jwt` has **no** EdDSA.
- NSec is the only recently maintained package whose page confirms Ed25519, and libsodium is also a candidate for Argon2 (D11), so one native library serves both. Writing the JWS layer ourselves is the cost; it is small and fully testable, and the alternatives are stale (ScottBrady) or unconfirmed (BouncyCastle).
**Security notes**: the verifier is security-critical code. Required negative vectors: `alg:none`, `alg:HS256` signed with the public key as secret, wrong `typ`, wrong `aud`, expired, `exp` missing, tampered payload, truncated signature, non-canonical base64url. `CryptographicOperations.FixedTimeEquals` for every digest compare (OTP, refresh hash).
**Unverified, spike S5**: NSec's import of PKCS#8 and SPKI PEM (`KeyBlobFormat.PkixPrivateKey`/`PkixPublicKey` **[known]**; the NuGet page does not say), per-RID packaging of libsodium, and net10 compatibility at run time. Cross-signing both ways with the Node keys is the acceptance test.
**Authorization**: the access posture is endpoint metadata (`AccessPosture`); one `IAuthorizationHandler` implements `authenticate` + the member gates + `requirePermission`; an `IAuthorizationMiddlewareResultHandler` **[known]** writes the problem. Permissions are resolved per request with a 30 s snapshot cache and explicit `Invalidate(id)` after commit, as today. **Coexistence note**: an invalidation made on one server cannot reach the other's cache, so a grant revoked on server A stays live on B for up to 30 s. The Node design already accepts this for multiple instances ("Other instances still wait out the TTL").
**`peekViewer`** (landing pages): `IViewerPeek` runs the same gates against a stand-in and sets no principal; same rule as `10-auth`.
**Alternatives**: `JwtBearer` (needs `Microsoft.IdentityModel`, which has no EdDSA); switch the platform to RS256/ES256 (would invalidate every live token and break Node↔.NET interop; out of scope).

### D11 — Passwords: verify any stored Argon2id parameters; bound concurrency; census first

**Decision (provisional, S4 decides)**: `Konscious.Security.Cryptography.Argon2` 1.3.1 (MIT, managed, Argon2id) with a ~40-line PHC parser/formatter; `libsodium` (`crypto_pwhash_str_verify` through NSec or `Geralt`) is the benchmarked alternative. A `SemaphoreSlim(maxConcurrentHashes)` bounds concurrent hashes. The dummy-hash path for unknown accounts is kept.
**Rationale**:
- **[pkg]** `Isopoh.Cryptography.Argon2` 2.0.0 is from Aug 2023, licence shown inconsistently (CC BY 4.0 on NuGet vs CC0-1.0 on GitHub), Argon2id and PHC parsing not confirmed: rejected. Konscious 1.3.1 (Jun 2024, MIT) confirms Argon2id and has **no** PHC parsing. `Geralt` 4.5.1 (12 Dec 2026, MIT, net10 only, libsodium native) lists Argon2id; its PHC verify API was not read.
- **[pkg]** node-argon2's *library defaults* are m=65536, t=3, p=4, not the 19456/2/1 the code sets explicitly **[repo]** (`passwords.ts`). Verification is unaffected because every stored PHC string carries its own `m,t,p`; a verifier must honour whatever is stored.
- **[known, unverified]** libsodium's Argon2 supports parallelism 1 only. If any stored hash has `p > 1`, libsodium cannot verify it and Konscious can. This is why the choice waits for a census.
- **Memory under concurrency is a new risk.** Node's `argon2` runs on libuv's pool of 4 threads, an implicit cap of 4 concurrent hashes. One hash at m=19456 uses ~19 MiB; unbounded .NET concurrency could allocate ~19 MiB × N. Hence the explicit cap.
**S4 (needs the owner, not code)**: run a read-only census against the real database and give the result: `SELECT substring(password_hash from '^\$argon2[a-z]+\$v=\d+\$m=\d+,t=\d+,p=\d+') AS params, count(*) FROM (SELECT password_hash FROM members UNION ALL SELECT password_hash FROM admin_users UNION ALL SELECT password_hash FROM organisation_users) t GROUP BY 1;` (table and column names to be confirmed against the migrations). Also benchmark both libraries on the production hardware.
**Compatibility test**: Node-hashed fixtures (including a non-ASCII password and one hashed with the library defaults) verify in .NET; .NET-hashed output starts `$argon2id$v=19$m=19456,t=2,p=1$` and verifies in Node; reference vectors from the Argon2 spec.

### D12 — Routing parity traps: case, slash, HEAD, 405

**Decision**: three small pieces of `Platform` code, each with a test over a corpus of known-bad paths (a constitutional gate class):
- **`CaseExactRoutes`** middleware after routing: 404 `not-found` if the request path's literal segments differ from the matched pattern's by case. ASP.NET Core routing is case-insensitive **[known]**; Fastify's default is case-sensitive, so `/Auth/Sign-In` is a 404 today.
- **Trailing slash**: `/health/live/` is a 404 today; ASP.NET Core ignores a trailing slash **[known]**. The same middleware rejects it, except where `CanonicalOrigin` has already redirected a public path.
- **`HeadAsGet`**: Fastify exposes a `HEAD` for every `GET` (`exposeHeadRoutes` default) **[known]**; Minimal APIs do not. Crawlers and link-preview bots use `HEAD`. A middleware rewrites `HEAD` to `GET` for routes that declare a `GET`, restores the method after, and Kestrel suppresses the body **[known]**; avoids `MapMethods`, which the RDG pages do not list.
- 405 vs 404 for a wrong method, and the `Allow` header, are asserted against Node's behaviour, whatever it is.
**Spike S9** runs the corpus against both servers and records each difference as accepted or fixed.

### D13 — Errors: one `IExceptionHandler`, `ThrowOnBadRequest` forced on

**Decision**: `ProblemExceptionHandler : IExceptionHandler` builds the RFC 9457 body exactly as `14-error-handler.ts` does (`type`, `title`, `status`, `detail`, `instance`, `requestId`, `errors[]`, allow-listed extension members that can never overwrite a standard one). The catalogue is the owner-supplied static class `Problems` (`contracts/owner-supplied/Problems.cs`, namespace `GermanWorldClub.Shared.Contracts`), hand-written, not generated; `ProblemCatalogueTests` compares it with `errors.ts` (73 of 73 equal when compared on 2026-12-17). The supplied `ProblemResult` is extended to write `requestId`, `errors[]`, extension members and `application/problem+json; charset=utf-8`, and its MVC overload is dropped (Minimal APIs only). `RouteHandlerOptions.ThrowOnBadRequest = true` in every environment. `UseStatusCodePages` + `AddProblemDetails` cover bodiless 404/405. The `INTERNAL` path records a `server_faults` row from an allow-listed shape, not awaited, never throwing.
**Rationale** **[doc]**:
- `IExceptionHandler.TryHandleAsync(HttpContext, Exception, CancellationToken)` returns `ValueTask<bool>`; handlers run in registration order; `true` stops the chain and the handler must write the whole response (returning `true` without writing gives a 404 and an error log); singleton lifetime; useless without `UseExceptionHandler`.
- `ThrowOnBadRequest` "defaults to `true` in Development and `false` elsewhere": outside Development a binding failure writes a bare 400 and **bypasses** custom handlers. Without forcing it on, malformed JSON would not get our envelope in production. Unsupported content type gives 415.
- In .NET 10 "unhandled exceptions default to 500 unless the handler sets both `Response.StatusCode` and `ProblemDetails.Status`" (a later release preserves `BadHttpRequestException.StatusCode`); our handler sets the status explicitly (413 → `media-too-large`, as `problemFor` does).
- **.NET 10 diagnostics**: a handled exception is not logged or counted by default; `ExceptionHandlerOptions.SuppressDiagnosticsCallback = _ => false` restores it, which the fault-recording design relies on.
- Problem `type`s are RFC 9457 URIs; clients branch on `type`, never `detail` (repo rule). The `detail` for 5xx is the generic string.
- The `errors[].message` strings are Ajv/Zod text today and will be FluentValidation text; `path` is the JSON pointer without its leading slash (`address/street`) or `(body)`. **Open**: audit the web and app for any use of `errors[].message` (S10).
- The `text/html` error page for browsers (`wantsHtml`) is ported with the CSP nonce.
**Not read**: whether `TypedResults.ValidationProblem` is relevant (page does not say); we use our own shape.

### D14 — Data access: EF Core 10 over Npgsql, database-first

**Decision** (owner's instruction, 2026-12-17; it replaces the first version of this decision, Npgsql + Dapper with Node's SQL copied): `Microsoft.EntityFrameworkCore` 10.0.16 and `Npgsql.EntityFrameworkCore.PostgreSQL` 10.0.4 **[pkg]** (the provider's 11.x supports only `net11.0`), one singleton `NpgsqlDataSource`, a scoped `GwcDbContext`. The model is scaffolded from the database Node's migrations build, completed by a generated enum layer, committed in `Generated/Model/` and checked for freshness (T018). EF never owns the schema: no migrations, no `EnsureCreated`. A query that reaches a response ends in a projection; what EF cannot express (row locks, advisory locks, `SET LOCAL`) is an interpolated `SqlQuery` or `ExecuteSql`. The rules, and what was run to establish them, are in `contracts/data-access.md`. `statement_timeout` = tightest deadline − 100 ms, `application_name=gwc-dotnet` and pool max 10 stay connection-string options, and the microsecond `version` strings stay formatted by the database (`to_char`).
**Rationale** **[run]**: the first version rejected an ORM because integrity is the database's job (Principle IV) and a mapping layer is a second place a column list lives. Both objections were tested and not argued: the model is generated from the database, so it is not a second list, and the guarantees were exercised through EF: an append-only trigger refused EF's update, row and advisory locks held, and `SET LOCAL` worked. Running it also found what the defaults get wrong, each now a rule with a test: the scaffolder skips 49 enum columns and the keys that include one; EF's automatic savepoint breaks `thread_post_media_guard`; a raw `text` parameter makes a `citext` lookup case-sensitive; a null parameter compiles to `IS NULL` and would show city-less content to a city-less viewer.
**Costs, stated**: the SQL is no longer literally Node's, so the parity suites are the proof of equal behaviour and not a diff; a cold start of about 1.3 s (debug build) is paid at boot by `ModelWarmUp`; throughput against Node is unmeasured (T195); and a Node migration now requires a model refresh.
**Detail**: `DATABASE_URL` is a URI; Npgsql's string is key/value **[known]**; a converter and its test come first. `bigint`/`numeric` reach Node as strings and `timestamptz` as a JS `Date` (ISO, three fractional digits); .NET must reproduce what the *wire* shows (a `GwcDateTimeConverter` writing `yyyy-MM-ddTHH:mm:ss.fffZ`; per-DTO decisions for counts), and the recorded-shape comparison (T105) catches the rest (R10).
**Alternatives**: Npgsql + Dapper with the SQL copied (the first decision; its raw-SQL path survives as EF's own `SqlQuery` for any single query that misses a budget); a hand-written EF model (675 columns by hand and no freshness check); EF migrations (two owners of the schema while both servers run, spec A-003).

### D15 — Validation: FluentValidation in a pipeline behaviour

**Decision**: FluentValidation validators per request, run by the validation behaviour; failure → `validation-failed` (or `invalid-mobile` for the mobile field, as `problemFor` does) with `errors[]`. Pinned at implementation (version not read).
**Rationale**: the .NET 10 built-in `AddValidation()` was **not** confirmed by any page read ("page does not say" for the binding, antiforgery and OpenAPI pages), so it is not relied on. The Zod request schemas in `packages/contracts` are what a person reads to write a validator; nothing is generated from them. The validators are held to Node by a differential test over HTTP: one corpus of valid and invalid bodies is sent to both servers, and the status, the problem `type` and `errors[].path` must agree.
**Alternatives**: DataAnnotations (cannot express the cross-field rules in `profilingSteps`); hand-written checks in handlers (validation scattered across 150 handlers).

### D16 — JSON: System.Text.Json, source-generated, DTOs are the response allow-list

**Decision**: one `GwcJsonContext : JsonSerializerContext` listing every wire DTO (`sealed record`), camelCase, nulls written where Node writes `null` and omitted where Node omits the key (decided per DTO from the shape Node was observed to write), UTF-8 without BOM, `application/json; charset=utf-8`.
**Rationale** **[doc]**: Minimal APIs are "optimized for System.Text.Json, which requires the source generator" under Native AOT; registered with `ConfigureHttpJsonOptions(o => o.SerializerOptions.TypeInfoResolver = GwcJsonContext.Default)`: **replaced, not chained**. Chaining it in front of the default resolver compiled, ran, and silently serialised an unregistered response type through reflection (`contracts/problem-responses.md` §5). Without AOT reflection also works, but the explicit context is what makes the DTO list a reviewable allow-list (the replacement for Principle VI's removed-then-restored serialisation guard). A `[JsonSerializable]` list that omits a type fails fast, which is the point.

### D17 — Contracts: generated from the TypeScript package, never retyped by hand

**Decision**: a Node script in `dotnet-server/parity/export/` (outside every workspace; imports `../../packages/contracts` and, for the route manifest, the Node app's route table) emits, into `dotnet-server/contracts-generated/`:
1. `route-manifest.json` (schema: `contracts/route-manifest.schema.json`);
2. `Permissions.g.cs` (`MODULES`, `FLAGS`, `AUDIENCES`), `Constants.g.cs` (cookie names, TTLs, `ACCEPTED_MEDIA_TYPES`, `BREAKPOINT_WIDTHS`, request-id patterns);
3. `vectors/*.json`: input→output pairs recorded from the TypeScript logic that has to exist twice (`checkMobile`, `profilingSteps`, `profilingMissing`, `sniffImageType`, `CATEGORY_DEFS` modes, `digitsForPurpose`, `isExpoPushToken`).
4. `problems.json`: type, title and status of every `PROBLEMS` entry, used only to compare with the hand-written catalogue;
5. `shapes.node.json`: the committed baseline of Node's response shapes, recorded by running the parity suites against Node; the oracle once Node is retired.
No schema is generated and Zod is not used (spec A-006).
**Route-table seam is unproven (spike E1, added by `/speckit-tasks`):** `buildApp()` awaits every plugin before returning, so a hook added afterwards sees no routes; `app.routePostures()` gives `(method, url, auth)` only. `findRoute` or a loader shim around `fastify` are the two candidates. Also: the second bucket on a route (`app.rateLimitIndependent`) lives in a `preHandler` closure that route config does not expose, so those are audited by hand into `parity/manifest/buckets.json` and proved by a behavioural 429 test. The generated files are committed and a CI step regenerates and diffs them, so a field renamed in the package is a failing diff in `dotnet-server`.
**Rationale**: Principle I exists because rules written twice drift. A C# server cannot import TypeScript, so the next-best guarantee is that nothing is written twice *by hand* that can be generated, and what must be written twice (logic) is held to recorded vectors. This is part of the replacement protection in the 5.0.0 Sync Impact Report of the constitution.
**Risk R2**: mobile-number validity uses `libphonenumber-js` today; the C# port (`libphonenumber-csharp`, Apache-2.0 **[known]**) carries its own metadata release, so a newly allocated range can differ. Vectors catch known cases only; S13 lists the version pair and an accepted-difference policy. A mismatch fails open or closed? Decision needed from the owner if S13 finds one: today it would be the Node answer.

### D18 — Jobs: a hosted scheduler with the same `job_definitions` / `job_runs` protocol; durable work from table state

**Decision**: `JobScheduler : BackgroundService` evaluates each job's cron (`Cronos` **[known]**, pin at implementation), reads `enabled` from `job_definitions` **on every tick**, writes the `job_runs` row at start and updates it at finish, guards overlap in-process, and additionally holds a session-level `pg_try_advisory_lock` per job name on a dedicated connection for the length of the run (a transaction-scoped lock would not span it), so two **.NET** instances cannot run one tick. Node does not take this lock, so it protects .NET against .NET only. `JOBS_ENABLED` has **no default** in `dotnet-server` until the owner declares which server owns jobs; a boot without it logs and schedules nothing. The two pg-boss queues are **not** ported: the push kick is dropped (the one-minute sweep already covers a lost kick, **[repo]** `jobs.ts`), and video derivatives are driven by table state (an in-process `Channel` kicks immediately; a one-minute sweep claims `processing` assets with `FOR UPDATE SKIP LOCKED`).
**Rationale**:
- **[repo]** Node takes **no** cross-process lock; `Cron({protect:true})` is overlap protection inside one process. Two live servers would both fire every job.
- **[repo]** which jobs survive a double run: `sessions.expire`, `sessions.prune-orphans`, `otp.cleanup`, `push.prune-devices`, `marketplace-expiry`, `server-faults.prune` are idempotent statements; `mail.deliver` claims rows with a lease and `FOR UPDATE SKIP LOCKED` ("two instances can drain concurrently"); `push.deliver` claims `pending → sending` in one statement (at-most-once); `denylist.prune` and `sitemap.invalidate` are no-ops or per-process. **Two are not established by anything read: `onboarding.auto-approve` (goes through `applyDecision`) and `push.receipts`.** Task: audit both before any overlap.
- **[repo]** `processVideoJob` "is exact when two workers run one asset: it locks the row and writes and charges only the files that are missing", which is what lets the .NET worker and a Node worker coexist briefly without a queue handshake. Retry semantics of the old queue (limit 2, 30 s, backoff, 600 s expiry) must be re-created as `attempts`, `not_before` on the sweep; a failed asset keeps its reason (FR-059 in the media spec).
**Cutover rule**: only one server schedules at a time; the runbook stops Node's scheduler (or Node itself) before `JOBS_ENABLED=true` on .NET, and the first thing checked afterwards is `job_runs` for overlapping starts. Disabling a job in `job_definitions` still stops it on both, because both read the same table.
**Alternatives**: Hangfire.PostgreSql / Quartz / TickerQ (new schema and a second source of truth next to `job_definitions`, which staff already control from the console); porting pg-boss's tables (internal, versioned, brittle).

### D19 — Media: NetVips for images, `ffmpeg` as a process, content sniffing kept

**Decision**: `NetVips` 3.2.0 + `NetVips.Native.linux-x64` 8.18.8 (glibc) for decode, auto-orient, strip, resize and WebP/PNG/JPEG encode at `thumb 160 / small 400 / medium 800 / large 1600` with the existing per-variant quality (`62/70/76/80`) and the "never upscale, last variant clamped to source width" rule; `ffmpeg` spawned directly (as today) from `FFMPEG_PATH`, SIGKILL after the budget; the content-sniffing table in `@gwc/contracts/media` ported with vectors; HEIC refused before libvips sees it; the original never served; Range requests (`206`/`416`, `Accept-Ranges`) on delivery; the existing content-addressed `file_storage` layout and `asset_variants` rows are read and written unchanged.
**Rationale** **[pkg]**:
- NetVips is MIT (3.2.0, 1 Jan 2026); the native package is **LGPL-3.0-or-later** (8.18.8, 28 Nov 2026), "versions are in sync with libvips". `sharp` is also libvips, so resize kernels, EXIF handling and encoders should match closely. Codec list in the README: JPEG, PNG, Ultra HDR, WebP, AVIF, TIFF, GIF, SVG input.
- `ImageSharp` rejected: Six Labors Split License requires a paid licence for closed-source for-profit use by a business above US$1M gross revenue, and its page lists no AVIF. `Magick.NET` (Apache-2.0, ~98 MB package, different engine) and `SkiaSharp` (MIT, AVIF/WebP not verified) are fallbacks.
**Not on any page, spike S7**: libvips pixel limit and `fail_on` behaviour for the `MEDIA_MAX_PIXELS` bomb guard, sequential access, `Cache` memory settings, whether the bundled build can *decode* HEIC (it must still be refused), and which AVIF encoder is bundled.
**What is allowed to differ**: derivative *bytes*. The contract is format, dimensions, the `thumb ≤ 8 KB from a 2 MB source` budget (SC-019 of the media spec), metadata stripped, and `ready` only when derivatives exist. Existing derivatives stay valid and keep being served; only newly processed assets are produced by NetVips.
**Owner decisions (recorded, as feature 051 did for H.264)**: LGPL libvips shipped as a shared library with the application (obligations: notice, ability to replace the library); the `ffmpeg` binary (today `ffmpeg-static` supplies one built with GPL `libx264`) must now be provided by the host, so the H.264 and GPL decisions of feature 051 apply to whatever binary the owner installs. The server reads `FFMPEG_PATH` and refuses video upload (503) if it is absent, rather than failing a job later.
**Alternatives**: `Magick.NET` (output differs from sharp's; larger); decoding in a sidecar Node service (keeps a Node dependency, the thing being removed).

### D20 — Outbound integrations

| Dependency | Decision | Evidence / unknown |
|------------|----------|--------------------|
| Mail | `MailKit` over SMTP, multipart text+HTML, inline `cid:gwc-logo` attachment, `Auto-Submitted` header, the `mail_outbox` lease protocol unchanged | **[known]** MailKit; template content and `CANONICAL_ORIGIN` link rule ported as data |
| SMS | `HttpClient` to SMSGlobal's REST API behind the existing country policy; `SMS_DEV_LOG` rules | The npm `smsglobal` SDK is a REST client with a signed `Authorization` header; its exact signing was **not read**. S11: read the SDK source and SMSGlobal's API docs, then port |
| Push (Expo) | `HttpClient` + a `PushTransport` interface; chunking, gzip, receipts, `priority: high`, `isExpoPushToken` | `expo-server-sdk` has no .NET twin read here; S11 |
| Push (FCM) | `FirebaseAdmin` (Google's .NET Admin SDK) **[known]** | feature 044 chose `firebase-admin` for being the production sender's library; the .NET twin keeps that. Version/net10 not read; S11 |
| Geocoding, payments | ported from `integrations/geocoding.ts`, `payments.ts` (42 and 131 lines) | not yet read in full |
| RAG | the same SQL through Npgsql, with the `ai.*` session settings | `ask.ts` is SQL; no SDK |
| Redis | `StackExchange.Redis` **[known]**; keys `denylist:sid:<sid>` (SETEX 86400), the sitemap cache is per-process | key names **[repo]** |

### D21 — Public face: server-rendered HTML, nonces by middleware, golden headers

**Decision**: `Features/Public` and `Features/Seo` port `modules/public` and `modules/seo` with string templates and an `HtmlEscape` helper (no Razor: the Node templates are TS strings and have no client script by design). A `CspNonce` middleware generates a nonce per response and stamps `<script>`, `<style>`, `<link rel=stylesheet>` as `withCspNonces` does. Built client assets are served through `MapStaticAssets` or a branch with an explicit posture; there is **no** `MapFallbackToFile` (Principle III: a success response carrying fallback content is prohibited).
**Header set**: helmet's exact output (CSP with `default-src 'self'`, `frame-ancestors 'none'`, HSTS `max-age=31536000; includeSubDomains`, `Referrer-Policy: strict-origin-when-cross-origin`, plus helmet's defaults) is **recorded from the running Node server per route class** into golden files by the parity harness, not reproduced from memory. The `X-Robots-Tag` and `Cache-Control: private, no-store` rules come from `postureFor` (`seo/surfaces.ts`), ported.
**Landing pages**: `app.peekViewer` markers `<!--gwc:account|signin|footer|partners-->` in `client/index.html` and `en.html` (feature 022, 035) are filled the same way; the anonymous page stays byte-for-byte the shell with its public caching and **no** `Vary: Cookie`. Where the shell files live on the host (`client/dist`?) is an environment setting (`CLIENT_DIST_PATH`), to be named in the owner's deploy instruction.
**`verify:seo`**: it imports `buildApp()` and uses `inject` **[repo]**, so it cannot be pointed at .NET. The parity harness gets an HTTP crawler with the same checks (SC-006).
**Canonical origin**: `03-canonical-origin.ts` ported as a middleware before routing; public paths lower-cased with `ToLowerInvariant`; unknown query parameters stripped (the allow-list `MEANINGFUL_PARAMS` is empty); `VERBATIM` paths exempt. Culture is invariant process-wide.

### D22 — Logging and redaction: Serilog, central scrubbing, a log-scan test

**Decision**: `Serilog.AspNetCore` writing JSON to stdout (supervisor owns the file), with a scrubbing enricher that removes the property names in `REDACT_PATHS` (including the `*.email`, `*.mobile`, `*.code`, `*.token`, `*.password_hash` wildcard families), masks the value of `q` in the logged URL, never logs bodies or `Cookie`/`Authorization`/`x-csrf-token`/`Set-Cookie` headers, and passes fault `message`/`stack` through the ported `ops/scrub.ts`. The test that seeds a known secret and email, makes requests, and scans every log line is ported.
**Rationale**: the repo's rule is "redaction configured centrally so it applies to code not yet written". `Microsoft.Extensions.Compliance.Redaction` works from *annotated* values **[known]**, so unannotated code would still leak: that is a reasoned judgement, not a page read here.
**Alternatives**: built-in JSON console logger plus a hand-written `ILoggerProvider` wrapper (no structured destructuring control).

### D23 — Configuration: same variable names, typed options, boot refusals

**Decision**: `GwcOptions` bound from environment variables with the **existing names** (`DATABASE_URL`, `REDIS_URL`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `CANONICAL_ORIGIN`, `TRUST_PROXY`, `KEEP_ALIVE_TIMEOUT_MS`, `REQUEST_TIMEOUT_MS`, `FILE_STORAGE_PATH`, `MEDIA_*`, `SMSGLOBAL_*`, `SMTP_*`, `FCM_*`, `EXPO_ACCESS_TOKEN`, `RAG_*`, `ANTHROPIC_API_KEY`, `CORS_ORIGINS`, `LOG_LEVEL`, `SERVER_FAULTS_PER_MINUTE`, …; full table in `contracts/configuration.md`), `ValidateOnStart`, and a tiny `.env` loader for the content root so the host-owned `.env` convention continues. Production refuses to boot in exactly the cases `env.ts` does **[repo]**: `CANONICAL_ORIGIN`, `TRUST_PROXY`, `REDIS_URL`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` or `EXPO_ACCESS_TOKEN` unset; `REDIS_ENABLED` not `true`; `SMS_DEV_LOG` on; FCM partly set; `CONNECTION_TIMEOUT_MS ≤ REQUEST_TIMEOUT_MS`. **Plus one the Node code does not make:** `KEEP_ALIVE_TIMEOUT_MS` unset (constitution Baseline: keep-alive "MUST have no silent default. Production startup MUST fail when they are unset"; the Node code defaults it to 72 000 ms; spec Q4). The constitution wins for new code. `NODE_ENV` is read as a fallback when `ASPNETCORE_ENVIRONMENT` is unset, so the host's existing `.env` keeps working; with neither set the environment is Production, ASP.NET's own safe default. `HostOptions.ShutdownTimeout` and supervisor's `stopwaitsecs` must agree (S14).
**Proxy trust** — the trap: Node's `TRUST_PROXY` is a **hop count**. **[doc]** `ForwardedHeadersOptions` has `ForwardLimit` (default 1; `null` removes the limit and the page says only to do that with known proxies), `KnownProxies` (default `::1`), `KnownNetworks` (default `127.0.0.0/8`; the page does not mention a .NET 10 `KnownIPNetworks` rename), `RequireHeaderSymmetry` (default false), `ForwardedHeaders` default `None`; headers are processed right to left; the immediate peer must match a known proxy or network or **no** header is processed; the page says nothing of a hop count. Mapping: `TRUST_PROXY=N` → `ForwardLimit = N`, `ForwardedHeaders = XForwardedFor | XForwardedProto | XForwardedHost`, peer trust = loopback plus an optional `TRUSTED_PROXY_CIDRS`. If the peer is not trusted, forwarded headers are **silently ignored**, every client looks like the proxy, and all rate limits collapse into one bucket (R6). S8 tests it on a real socket and adds a boot-time log of the effective values. `ASPNETCORE_FORWARDEDHEADERS_ENABLED` is **not** used ("does not enable `KnownProxies` restriction" **[doc]**). `AllowedHosts` is set to the canonical host: **[doc]** an empty list "allows all hosts" and the page warns of spoofed links.
**Keep-alive**: `Limits.KeepAliveTimeout` is set from `KEEP_ALIVE_TIMEOUT_MS`, which has **no default in production** (it must exceed the proxy's idle timeout, which only the deployment knows; 72 s against a 60 s proxy is the Node README's example). Kestrel's own default was **not stated** on the page, so no library default ever decides it (Principle V). **[doc]** it and the headers timeout are not enforced with a debugger attached.
**Bind**: `ASPNETCORE_URLS` or `Kestrel:Endpoints` to `http://127.0.0.1:<port>` **[doc-not-stated]** (the Kestrel page defers endpoint configuration; the Nginx page uses `127.0.0.1:5000`); HTTPS is the proxy's job.

### D24 — OpenAPI: the built-in generator, gated, and a build-time document for diffing

**Decision**: `Microsoft.AspNetCore.OpenApi` (`AddOpenApi`, `MapOpenApi().RequireAuthorization(settings.read)` at `/admin/openapi/v1.json`); a UI package chosen at implementation (the page says no UI is included); the unauthenticated development copy exists only inside `if (builder.Environment.IsDevelopment())`; build-time generation with `Microsoft.Extensions.ApiDescription.Server` writes `obj/<project>.json` in CI, and a test diffs the operations and response schemas against the Node document.
**Rationale** **[doc-trunc]**: OpenAPI **3.1 is the .NET 10 default** (Node emits 3.1.0 too); `MapOpenApi` can be given an authorization policy; the build-time generator "runs the entry point against a mock server", so **startup gates must not throw while the document is generated** (guard with an entry-assembly or environment check). Endpoint names (`WithName`) become `operationId` and "startup throws if two endpoints share a name". Transformers exist; the page does not show adding a security scheme (S12).

### D25 — Uploads: stream the multipart body, never `IFormFile`

**Decision**: media upload endpoints read the body with `MultipartReader`, counting bytes against `MEDIA_MAX_BYTES`, sniffing the first bytes before accepting, writing to a temp path outside the web tree with a random name, then handing to the media handler. `DisableAntiforgery()` is **not** used: unsafe cookie-borne requests go through our CSRF filter (D26) and bearer requests are exempt, as in `csrf-on-request.ts`.
**Rationale** **[doc-trunc]**: `IFormFile` is buffered, moving to a temp file above 64 KB; `FormOptions.MemoryBufferThreshold` 64 KB, `MultipartBodyLengthLimit` 128 MB, Kestrel `MaxRequestBodySize` default 30 MB (the last two from the truncated tail); the page's own security guidance: never trust `FileName`, store under a random name, enforce size limits server-side, do not trust `Content-Type`, scan before use. The Node pipeline already streams and sniffs (`file-type`); this keeps it. **[doc-trunc]** `[FromForm]` binds the antiforgery token and the antiforgery middleware's automatic JSON mode is .NET 11/12 only, so none of it is used on .NET 10.
**Constraint**: the whole upload must fit `media-upload`'s 25 s deadline (S6).

### D26 — CSRF and sessions that cross servers

**Decision**: re-implement `@fastify/csrf-protection`'s double-submit exactly: secret cookie `gwc_csrf`, token in `x-csrf-token`, same token construction, checked for unsafe methods when the request carries `gwc_at` or `gwc_rt` and no bearer token, before authentication. The token algorithm is a small public algorithm of the `csrf` npm package (`salt-hash`, SHA-1 over `salt-secret`) **[known, unverified]**, so S5b reads `@fastify/csrf` and the `csrf` package source and records test vectors both ways.
**Rationale**: with the same CSRF algorithm a browser can hold a secret from one server and be accepted by the other, which is what makes a domain-by-domain cutover (D27) smooth. If S5b finds the algorithm cannot be reproduced, the fallback is accepted and documented: one `csrf-token-invalid` (a problem type the clients already retry on, **[repo]** `14-error-handler.ts`) per browser at the flip, and no mixed-server session for unsafe requests (cut over the `/auth` group and the unsafe routes together).
`ASP.NET`'s own `IAntiforgery` is **not** used: on .NET 10 its JSON-API mode does not exist (**[doc-trunc]**: automatic CSRF middleware is 11/12 only) and its token format is not interoperable.

### D27 — Coexistence and cutover

**Decision** (recommendation; the owner's deploy instruction decides):
1. **Phase A, build**: nothing deployed. `dotnet-server` runs only in CI and on laptops against a scratch database.
2. **Phase B, stage beside**: on staging, run `dotnet-server` on its own loopback port with `JOBS_ENABLED` unset, against the **staging** database, with the **same** JWT keys, Redis and `file_storage`.
3. **Phase C, shift by domain**: the reverse proxy sends one domain's path prefixes to .NET at a time, driven by an `owner` column in a generated `route-ownership.json`. Order, lowest blast radius first: `/health`, `/media` delivery (read-only), reference/read-mostly (`/cities`, `/member/events`, offers browse), then Threads, marketplace, messaging, onboarding/profiling, merchant side, push, then `/auth` **together with** CSRF and the unsafe routes, then the public pages and sitemap last (they carry the SEO risk), then jobs.
4. **Phase D, jobs**: stop Node's scheduler, set `JOBS_ENABLED=true` on .NET, inspect `job_runs` for overlap.
5. **Phase E, retire Node**: separate decision and separate feature.
**Rollback** per domain: point the prefix back at Node. Possible because the port changes no schema and mints nothing Node cannot read.
**What must stay compatible while both run** (frozen, `data-model.md`): every table and column, the Redis key, JWT keys and claims, cookie names and attributes, CSRF construction, OTP digest, refresh-token hash, Argon2 PHC, `file_storage` layout, the `job_definitions`/`job_runs` protocol.
**Known looseness during overlap** (accepted, documented): rate-limit counters are per server (a bucket shared by routes on both servers counts separately); permission snapshots are cached per server for 30 s; the sitemap cache is per process; the two servers' log formats differ.
**Why not a single big-bang flip**: ~200 endpoints at 100% parity before anyone can use the new server is the largest possible batch; the domain-by-domain path buys feedback, at the price of the compatibility list above. If the owner prefers a flip, the same work applies and phase C becomes one step.

### D28 — Tests: the same suite over HTTP against both servers, plus .NET-native tests

**Decision**:
- **Parity harness** (`dotnet-server/parity/`, TypeScript, Vitest, standalone `package.json`): seeds a scratch database with the existing `tests/helpers` ideas, mints Ed25519 access tokens directly with `node:crypto` and the test key, sends **real HTTP** to `BASE_URL`, and asserts. The same file runs against Node and .NET. It owns the authz matrix, the error envelope, rate-limit headers, problem types, the response-shape comparison against Node (`lib/shape.ts`; no Zod, no generated schema), the not-found corpus, redaction scan, the SEO crawler, and the cross-sign tests.
- **.NET tests** (`Gwc.Server.Tests`, xUnit **[known]**): unit tests, handler tests against the scratch database, `WebApplicationFactory` for in-memory pipeline tests, **and** a `KestrelFixture` on a real socket for D7, D12, D23, D25. Tests that need a database skip loudly without one, as the Node suites do.
- **Architecture tests**: slice isolation, no `SELECT *`, persistence rules (no `…Raw` SQL, no migrations, no entity on the wire), endpoints have posture, no package named `DispatchR`, no `new HttpClient`.
**Constraint**: the harness must not be an npm workspace. Root `workspaces` includes `packages/*`; the deploy job runs `npm ci --workspace=server --workspace=packages/contracts --include-workspace-root`, which fails if the lockfile is out of step. `dotnet-server/parity/` is outside every glob. It depends on `@gwc/contracts` by relative path.

---

## 3. Spikes (each is a question code must answer; none has been run)

| ID | Question | Blocks | Done when |
|----|----------|--------|-----------|
| S1 | Does RDG generate for `MapGroup` + per-slice extension methods? Do `HEAD`/`MapMethods` fall back? What is the "served by RDG" test? | every slice | a build with `EmitCompilerGeneratedFiles` lists each endpoint; RDG diagnostics are errors |
| S2 | DispatchR: scoped handlers with a scoped connection; marker-constrained open-generic behaviours; `PipelineOrder`; after-commit notifications | every slice | a test slice passes with a rolled-back transaction visible to the handler |
| S3 | Rate-limit composition: `GetNoLimiter`, chained `GlobalLimiter`, custom Redis `RateLimiter`, success-path headers, `OnStoreError` | P0 | a bucket test matrix passes; Redis killed mid-test honours fail-open and fail-closed |
| S4 | Argon2 census (owner) and library benchmark; concurrency cap | auth slice | census result recorded; chosen library verifies Node vectors both ways |
| S5 | NSec PEM import; Ed25519 cross-sign; negative vectors. **S5b**: CSRF algorithm vectors | auth slice | 4 of 4 directions and every negative vector pass |
| S6 | Request timeouts: non-cooperating handler, upload-body coverage, 503 body, real socket | P0, media | 25 MB throttled upload behaves as SC-007 |
| S7 | NetVips: pixel limit, sequential, strip, orient, AVIF encoder, HEIC refused, `thumb ≤ 8 KB` | media | media suites ported and green |
| S8 | `TRUST_PROXY` → `ForwardLimit` + known networks behind a real proxy; untrusted-peer behaviour | P0 | client IP correct at 1 and 2 hops; boot log shows effective values |
| S9 | Routing corpus: case, slash, `HEAD`, 405, `//`, `%2F`, unknown method | P0 | every difference accepted or fixed |
| S10 | `ThrowOnBadRequest`, malformed JSON/415/413 mapping; clients' use of `errors[].message` | P0 | envelope identical for each class |
| S11 | SMSGlobal signing; Expo HTTP; `FirebaseAdmin` on net10; geocoding; payments | push/SMS | provider fakes and one staging send each |
| S12 | OpenAPI build-time generation with gates guarded; security scheme transformer | P4 | CI diff against Node's document |
| S13 | `libphonenumber-csharp` vs `libphonenumber-js` vectors and metadata versions | onboarding | zero known differences or an accepted list |
| S14 | SIGTERM drain under supervisor; `stopwaitsecs` vs `ShutdownTimeout` | P5 | in-flight request completes, exit 0 |
| S15 | Load-shedding thresholds from `bench:*` on .NET | P0 | recorded numbers |

## 4. What was not read

- No `.NET` code was compiled or run; no NuGet restore was attempted.
- Pages truncated in the fetch (tails summarised by a model, so lower trust): parameter binding, routing, antiforgery, file uploads, the error-handling overview, the DI overview. Facts taken from those tails are marked **[doc-trunc]**.
- Not fetched at all: NSec API docs, Polly, FluentValidation, Serilog, MailKit, `FirebaseAdmin`, `Cronos`, `StackExchange.Redis`, `libphonenumber-csharp`, xUnit and NetArchTest; they are marked **[known]** with a version to pin.
- EF Core 10.0.16 and `Npgsql.EntityFrameworkCore.PostgreSQL` 10.0.4: versions resolved from NuGet on 2026-12-17; behaviour **run** against a scratch PostgreSQL 17.11, not only read (`contracts/data-access.md` §9).
- Not read in the Node code: `integrations/geocoding.ts`, `payments.ts`, `mail.ts` bodies, the other 100 or so `application/*.ts` files (SQL will be copied as each slice is ported), `plugins/04`, `06`, `00`, and `ops/metrics.ts`.
