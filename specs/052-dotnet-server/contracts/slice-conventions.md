# Contract: slice conventions

The internal interface every slice follows. Snippets show the **shape**, not the implementation; they are
illustrative and will be compiled in the first slice (spikes S1 and S2 may change a signature, not a rule).

## 1. Layout

```text
dotnet-server/
├── global.json                       # pins the 10.0.x SDK
├── Directory.Build.props             # net10.0, Nullable, ImplicitUsings, TreatWarningsAsErrors, RDG on
├── Directory.Packages.props          # central package versions (one place to pin DispatchR.Mediator)
├── Gwc.slnx
├── src/Gwc.Server/
│   ├── Program.cs                    # builder, DI, Pipeline.Build(app), PostureGate/BudgetGate, app.Run()
│   ├── ServerHost.cs                 # the composition root Program and the test fixtures share; outside Platform because it must know the features
│   ├── Platform/                     # what plugins/, decorators/, hooks/ were
│   │   ├── Pipeline.cs               # the ordered app.Use… list (research D6)
│   │   ├── Config/  Auth/  Authz/  Cqrs/  Errors/  Http/  Logging/  Persistence/  RateLimiting/
│   │   ├── Resilience/  Budgets/  Health/  Jobs/  Observability/
│   │   └── Gates/                    # PostureGate, BudgetGate, DependencyGate, PipelineOrder
│   ├── Integrations/                 # Sms, Mail, Push, Geocoding, Payments, Rag (adapters behind interfaces)
│   ├── Features/
│   │   └── <Domain>/                 # = server/src/modules/<domain>
│   │       ├── <Domain>Endpoints.cs  # MapGroup + the Map<UseCase>() calls, nothing else
│   │       ├── _Shared/              # rules used by two or more slices of this domain
│   │       └── <UseCase>/
│   │           ├── <UseCase>.Endpoint.cs
│   │           ├── <UseCase>.Command.cs | .Query.cs
│   │           ├── <UseCase>.Handler.cs
│   │           ├── <UseCase>.Validator.cs     (optional)
│   │           └── <UseCase>.Response.cs      (wire DTOs)
│   └── Generated/                    # Permissions.g.cs, Constants.g.cs (committed, freshness-checked)
├── tests/Gwc.Server.Tests/           # unit, handler (scratch DB), in-memory pipeline, Kestrel fixture
├── tests/Gwc.Architecture.Tests/
├── parity/                           # TypeScript harness + exporters. NOT an npm workspace (research D28)
├── contracts-generated/              # route-manifest.json, vectors/, shapes.node.json (committed, CI-checked)
├── cutover/route-ownership.json      # node|dotnet per route (managed by us; feeds the manifest `owner`)
└── deploy/                           # reserved, empty: the owner will supply the recipe
```

Mapping from the Node tree: `modules/<d>/routes.ts` + `controller.ts` → `<UseCase>.Endpoint.cs`; `modules/<d>/application/<x>.ts` →
`<X>/<X>.Handler.cs`; `modules/<d>/staff-routes.ts` → the same domain, endpoints declaring a staff posture; `plugins/NN-*` → `Platform/*` +
`Pipeline.cs`; `decorators/*` → DI services in `Platform/` or `Integrations/`; `hooks/*` → `Platform/Gates` and lifetime events;
`authz/*` → `Platform/Authz`; `db/*` → `Platform/Persistence`.

## 2. Dependency rules (an architecture test enforces each)

1. A slice may reference `Platform`, `Integrations` **interfaces**, `Generated`, its own folder and its domain's `_Shared`, and the problem catalogue and typed responses (`GermanWorldClub.Shared.Contracts`: `Problems` and the `ProblemResponse` family; `GermanWorldClub.Api.Http`: `ProblemResults`; all kept in `Platform/Errors/`).
2. A slice may reference **another domain's `_Shared`** only through a type in that domain's `Contracts` namespace (for example `Cities.ViewerScope`); never another slice's handler, request or response.
3. `Platform` never references `Features` (nor do `Integrations` or `Generated`). The one place that knows both is the composition root, `ServerHost`, which sits beside `Program` and not under `Platform/`.
4. `Endpoint` classes are the only code that sees `HttpContext`/`HttpRequest`/`HttpResponse`. Handlers take a request record, the `GwcDbContext` and services, and return `ValueTask<T>`.
5. Data access is EF Core (`data-access.md`): handlers, `_Shared` and `Platform/Persistence` use `GwcDbContext`; a query that reaches a response ends in a projection into its own record, never an entity; raw SQL is an interpolated `SqlQuery` or `ExecuteSql` for what EF cannot say; no `SELECT *`.
6. No `new HttpClient`, no `DateTime.UtcNow` (inject `TimeProvider`), no `Task.Result`/`.Wait()`, no static service access.

### 2a. The cross-domain reuse Node already does

Read from the `../../<module>/` imports in `server/src/modules/*/application`, `routes.ts` and `staff-routes.ts`. Each row is a `Contracts` type the **producing** task creates and the **consuming** task lists in its After clause; nothing else may cross a domain.

