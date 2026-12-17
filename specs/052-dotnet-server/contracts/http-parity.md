# Contract: HTTP parity

**Applies to**: every response `dotnet-server` produces for a route in the route manifest.
**Oracle**: the Node server (`server/`); once it is retired, `contracts-generated/shapes.node.json` and the recorded golden headers. When this document and the Node server disagree, the Node server is right and this document is a bug.

## 1. What "identical" means

A request is **identical in outcome** when all of these hold:

| # | Element | Rule |
|---|---------|------|
| 1 | Status code | equal |
| 2 | Body | for `application/json` and `application/problem+json`: the **shape** equals Node's for the same `(method, route, status)`: same key set, same JSON type for every value, `null` distinct from an absent key, same merged shape for array elements; object key order ignored; values are compared wherever a suite asserts them; a key Node does not write is a failure (see below) |
| 3 | `Content-Type` | equal including `charset=utf-8` |
| 4 | Headers a client or crawler reads | `Cache-Control`, `Vary`, `ETag`/`Last-Modified` presence, `Content-Range`, `Accept-Ranges`, `Retry-After`, `RateLimit-Limit/Remaining/Reset`, `X-Robots-Tag`, `Location`, `Link`, `x-request-id`, `x-client-request-id`, `Content-Disposition`; equal in presence and value (values that are time- or random-derived are compared by shape) |
| 5 | Security headers | the full set recorded from Node per route class (see §3), equal |
| 6 | Cookies | name, `Path`, `HttpOnly`, `Secure`, `SameSite`, presence/absence of `Max-Age` equal; values opaque |
| 7 | Problem body | `type` equal; `status` equal; `requestId` present and a ULID; `detail` equal for client errors and `An internal error occurred.` for 5xx; `errors[].path` equal; every outcome and its writer: `problem-responses.md` |
| 8 | Redirects | status (301 vs 308) and `Location` equal |

**How row 2 is checked, and where it stops.** Every suite run records the shape of each response under `METHOD route-pattern status` in `parity/.shapes/<PARITY_LABEL>.json` (label `node` or `dotnet`); `npm run shapes` fails when a key present in both files has a different shape. It covers only what the suites exercise, and an empty array or a `null` in a fixture hides what would be inside it, so a suite that checks a list route seeds a non-empty list. After Node is retired the committed `shapes.node.json` is the baseline, and regenerating it is a human decision. No Zod and no generated JSON Schema is involved: the C# DTOs are the contract.

## 2. Allowed differences (closed list)

Anything not listed here is a defect.

| Difference | Why it is allowed |
|-----------|-------------------|
| `Server`, `X-Powered-By`, `Date`, header **order** and **casing** | transport detail; neither server's value is a contract |
| JSON whitespace and key order | not significant |
| `errors[].message` wording on validation failures | Zod/Ajv text vs FluentValidation text. **Open (S10):** audit the clients for any use of `message`; if one exists the text becomes a contract |
| Derivative image **bytes** and exact encoded sizes | different libvips build; the contract is format, dimensions, metadata stripped, size budgets (`thumb ≤ 8 KB` from a 2 MB source) |
| Rate-limit counters across servers during overlap | separate stores (`data-model.md` A3) |
| Log format | structured JSON on both; field names differ |
| CSRF token **value** | opaque; construction is meant to be identical (`auth-interop.md` §5) but a client never inspects it |
| The `request-id` ULID value | server-minted on both |

## 3. Headers recorded, not remembered

