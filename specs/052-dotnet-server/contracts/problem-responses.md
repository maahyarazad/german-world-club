# Contract: problem responses (the closed, typed family)

**Applies to**: every error body `dotnet-server` writes.
**Oracle**: the Node server. File and line numbers below are from `server/src` on 2026-12-17; when this document and Node disagree, Node is right and this document is a bug.
**Code**: `problem-responses.reference.cs` (two files, copied into `Platform/Errors/` by T024). **Catalogue**: the owner-supplied `Problems` class, unchanged (73 entries, equal to `packages/contracts/src/errors.ts`).

## 1. The design in four rules

1. **A body is a `ProblemResponse` or one of its sealed subtypes, and nothing else.** The base carries `type`, `title`, `status`, `detail`, `instance`, `requestId`. A subtype adds typed members. There is no `IDictionary`, no `JsonElement`, no `[JsonExtensionData]`, so a member cannot be undeclared and cannot shadow a standard one. (The earlier open-dictionary design could not even run: see §6.)
2. **A subtype fixes its own catalogue entry** in its base call (`: ProblemResponse(Problems.CityOpenRecords)`), so pairing the wrong problem with the wrong data does not compile. Only `ValidationProblemResponse` serves two entries, through two named factories.
3. **Every subtype is declared in `Platform/Errors/ProblemResponses.cs`, is `sealed`, and is registered in `GwcJsonContext`.** `ProblemResponseCoverageTests` (T023) fails the build otherwise.
4. **`GwcJsonContext` REPLACES the HTTP JSON resolver** (`TypeInfoResolver = GwcJsonContext.Default`). Inserting it into `TypeInfoResolverChain` compiles, runs, and silently serialises an unregistered response type through reflection (§6). Replacement is what makes "not in the context" an error: the Principle VI allow-list.

A problem is always `Problems.<Name>`, never a literal. Node also builds problems that are *not* in the catalogue; those are `Problems.<Name> with { Title = …, Status = … }`, which keeps the catalogue's type URI (§3, group D). `new Problem(` appears only in `Problems.cs` (`NoProblemLiteralsTests`).

## 2. Two body families, one switch

Node answers in two shapes. `ProblemStyle` is how parity stays exact without a flag per quirk.

