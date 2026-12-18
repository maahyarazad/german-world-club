# Spike results: `dotnet-server`

One section per spike from `research.md` section 3, plus the route-table seam (E1) and the CSRF sub-spike (S5b). A spike is a **question the code must answer**: its section is written by the task named under it, from something that was run, never from reading documentation.

Fields: **Question** (what is being asked), **Method** (what will be run, and what proves it), **Result** (what happened, with the numbers), **Decision** (what the plan does because of it), **Date** (when it ran, ISO). `Not run` in Result means no spike task has executed yet; nothing below is a finding until its Result says so.

| Label | Meaning |
|-------|---------|
| **[run]** | executed in this repository, with the command and its output recorded here |
| **[known]** | from documentation or experience and not executed; never a Result on its own |

## S1

- **Task**: T029
- **Question**: Does RDG generate for `MapGroup` + per-slice extension methods? Do `HEAD`/`MapMethods` fall back? What is the "served by RDG" test?
- **Blocks**: every slice
- **Method**: `tests/Gwc.Server.Tests/Rdg/SpikeEndpoints.cs` maps every shape a slice might use; `EmitCompilerGeneratedFiles` writes the generator's output to `obj/generated`; `RdgSites` decodes each `[InterceptsLocation(1, data)]` (the data is a 16-byte hash, the little-endian int32 character offset of the call's method name, and the UTF-8 file name) and `RdgCoverageTests` requires an interception at the offset of every `.Map*(` call in the source. The same shapes are then run on a real Kestrel.
- **Result** [run, 7 of 7 pass; SDK 10.0.400, .NET 10 ASP.NET Core]:
  1. **Compiled by RDG**: `MapGroup(...).MapGet` with a lambda; `MapGet` with a method group taking `[FromServices]` and a `CancellationToken`; `MapPost` with `[FromBody]` + `[FromServices]` + token; **the literal `MapPost` inside an extension method on `RouteGroupBuilder`** (the slice convention); `MapGet` returning `ValueTask<IResult>`; `MapDelete`; `MapPut` and `MapPatch` with a body; **`MapMethods` with `["HEAD"]` and with `["GET","HEAD"]`**; **`Map`** (any verb). All 11 call sites are intercepted, each with the parameters bound and answered correctly on a real socket. The research page's list (Get, Post, Put, Patch, Delete only) is narrower than what the SDK does; `MapMethods` and `Map` do NOT fall back.
  2. **A handler typed `RequestDelegate` is NOT compiled and raises NO diagnostic**: `app.MapGet("/x", requestDelegateVariable)` builds with 0 warnings and runs on the run-time reflection path. This is the silent fallback the plan feared, and the only thing that sees it is the interception check. The existing `RDG002` and `RDG004` to `RDG013` errors do not.
  3. **`MapGet` does not answer `HEAD`** (405); a route that maps `HEAD` does. Fastify answers `HEAD` for every GET (`exposeHeadRoutes`), so the middleware `HeadAsGet` (research D12, T065) is needed and is not made redundant by RDG.
  4. **A request body type is part of the JSON allow-list too.** With `GwcJsonContext` replacing the resolver, `[FromBody] SpikeBody` where `SpikeBody` is not registered answers **500** on the first request (`NotSupportedException` while binding), not at boot and not as a 400.
- **Decision**: (a) the extension-method convention in `slice-conventions.md` §3 stands; no change to where the literal `Map*` call is written. (b) The check is `RdgCoverageTests.Every_Map_call_in_the_real_server_is_compiled_by_the_generator`, which reads `src/Gwc.Server/obj/generated` (emission is on in `Gwc.Server.csproj`) and fails for any call without an interception, naming `file:line`; it is vacuous until the first endpoint exists. (c) A handler is a method group or a lambda, never a value typed `RequestDelegate`. (d) `HEAD` stays in `HeadAsGet`, but the stated reason "the RDG pages do not list `MapMethods`" is withdrawn: `MapMethods` would be compiled, and is not used because `HEAD` is derived once, centrally. (e) Every request DTO and every `.Produces<T>` type must be registered in `GwcJsonContext`; because an omission is a 500 at the first call, `PostureGate` (T076) also checks, at boot, that every JSON-body parameter type and `Produces<T>` type of every endpoint is registered, naming `METHOD /pattern`.
- **Date**: 2026-12-17

## S2