The security-header set (CSP, HSTS, `Referrer-Policy`, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`,
`Cross-Origin-*`, `Origin-Agent-Cluster`, `X-DNS-Prefetch-Control`, `X-Download-Options`,
`X-Permitted-Cross-Domain-Policies`, `X-XSS-Protection`) is whatever `@fastify/helmet` actually emits with the
options in `02-security-headers.ts`. The parity harness records the **complete** header map of one response per
route class from a running Node server into `parity/golden/headers/<route-class>.json` and compares the .NET
response to it. Nobody types the list from memory.

Per-route rules layered on top by `postureFor` (`seo/surfaces.ts`):
`X-Robots-Tag: noindex, nofollow` when the surface is not indexed; `Cache-Control: private, no-store` when it is not public; `/auth/*` always `private, no-store`.

## 4. Type-fidelity rules (where ports silently drift)

| Rule | Node behaviour | .NET requirement |
|------|----------------|------------------|
| Timestamps | `timestamptz` → JS `Date` → ISO-8601 with **3** fractional digits and `Z` | `GwcDateTimeConverter` writes `yyyy-MM-dd'T'HH:mm:ss.fff'Z'`; never 7 digits, never an offset |
| Microsecond `version` strings | formatted **by PostgreSQL** (`to_char`) | keep the SQL; return the string untouched |
| `bigint` / `numeric` | `pg` returns **strings** | per DTO, copy what Node writes: a string column stays a string; a count cast `::int` stays a number. The shape comparison is the arbiter |
| `uuid` | lower-case | lower-case |
| Absent vs `null` | Zod `.optional()` omits, `.nullable()` writes `null` | the DTO's `JsonIgnoreCondition` is chosen per property from what Node writes; the shape comparison tells `null` from an absent key |
| Empty collections | `[]`, not omitted | `[]` |
| Text encoding | UTF-8, no BOM | UTF-8, no BOM |
| Case folding | `toLowerCase()` (locale-insensitive) | `ToLowerInvariant()`; `InvariantGlobalization=true` |
| Numbers | JS numbers; integers within ±2⁵³ | `long` is written as a JSON number only where Node writes a number and the value is within ±2⁵³ |

## 5. Routing parity (constitutional gate class: not-found correctness)

| Request | Required answer (the Node server's) |
|---------|--------------------------------------|
| `GET /Health/Live`, `/AUTH/sign-in` (wrong case) | 404 problem `not-found` (routing is case-exact) |
| `GET /health/live/` (trailing slash) | 404, except public paths that `CanonicalOrigin` redirects 301 |
| `HEAD` on a route registered for `GET` | same headers as `GET`, no body |
| `OPTIONS` | CORS preflight answer for allow-listed origins |
| A method the route does not register | the status and `Allow` header Node gives (recorded, not assumed) |
| Unknown path, `Accept: text/html`, not under `/api` | 404 HTML error page with `X-Robots-Tag: noindex, nofollow`; otherwise problem+json |
| `//`, `%2F`, `%00`, over-long path, bad UTF-8 | same status class as Node (corpus in `parity/corpus/bad-paths.txt`) |
| An SPA shell at an undeclared path | **never**: no fallback route (Principle III) |

## 6. Error classes the envelope must cover

Validation (400/422, `validation-failed`, `invalid-mobile`), malformed JSON, unsupported content type (415), body too
large (413 → `media-too-large`), unauthenticated (401), wrong audience (403 `insufficient-permission`), revoked
session, account state refusals, `csrf-token-invalid`, not found, conflict (409, including stale `version`),
rate limited (429, and 403 when a ban threshold applies), request deadline exceeded (503), dependency
unavailable (503), load shedding (503 + `Retry-After: 10`), and the generic `INTERNAL`. The test enumerates every
entry of `contracts-generated/problems.json` (exported from `PROBLEMS`) and asserts at least one route produces it, or marks the entry "not reachable over HTTP" with a reason.

## 7. Machine-checked by

`parity/tests/envelope.test.ts`, `authz/*.test.ts` (the ported matrix), `ratelimit-headers.needs-auth.test.ts`,
`shape-selfcheck.test.ts` and `shapes-match.test.ts` plus the recording client (`lib/client.ts`, which records the shape of every response of every suite; T105),
`routing-corpus.test.ts`, `headers-golden.test.ts`, `redaction.needs-auth.test.ts`, and the SEO crawl (`npm run crawl`), run with
`BASE_URL` pointing at each server. Files named `*.needs-auth.test.ts` need the sign-in routes of User Story 2 and run only with
`PARITY_STAGE=auth`; the default stage covers `/health/*`, `/auth/csrf` and unknown paths. Both must pass; a difference is either fixed or added to §2 with a reason in the same change.