| | **Envelope** (default) | **Inline** |
|---|---|---|
| Who writes it in Node | `14-error-handler.ts` (every thrown error), its not-found handler, `08-under-pressure.ts` | controllers that build the body by hand: marketplace, messaging, RAG (§4) |
| `Content-Type` | `application/problem+json; charset=utf-8` | `application/json; charset=utf-8` (Fastify's default for an object; verified against a bare Fastify instance, and no app hook rewrites it) |
| `instance` | `request.url.split('?')[0]`, raw and still encoded | `request.url`, **with** the query string |
| `requestId` | present (a ULID, the server's own) | **absent** |
| `detail` | always present: a 5xx is `An internal error occurred.` whatever was passed; a 4xx is the raiser's text, else the type's default, else `title`. `VerbatimDetail` exists for one caller, load shedding | present only if the call site gave one; never masked, never defaulted |
| `Accept: text/html` on a non-`/api` path | the club's HTML error page (`x-robots-tag: noindex, nofollow`), via `IErrorPageWriter` | JSON, always |
| `Retry-After` | `ProblemOptions.RetryAfterSeconds` | same |

Inline exists because parity row 3 requires equal `Content-Type` and the clients already parse these bodies. That 20-odd call sites bypass the envelope is a Node inconsistency, recorded in `node-drift-notes.md` (T193); unifying them is the owner's decision and is a one-line change at the call sites, not a quiet one here.

## 3. Every outcome, and how `dotnet-server` writes it

**A. A catalogue problem with nothing to add** (the large majority): `Problems.<Name>.ToResult(detail)`. Statuses 400, 401, 403, 404, 409, 410, 413, 422, 429 and every other entry of `Problems.All` that has no row below.

**B. Validation.** `ValidationProblemResponse.Failed(errors)` (400 `validation-failed`) and `.InvalidMobile(errors)` (422 `invalid-mobile`, chosen when the failing path is `/mobile`, `14-error-handler.ts:27`). Wire: `errors[{path, message}]` and `detail: "One or more fields are invalid."`. `path` is the JSON pointer without its leading slash (`confirm/fromCityId`), the missing property's name, or `(body)`. `message` wording is a *permitted difference* (`http-parity.md` §2). `invalid-mobile` also arrives **without** `errors`, as a plain A-row, when the SMS provider refuses a number (`integrations/sms.ts:150`, 422 with a safe detail).

**C. A problem that carries data a client acts on** (13 subtypes; extras are the wire members after `type…requestId`):

| Subtype | Catalogue entry | Extra members | Absent / null rule | Node source |
|---|---|---|---|---|
| `ValidationProblemResponse` | `validation-failed`, `invalid-mobile` | `errors[]` | always present | `14-error-handler.ts:86` |
| `CityConfirmationStaleProblem` | `city-confirmation-stale` | `current` (a `MemberCity`) | `current.city`, `.chosenAt`, `.reason` are written as `null` | `cities/application/change-city.ts:50` |
| `CityOpenRecordsProblem` | `city-open-records` | `openRecords[{id,title,category}]` | always present | `change-city.ts:55,84` |
| `CityChangeNotAvailableProblem` | `city-change-not-available` | `nextWindowOn` | always present | `change-city.ts:59,79` |
| `CityRequestDecidedProblem` | `city-request-decided` | `currentStatus` ∈ pending, authorised, declined | always present | `merchant-cities/application/decide.ts:57` |
| `CityAlreadyRequestedProblem` | `city-already-requested` | `currentStatus` | **omitted** when the row changed under the request (`request.ts:192`); present at `request.ts:161` | `request.ts:161,192` |
| `CityHasActiveOffersProblem` | `city-has-active-offers` | `offers[{id,title}]` | always present | `remove.ts:38` |
| `CityNotAssignableProblem` | `city-not-assignable` | `reason` ∈ owner, not-authorised; `cityIds[]` | `cityIds` **omitted** for `owner`, present for `not-authorised` | `assign.ts:78,90` |
| `CityNotAuthorisedProblem` | `city-not-authorised` | `cityIds[]` | always present | `authoring.ts:57` |
| `CityNotAssignedProblem` | `city-not-assigned` | `cityIds[]` | always present | `authoring.ts:64,97` |
| `CityUnknownProblem` | `city-unknown` | `cityIds[]` | **omitted** by the single-city forms (`request.ts:155`, `change-city.ts:44`); present by the several-cities forms (`request.ts:223`, `authoring.ts:45`) | those lines |
| `UnsupportedMediaProblem` | `unsupported-media-type` | `detectedType`, `acceptedTypes[]` | `detectedType` is written as `null`, not omitted | `media/validate.ts:155` |
| `MarketplaceDetailsProblem` | `validation-failed` | `problems[{field,reason}]` (C# name `Fields`) | always present; **Inline style only** | `marketplace/controller.ts:73` |

`cityProblem(...)` with no extras (`not-found`, `validation-failed` for a bad cursor, `city-unchanged`, `offer-city-required`) is an A-row. Every `cityProblem` call site is listed above; the extras are also typed in `packages/contracts/src/cities.ts:147-149,274,279`.

**D. A problem Node builds that is not a catalogue entry** (`with` keeps the catalogue's URI):

| Outcome | C# | Node source |
|---|---|---|
| Ban threshold crossed: 403, title `Temporarily banned` | `(Problems.RateLimited with { Title = "Temporarily banned", Status = 403 }).ToResult(detail, new(RetryAfterSeconds: n))` | `07-rate-limit.ts:103` |
| Card declined: 402, title `Payment declined` | `Problems.Conflict with { Title = "Payment declined", Status = 402 }` | `integrations/payments.ts:36` |
| SMS unavailable: 503, title `Verification unavailable` (its safe detail is **masked** as a 5xx) | `Problems.ServiceUnavailable with { Title = "Verification unavailable" }` | `integrations/sms.ts:160` |
| Any framework 4xx with no entry (malformed JSON, 415, 408, …) | `Problems.Conflict with { Title = <message or "Request error">, Status = <code> }` | `14-error-handler.ts:41` |

**E. Headers that travel with a problem.** `Retry-After: 10` on load shedding (`08-under-pressure.ts:57`, `VerbatimDetail: true`, body detail `The server is briefly overloaded. Please retry shortly.`); `Retry-After: <n>` on the OTP-resend cooldown (`auth/controller.ts:122`, 429 `rate-limited`, detail `Wait <n>s before requesting another code.`); `Retry-After` and `RateLimit-Limit/Remaining/Reset` on a limiter refusal (`07-rate-limit.ts:113-117`, written by the limiter, not by `ProblemResult`). No other error path sets `WWW-Authenticate`, `Location` or a custom header.

**F. The not-found handler** (`14-error-handler.ts:159`): `Problems.NotFound.ToResult("No resource exists at this path.")`, plus the HTML page for a browser.

**G. 5xx.** `internal`, `service-unavailable`, deadline, breaker: detail is always `An internal error occurred.` (except load shedding, above). Only `internal` is also recorded in `server_faults` (T059 → feature 012).

## 4. Inline call sites (hand-built in Node; `ProblemStyle.Inline`)

`modules/marketplace/controller.ts`: 56 (terms not accepted, `validation-failed`), 66 (`quota-exceeded` 422), 73 (`MarketplaceDetailsProblem`), 120, 193, 298, 525 (`validation-failed` with the error's message), 180, 294, 521 (`not-found`, **no `detail`**), 188 (`gone`), 505 (`marketplace-mode-not-allowed`), 530 (`validation-failed`, details joined into `detail`); `marketplace/staff-controller.ts`: 19, 23, 47; `messaging/controller.ts`: 114 (`not-found`, no `detail`, byte-identical for absent and not-yours); `rag/controller.ts`: 28 (`service-unavailable` 503 whose `detail` is shown verbatim, and `instance` with the query).

## 5. What was proven (scratch probe, .NET 10.0.400, real Kestrel on a loopback port)

24 outcomes plus 3 content-negotiation cases, each checked for status, `Content-Type`, `Retry-After` and the exact body:

| Proven | Result |
|---|---|
| Subtype members land in the same JSON object as the standard ones, with no discriminator | yes (derived members first, which is also where Node's spread puts them; key order is not significant) |
| `application/problem+json; charset=utf-8` through `WriteAsJsonAsync` | yes |
| `instance` raw, query dropped (Envelope) / kept (Inline); encoded path stays encoded | yes |
| `requestId` from `IRequestIdFeature`; omitted for Inline | yes |
| `detail`: given, defaulted to the type's own (`validation`), defaulted to `title`, masked on 5xx, verbatim only when asked, absent for Inline without one | yes |
| `with` on a base-typed reference preserves the runtime subtype | yes |
| Enums as kebab strings (`month-used`, `not-authorised`) with `JsonStringEnumConverter<T>` + `JsonStringEnumMemberName`, source-generated | yes |
| `null` written for `MemberCity.city/chosenAt/reason`; omitted for `currentStatus`, `cityIds` when null | yes |
| `Problems.RateLimited with { Title, Status }` (ban), `Problems.Conflict with {…}` (fall-through) | yes |
| HTML error page for `Accept: text/html`; JSON for `/api/*` and for Inline | yes |
| Reflection finds all 13 subtypes sealed and registered; **the same check flags an unregistered one** (counter-assertion) | yes |
| **Resolver replaced**: an unregistered subtype throws `NotSupportedException` | yes |
| **Resolver chained**: the same unregistered subtype is written as `{"x":"x",…}` through reflection | **yes, and that is the defect rule 4 prevents** |

## 6. Why the earlier design was replaced

The first plan (T024) added an open `[JsonExtensionData] IDictionary<string, JsonElement>` as a trailing record constructor parameter. Under source generation that throws `InvalidOperationException: The extension data property … cannot bind with a parameter in the deserialization constructor` the first time the type info is built, and a `{ get; init; }` property fails the same way. An unfiltered extension named `type` also wrote a duplicate `type` key. The typed family removes both problems and makes every outcome visible in one file.

## 7. What this does not guarantee

- The extension set was found by reading Node's raisers (§3, §4), not by a tool. A new raiser added to Node later is caught only if a parity suite exercises it (SC-003 compares the *shape* of every response both servers produce).
- `errors[].message` wording differs from Node's (`http-parity.md` §2, open item S10).
- `Inline` reproduces Node's inconsistency on purpose; see §2.