| Producer (`Features/<Domain>/Contracts`) | Node source | Consumers |
|---|---|---|
| `Cities.Contracts` (`ViewerCity`, `InViewerCity`, `LockMemberCity`) | `cities/application/scope.ts` | Threads, Marketplace, Offers, MerchantCities, Profile and others |
| `Media.Contracts` (`MediaItems`, `OwnedAssets`) | `media/application/media-items.ts`, `owned-assets.ts` | Offers, Profile, Public, Redemptions, Stores, Threads, Marketplace |
| `Profile.Contracts` (`VisibleMemberAs`, `NotBlockedBetween`) | `profile/application/profile.ts` | Threads |
| `Referrals.Contracts` (`ResolveActiveLink`, `RecordReferralAtVerification`, `ReferralOwnerName`, `ReferralReadModel`) | `referrals/application/{codes,attribution,owner-name,read-model}.ts` | Onboarding, Public, Redemptions |
| `MerchantCities.Contracts` (`CheckOfferCities`, `AssertMayChange`) | `merchant-cities/application/authoring.ts` | Offers |
| `Stores.Contracts` (`StoreLookup`) | `stores/application/store.ts` | Offers |
| `Offers.Contracts` (`VisibleOffer`, `OfferJoins`, `LeadOfferAsset`) | `offers/application/offer.ts` | Redemptions, Push |
| `Messaging.Contracts` (`Inquire` and its errors) | `messaging/application/inquire.ts` | Marketplace |
| `Marketplace.Contracts` (`MarketplaceSummary`) | `marketplace/application/summary.ts` | Public |
| `Seo.Contracts` (`StructuredData`, `BuildPageMeta`) | `seo/structured-data.ts`, `build-page-meta.ts` | Public |

The crawl table itself (`seo/surfaces.ts`) is not a domain contract: it is `Platform/Http/SurfacePosture.cs`, generated.

## 3. An endpoint declares everything or does not boot

```csharp
// Features/Auth/SignIn/SignIn.Endpoint.cs  (shape)
public static class SignInEndpoint
{
    public static RouteHandlerBuilder MapSignIn(this RouteGroupBuilder g) =>
        g.MapPost("/sign-in", Handle)                                   // literal Map*, method group: RDG sees it
         .Declare(Posture.Public(),                                      // exactly one posture
                  RouteClass.OtpSend,                                    // the deadline + allowed outbound calls
                  Buckets.SignInIp, Buckets.SignInAccount)               // 0..n named buckets
         .Produces<SignInResponse>(StatusCodes.Status200OK);

    private static async ValueTask<IResult> Handle(
        SignInRequest body, IMediator mediator, CancellationToken ct)
        => (await mediator.Send(new SignInCommand(body.Email, body.Password, /* … */), ct)).ToResult();
}
```

