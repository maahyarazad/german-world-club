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
- **Method**: Not run. Done when: a bucket test matrix passes; Redis killed mid-test honours fail-open and fail-closed.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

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
- **Method**: Not run. Read `@fastify/csrf-protection` and the `csrf` package it uses, record `(secret, token)` vectors in `contracts-generated/vectors/csrf.json`, and check them in both directions. Done when: the vectors verify both ways, or the fallback of research D26 is applied and recorded.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

## S6

- **Task**: T071
- **Question**: Request timeouts: non-cooperating handler, upload-body coverage, 503 body, real socket
- **Blocks**: P0, media
- **Method**: Not run. Done when: 25 MB throttled upload behaves as SC-007.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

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
- **Method**: Not run. Done when: every difference accepted or fixed.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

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
- **Method**: Not run. Done when: recorded numbers.
- **Result**: Not run.
- **Decision**: Pending the result.
- **Date**: not run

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