- **Task**: T022
- **Question**: DispatchR: scoped handlers with a scoped connection; marker-constrained open-generic behaviours; `PipelineOrder`; after-commit notifications
- **Blocks**: every slice
- **Method**: a throwaway test (`DispatchRSpikeTests`, since replaced by `tests/Gwc.Server.Tests/Cqrs/CqrsPipelineTests.cs`, which asserts the same claims against the real behaviours; the spike's own behaviours had to go because DispatchR registers every behaviour it finds in a scanned assembly), run against the scratch database through `AddDispatchR` (DispatchR.Mediator 2.3.1) with a scoped `GwcDbContext`, `ValidateScopes` and `ValidateOnBuild` on. A command inserts a `legacy_redirects` row and calls `SaveChangesAsync`; a behaviour opens the transaction; a different connection reads the result. Each test carries a counter-assertion (a failing command leaves no row, the other `PipelineOrder` gives the other nesting, a query opens no transaction).
- **Result** [run, 7 of 7 pass]:
  1. **A behaviour and its handler get the SAME scoped `GwcDbContext`**, and two scopes get two contexts. The handler's `SaveChanges` joins the transaction the behaviour opened: a command that throws AFTER `SaveChangesAsync` leaves no row visible to another connection, and the same command without the throw leaves one.
  2. **PipelineOrder is honoured**: the first type listed is the outermost (`[Outer, Tx]` runs `outer>` then `tx>`, and `committed` before `<outer`); `[Tx, Outer]` swaps the nesting.
  3. **An `INotification` published by the behaviour after `CommitAsync` runs after the commit and sees the row from another connection** (`notified(visible=True)` follows `committed`). A command that throws publishes nothing.
  4. **A behaviour constrained to commands CANNOT be registered** (the plan assumed it could): `AddDispatchR` throws `System.ArgumentException: GenericArguments[0], 'ReadRedirect', on 'ConstrainedTransactionBehavior`2[TRequest,TResponse]' violates the constraint of type 'TRequest'` from `ServiceRegistrator.RegisterHandlers` (`MakeGenericType`), at boot, the moment ANY request in the scanned assembly does not satisfy the constraint. Two further findings made it impossible to work around: **`RegisterPipelines = true` scans the assembly for every behaviour and registers it, whether `PipelineOrder` lists it or not**, so an unlisted constrained class breaks every registration in that assembly too; and **`ExcludeHandlers` filters handlers, not behaviours** (tried: the same exception).
  5. **The shape that works** is an unconstrained open generic (`where TRequest : class, IRequest<TRequest, ValueTask<TResponse>>`) that asks at run time whether the request is a command through a non-generic marker interface (`request is ICommandMarker`) and otherwise calls `NextPipeline.Handle` unchanged. A query then runs `outer>` and never `tx>`. `IMediator` can be injected into a behaviour without a cycle.
- **Decision**: `ICommand<TSelf,TResult>` also implements a non-generic `ICommandMarker`; `TransactionBehavior` is an unconstrained open generic with the run-time check (`slice-conventions.md` §4 updated). **No pipeline behaviour may carry a generic constraint beyond `IRequest<,>`**: `Gwc.Architecture.Tests` enforces it (T036), because the failure is at registration and a new constrained behaviour would take the whole server down at boot. A query still passes through the transaction behaviour's frame, which does nothing. Use `AddDispatchR(options => ...)` with `Assemblies`, `RegisterPipelines`, `RegisterNotifications`, `PipelineOrder` (a `List<Type>`) and, in tests only, `IncludeHandlers` to keep a test's handlers apart.
- **Date**: 2026-12-17

## S3

- **Task**: T067
- **Question**: Rate-limit composition: `GetNoLimiter`, chained `GlobalLimiter`, custom Redis `RateLimiter`, success-path headers, `OnStoreError`
- **Blocks**: P0
- **Method**: Built and exercised on a real socket (BucketTests): in-memory window, a store that throws, and a real redis-server stopped mid-test (skips where redis-server is absent).
- **Result**: See Decision.
- **Decision**: The framework's AddRateLimiter was NOT used. A hand-written two-stage design is simpler and exact: stage 1 is a middleware (IpStageLimiter) counting every ip-dimension bucket of the matched endpoint after routing and before authentication; stage 2 is an IEndpointFilter (AccountStageFilter) that Declare() attaches automatically when a route names a non-ip bucket. Each bucket is an explicit acquire, so two buckets on one route both count. ratelimit-limit/remaining/reset are written from OnStarting on every response (the tighter bucket wins); retry-after only on a refusal. A fail-closed bucket whose store is down answers 503 service-unavailable with Retry-After: 10 (a deliberate 5xx, not INTERNAL, so no server_faults flood). Keys for email, mobile and challenge are SHA-256 hashed (bounded size, no contact detail in Redis), so those windows are not shared with Node while both run; ip and principal-id keys are the same text.
- **Date**: 2026-12-17

## S4

- **Task**: T088
- **Question**: Argon2 census (owner) and library benchmark; concurrency cap
- **Blocks**: auth slice
- **Method**: Not run. Done when: census result recorded; chosen library verifies Node vectors both ways.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S5

- **Task**: T087
- **Question**: NSec PEM import; Ed25519 cross-sign; negative vectors. **S5b**: CSRF algorithm vectors
- **Blocks**: auth slice
- **Method**: Not run. Done when: 4 of 4 directions and every negative vector pass.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S5b

- **Task**: T077
- **Question**: Can the double-submit CSRF algorithm of `@fastify/csrf-protection` (secret cookie `gwc_csrf`, token in `x-csrf-token`) be reproduced exactly, so a token minted by either server verifies on the other?
- **Blocks**: the CSRF filter (T077)
- **Method**: Read @fastify/csrf-protection and @fastify/csrf source. Recorded 8 (secret, token, valid) vectors from the Node library in contracts-generated/vectors/csrf.json (written by hand with a one-off node command, not yet by parity/export, so export:check does not know it).
- **Result**: See Decision.
- **Decision**: Reproducible: token = salt(8 base-62) + '-' + base64url(SHA-256(salt + '-' + secret)); secret = base64url(18 random bytes); no expiry, user info or HMAC (app.ts sets none). CsrfTokens.Verify accepts every valid vector and rejects the tampered ones, so a token minted by either server is accepted by the other. Node's cookie is gwc_csrf, not signed, not httpOnly, SameSite=Lax, Path=/, Secure in production. The fallback of D26 is not needed.
- **Date**: 2026-12-17

## S6

- **Task**: T071
- **Question**: Request timeouts: non-cooperating handler, upload-body coverage, 503 body, real socket
- **Blocks**: P0, media
- **Method**: Built RequestTimeoutSetup and tested on a real socket (DeadlineOverSocketTests).
- **Result**: See Decision.
- **Decision**: The framework's AddRequestTimeouts only cancels the token, and a handler that ignores it is never answered on time, so the middleware races the handler against the route class's deadline AND cancels RequestAborted for cooperating handlers. Two traps found: (1) leaving the cancelled linked token in RequestAborted makes downstream status handling answer 499, so the client's real token is restored before answering; (2) the ETag middleware buffers the body until the handler returns, so the 503 would wait for the stubborn handler; EtagMiddleware exposes a seal (HttpContext.Items) the deadline calls to send the buffer and complete the response, after which late writes go to Stream.Null.
- **Date**: 2026-12-17

## S7

- **Task**: T128
- **Question**: NetVips: pixel limit, sequential, strip, orient, AVIF encoder, HEIC refused, `thumb ≤ 8 KB`
- **Blocks**: media
- **Method**: Not run. Done when: media suites ported and green.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S8

- **Task**: T055
- **Question**: `TRUST_PROXY` → `ForwardLimit` + known networks behind a real proxy; untrusted-peer behaviour
- **Blocks**: P0
- **Method**: Not run. Done when: client IP correct at 1 and 2 hops; boot log shows effective values.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S9

- **Task**: T065
- **Question**: Routing corpus: case, slash, `HEAD`, 405, `//`, `%2F`, unknown method
- **Blocks**: P0
- **Method**: Built CaseExactRoutes and HeadAsGet; tested in CorsEtagHeadTests.
- **Result**: See Decision.
- **Decision**: ASP.NET routing is case-insensitive and tolerates a trailing slash; after routing, a literal segment that differs by case, or a trailing slash, is a 404. The framework's 405 fallback endpoint is turned into the same 404 (Fastify has none). HEAD is rewritten to GET before routing and restored after; EtagMiddleware (outside) measures the body and drops it, so Content-Length and ETag are the GET's. Accepted difference: a parameter segment keeps its client case; only a segment that is one pure literal is compared.
- **Date**: 2026-12-17

## S10

- **Task**: T058
- **Question**: `ThrowOnBadRequest`, malformed JSON/415/413 mapping; clients' use of `errors[].message`
- **Blocks**: P0
- **Method**: `[run]` `tests/Gwc.Server.Tests/Pipeline/EnvelopeTests.cs` on a real Kestrel socket with test-only endpoints, `RouteHandlerOptions.ThrowOnBadRequest = true` (set in `ErrorsModule`), the environment `Testing`. `[run]` a grep of `client/src` and `expo-client/german-world-club/src` for any read of a problem's `errors[]`.
- **Result**: `[run]` With `ThrowOnBadRequest` a malformed JSON body, a missing body, a wrong content type and an over-limit body each reach `ProblemExceptionHandler` as a `BadHttpRequestException` and leave in the envelope (`application/problem+json`, the request id in the body and on `x-request-id`): malformed and missing body 400 and wrong content type 415 as `conflict` with the standard reason phrase as the title, an over-limit body 413 as `media-too-large`. The 400 body names no internal type or parameter (the framework's own message does, which is why the reason phrase is used and not that message). Three framework behaviours the test run exposed, each now handled and covered: (1) the exception middleware sets 500 before it calls a handler, so the handler sets every status itself; (2) it CLEARS the matched endpoint first, so the route pattern for `server_faults` is read from `IExceptionHandlerFeature.Endpoint`; (3) with the default diagnostics a 400 from a bot would log an error with a stack trace, so `SuppressDiagnosticsCallback` suppresses below 500 and keeps the framework's line for a 5xx, which is the log entry for the fault. `[run]` No client reads `errors[].message`: the matches are the clients' own `copy.errors` i18n tables, and `describeProblem` branches on `type`. The member is therefore not a contract; the .NET server still sends `errors[{path, message}]` on `validation-failed` and `invalid-mobile` as Node does.
- **Decision**: Keep `ThrowOnBadRequest = true` in every environment. The framework's message text is never put in a body.
- **Date**: 2026-12-17

## S11

- **Task**: T095, T153
- **Question**: SMSGlobal signing; Expo HTTP; `FirebaseAdmin` on net10; geocoding; payments
- **Blocks**: push/SMS
- **Method**: Not run. Done when: provider fakes and one staging send each.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S12

- **Task**: T172
- **Question**: OpenAPI build-time generation with gates guarded; security scheme transformer
- **Blocks**: P4
- **Method**: Not run. Done when: CI diff against Node's document.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S13

- **Task**: T111
- **Question**: `libphonenumber-csharp` vs `libphonenumber-js` vectors and metadata versions
- **Blocks**: onboarding
- **Method**: Not run. Done when: zero known differences or an accepted list.
- **Result**: Not run. **Known from the recorded vectors (T016, [run] against `libphonenumber-js` 1.13.16, in `contracts-generated/vectors/mobile.json`)**: the JavaScript library is lenient in ways a port is likely to differ on, and these are inputs of the vectors, so the port's tests will name them. `isValidMobileE164("+4915112345678\n")` is `true` (a trailing newline is ignored), and `isValidMobileE164` with Arabic-Indic digits after the `+` is `true` (non-ASCII digits are normalised). `checkMobile("DE", "\uFF0B971585831595")` (a full-width plus) reads the number as international and flags `corrected: true`. An unknown country code (`XX`) is `invalid`, not an error. Through the real route the registration schema's shape regex runs first and refuses the first two, so they are unreachable over HTTP; the contract function is what the port must match.
- **Decision**: Pending the result.
- **Date**: not run

## S14

- **Task**: T185
- **Question**: SIGTERM drain under supervisor; `stopwaitsecs` vs `ShutdownTimeout`
- **Blocks**: P5
- **Method**: Not run. Done when: in-flight request completes, exit 0.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S15

- **Task**: T073
- **Question**: Load-shedding thresholds from `bench:*` on .NET
- **Blocks**: P0
- **Method**: Built LoadSheddingMiddleware with an IPressureSource seam; tested by inducing pressure.
- **Result**: See Decision.
- **Decision**: Thresholds: working set 1.5 GiB and GC heap 1 GiB as in Node; thread-pool queue length 2000 is a HYPOTHESIS standing in for Node's one-second event-loop delay. It has NOT been measured under bench load: that measurement is still owed before this is trusted.
- **Date**: 2026-12-17

## E1

- **Task**: T102
- **Question**: Fastify's `buildApp()` awaits every plugin before returning, so a hook added afterwards sees no routes. What seam yields `(method, url, config, schema)` for every route, so the route manifest can be generated?
- **Blocks**: the route manifest generator (T103)
- **Method**: Not run. Try `app.routePostures()` plus `app.findRoute({method, url})` after `ready()`; if `findRoute` does not return `config` and `schema`, use an ESM loader (`module.register`) that wraps the default export of `fastify` to add an `onRoute` hook. Run it with `NODE_ENV=test` and a SCRATCH `DATABASE_URL` only. Done when: the working seam is chosen and documented.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

---

## Phase 1 findings (not spikes: things the setup phase ran into)

### Package set and the December advisories

- **Question**: do the pinned packages restore, build with 0 warnings and run a test on `net10.0`?
- **Method [run]**: a throwaway project inside `dotnet-server/` referencing every `PackageVersion` in `Directory.Packages.props` (so it inherited the real props and `global.json`), then `dotnet restore`, `dotnet build -c Release` and one xunit test; deleted afterwards.
- **Result**: the first restore **failed** with `NU1903` (warning as error): `System.Text.Json` 11.0.0 carries two high-severity advisories, GHSA-jhxf-6qff-p2jg and GHSA-mr7c-36pq-2g89 (denial of service, published 2026-12-10 and 2026-12-11; fixed in 10.0.16 and 11.0.1). `dotnet nuget why` showed the chain: `Serilog.AspNetCore` 11.0.1 asks for `Microsoft.Extensions.DependencyModel` 11.0.0, which asks for `System.Text.Json` 11.0.0. `Serilog.AspNetCore` 11.0.1 restored on `net10.0` without NU1202, so nothing but the audit objected.
- **Decision**: `Serilog.AspNetCore` 10.0.0 (the 10.x line, consistent with the rest), plus central transitive pins `System.Text.Json` 10.0.16 and `Microsoft.Extensions.DependencyModel` 10.0.16 so a future transitive bump cannot reintroduce it. With that, restore was clean, `dotnet build -c Release` printed `0 Warning(s)`, and the test passed. `Microsoft.AspNetCore.Mvc.Testing` is pinned to 10.0.16: the 11.x on NuGet is the wrong major for a `net10.0` host.
- **Date**: 2026-12-17

### The runtime on this machine is in the advisories' vulnerable range

- **Method [run]**: `dotnet --list-runtimes`.
- **Result**: `Microsoft.NETCore.App` and `Microsoft.AspNetCore.App` **10.0.11**. Both advisories list 10.0.0 to 10.0.15 as vulnerable and 10.0.16 as fixed, for `Microsoft.NETCore.App.Runtime.*` as well as for the `System.Text.Json` package. The pins above fix the packages; they do not change the shared runtime this machine runs tests on.
- **Decision**: this is a development machine on loopback, so the build proceeds, but the deployed process must not run on an affected runtime. T184 publishes self-contained, which bundles a runtime: it must set `TargetLatestRuntimePatch` (or pin `RuntimeFrameworkVersion` at least 10.0.16) and the publish verification must read the bundled version. Updating the local runtime is the owner's call.
- **Date**: 2026-12-17

### Tool manifest location

`dotnet new tool-manifest` on SDK 10.0.400 wrote `dotnet-tools.json` at the project root, not `.config/dotnet-tools.json`. It was moved to `.config/dotnet-tools.json` (where the plan and quickstart say it is) and `dotnet tool restore` then `dotnet ef --version` (10.0.16) were re-run from there: both work.

### Test-time checks that were run in Phase 1

- Banned symbols: with the analyzer wired through `Directory.Build.props`, `DateTime.UtcNow`, `DateTime.Now`, `DateTimeOffset.UtcNow`, `DateTimeOffset.Now`, `new HttpClient()`, `Task<T>.Result` and `Task.Wait()` each fail the build with RS0030 **[run]**, and the same project builds clean without them.
- Touch boundary: `tools/check-touch-boundary.test.sh` holds 27 cases. Two deliberately broken copies of the script (no scan of untracked files; all of `.specify/` allowed) made 4 and 2 of them fail **[run]**, so the cases can fail.

## Differences found while porting T074/T075 (not spikes)

- `@fastify/etag` is registered with no options, so Node's tag is STRONG (`"<sha1 base64>"`); task T051 says weak. The plugin's source wins; the middleware ports the source.
- `@fastify/cors` sets `Access-Control-Allow-Credentials`, `Access-Control-Expose-Headers` and `Vary: Origin` on every response even without an `Origin`; the framework's CORS does not, so CorsMiddleware is hand-written.
- `@fastify/compress` leaves bodies under 1024 bytes alone; the framework has no threshold, so a small body is compressed here (a recorded difference, no status or payload change).

## S5 – Ed25519 access tokens with NSec (T087)
NSec 26.4.0 imports the existing PKCS#8 / SPKI PEM values unchanged (the base64 body of the PEM is the DER it wants). A token minted by Node's signing path verifies in .NET for all 22 recorded vectors (valid, 29 s past expiry accepted, 31 s refused, `alg` none/HS256/RS256, `typ`, missing `exp`, tampered, truncated, padded, non-canonical base64url, other key, `crit`, oversized, malformed), and a token minted in .NET verifies with `node:crypto` against the same public key. The base64url check re-encodes to compare, so a second spelling of one signature is refused (Node's library accepts it; recorded as a deliberate tightening, not a behaviour a client can rely on). Result: **NSec adopted.**

## S4 – Argon2 library (T088, partial)
Konscious 1.3.1 verifies every hash the `argon2` npm package wrote, including its non-standard `m,p,t` parameter order and the library defaults (m=65536,t=3,p=4), and Node verifies a hash Konscious wrote. It runs a club-parameter hash in a few tens of ms. It cannot hash an empty password (Node can; unreachable by any route, see node-drift-notes). **Owner census of stored hashes is still needed** to confirm no row uses a variant or parallelism outside what was tested; until then Konscious sits behind `IPasswordHasher`.

## S11 (SMS) – SMSGlobal without the SDK (T095)
The npm SDK is axios plus an HMAC header, so the client is a plain `HttpClient` call. The MAC (`ts\nnonce\nMETHOD\npath\nhost\nport\n\n`, HMAC-SHA256, base64) is byte-identical to what a `node:crypto` run of the SDK's own formula produces for the same inputs (test `The_signature_is_what_the_providers_own_SDK_computes`). The provider itself was never contacted: no credentials, and nothing here may text a real number. The wire body (`origin`, `destination` digits, `message`) is asserted against a stub. **Not verified against the live API**: that a request signed this way is accepted; the owner should confirm with one send from a non-production account before cutover.

## Mail (T096)
All 11 recorded cases (every template, both languages, hostile free text, a name with HTML, a count that is not a number, an empty origin) render byte-for-byte what `renderMail` renders, text and HTML (`MailTemplatesTests`), with the footer year pinned in the recording so the golden does not age. The HTML template was converted mechanically from the TypeScript source (not retyped) into a C# raw string. MailKit 5.1.1 builds `alternative(text, related(html, logo))`, where nodemailer builds a different nesting; both display the same, and the inline `cid:` logo and the two machine headers are asserted. **Not verified against a real SMTP server**: nothing here may send mail, so the connection, STARTTLS negotiation and auth are untested; the owner should send one mail from a non-production account before cutover. Outbox behaviour (claim lease, clear variables on delivery, backoff, rollback with the caller's transaction, ON CONFLICT repeat) is tested on the scratch database.

## S13 - mobile number rule (T111)
`libphonenumber-csharp` 9.0.45 against `libphonenumber-js` 1.13.16 (`/mobile` bundle), all 37 `checkMobile` and 22 `isValidMobileE164` recorded vectors. Both libraries agree on the validity and the E.164 form of every number except two inputs, which differ in how a PLUS is read, not in metadata: `"++971585831595"` (JS: one leading plus at most, so invalid; .NET normalises any number of them away and calls it valid) and `"＋971585831595"` with a full-width plus (JS does not read it as international, so the number is tried national and then as a country code typed without a plus: `corrected: true`; .NET reads it as international at once). Both are matched in `MobileNumber.Parse`/`Check` with a comment, not by loosening anything. "Mobile" is `MOBILE` or `FIXED_LINE_OR_MOBILE`. **Not covered by the recorded vectors**: a full-width plus followed by a valid national number, and the other places the two libraries' text normalisation differs (letters, extensions, Arabic-Indic digits); the vector set should be extended from the owner's real sign-up data before cutover, since a number the web form accepts and the server refuses is a sign-up that fails.