- `Declare` is the **only** way to attach posture, route class and buckets; it adds `PostureMetadata`, `RouteClassMetadata`, `BucketsMetadata` (and `ContentTypeMetadata` through `.DeclaresContentType`, only where the Node route sets `config.produces`; crawl posture is derived by `SurfacePosture`, never declared per endpoint). There is no overload without a posture.
- `PostureGate.Verify(app)` runs before `app.Run()`: it enumerates `EndpointDataSource`, and for every endpoint **without** `PostureMetadata` (except an explicit framework allow-list: the CORS preflight, `MapOpenApi`'s own routes which are declared separately) it throws naming `METHOD /pattern`. This is the Principle II gate. It also applies `validateAuthConfig`'s rules (`data-model.md` B1) and checks `Staff` endpoints name a known module and flag from `Generated/Permissions.g.cs`.
- A third-party or framework `Map*` (OpenAPI document, static assets, health) is registered **inside a group that declares its posture once**, as the Node server does with a scope-level `onRoute` hook, and enforced with a group-level filter rather than the plugin's own hook option.
- **HTTP verbs**: only `MapGet`, `MapPost`, `MapPut`, `MapPatch`, `MapDelete`. `HEAD` is produced once, by `HeadAsGet` (research D12): a `MapGet` answers 405 to `HEAD` where Fastify answers it, so the middleware is needed. `MapMethods` and `Map` are compiled by RDG (spike S1) but are not used, because the verb set is derived centrally. A handler is a method group or a lambda; **never a value typed `RequestDelegate`**, which RDG silently does not compile (`RdgCoverageTests` fails the build for any `Map*` call without an interception, naming `file:line`).
- Extension methods that wrap a `Map*` call are allowed (as above) **only after spike S1 confirms RDG still generates through them**. If S1 says no, `Map<UseCase>()` becomes a plain static method that is called from `<Domain>Endpoints.cs` with the `Map*` call written there.

## 4. Commands and queries

```csharp
// Platform/Cqrs  (shape)
public interface ICommandMarker { }                                   // non-generic, so a behaviour can ask `request is ICommandMarker` (spike S2)
public interface ICommand<TSelf, TResult> : IRequest<TSelf, ValueTask<Result<TResult>>>, ICommandMarker where TSelf : class, ICommand<TSelf, TResult> { }
public interface IQuery<TSelf, TResult>   : IRequest<TSelf, ValueTask<Result<TResult>>> where TSelf : class, IQuery<TSelf, TResult> { }

public sealed record SignInCommand(string Email, string Password, /* … */) : ICommand<SignInCommand, SignInResult>;

public sealed class SignInHandler(GwcDbContext db, IPasswordHasher hasher, /* … */)
    : IRequestHandler<SignInCommand, ValueTask<Result<SignInResult>>>
{
    public async ValueTask<Result<SignInResult>> Handle(SignInCommand request, CancellationToken ct) { /* LINQ and ExecuteUpdate here */ }
}
```

- **One request type per endpoint, one handler per request type.**
- All handlers return `ValueTask<Result<T>>`. `Result<T>` carries either a value or a **failure**: a `ProblemResponse` (`Result<T>.Fail(Problems.NotFound, detail)` for a plain problem, `Result<T>.Fail(new CityOpenRecordsProblem(list), detail)` for one that carries data; a problem is always `Problems.<Name>`, never a literal), a safe `detail` and an optional `ProblemOptions`; the endpoint returns it with `ToResult()`. A new data-carrying problem is a new sealed subtype in `ProblemResponses.cs`, never an open dictionary (`contracts/problem-responses.md`). Endpoints are Minimal APIs only: no controllers, no `IActionResult`. Exceptions are for faults, not for business refusals; a business refusal never trips a breaker.
- Pipeline order (set in `AddDispatchR(options => options.PipelineOrder = …)`): `LoggingBehavior` → `ValidationBehavior` → `TransactionBehavior` (commands only, decided at run time: an open-generic behaviour constrained to `ICommand<,>` cannot be registered, DispatchR builds every behaviour over every request type and `MakeGenericType` throws at boot; spike S2, and no behaviour may carry a constraint beyond `IRequest<,>`). **No authorization behaviour**: posture is endpoint metadata and object rules are in the handler, inside the transaction, against the loaded target (404 for ownership refusals, never 403).
- **Commands** run in one transaction opened by `TransactionBehavior` (`GwcDbContext`, tracking on, `AutoSavepointsEnabled = false`: `data-access.md` §6), and may take row locks in the same order Node does. **Queries** open no transaction unless the Node code did (`REPEATABLE READ` reads are listed per slice).
- **A refusal rolls the command back**, like Node's `throw problem`. A handler that must write something down and still refuse (counting a wrong code) returns `Result<T>.Fail(...).KeepingChanges()`, which commits and answers the same refusal; that call is the one place a diff shows "this refusal persists". A fault (an exception) rolls back by disposal. A command sent from inside a handler **joins** the outer transaction instead of opening a second, so an outer refusal undoes it. `Result<Unit>` is a command with nothing to return; `ToResult()` answers it 204, and `ToResult(v => Results.Created(...))` answers any other success. A `default` `Result<T>` is an error, not a quiet success.
- **After-commit effects** (notify, mail scheduling, sitemap invalidation) are `INotification`s a handler adds to the scoped `PendingNotifications` and `TransactionBehavior` publishes **after** commit (a refusal or a fault publishes none; a notification that throws is logged as `CQRS_NOTIFICATION_FAILED` and changes nothing for the caller). A message is persisted before anyone is told; a failed notification cannot roll it back. Test pattern: `persist-before-notify.test.ts`.
- Every handler passes `ct` to every EF call (`ToListAsync(ct)`, `SaveChangesAsync(ct)`, `ExecuteUpdateAsync`), `HttpClient`, Redis and file call.
- A handler never reads the token. It receives the `Principal` rebuilt for this request (`ICurrentPrincipal`).

## 5. Wire DTOs

- `sealed record`, one file per use case, listed in `GwcJsonContext` with `[JsonSerializable]`. **A request body type is a wire DTO too**: the resolver is replaced, so a `[FromBody]` type that is not listed answers 500 at its first request (spike S1), and `PostureGate` (T076) refuses to boot while any endpoint's body or `Produces<T>` type is unregistered. A DTO not in the context fails the first test that serialises it.
- Property names are camelCase by policy; a different wire name is an explicit `[JsonPropertyName]` that the shape comparison (SC-003) justifies.
- Optional (omit when null) and nullable (write `null`) are chosen per property **from what Node writes** (the shape comparison is the arbiter), never by habit.
- A response DTO is the allow-list: a column added to a table cannot reach a client unless a DTO and a query name it.

## 6. Naming and size

- `Gwc.Server.Features.<Domain>.<UseCase>`; `<UseCase>` is a verb phrase (`SignIn`, `ListThreads`, `HideListing`).
- A handler over ~250 lines, or one that needs a collaborator from another slice, is split: shared rule → `_Shared`; cross-domain rule → the other domain's `Contracts`.
- Comments explain **why**, especially where the obvious implementation is wrong (repository convention). A line that looks odd and has no reason beside it gets one.
