# Contract: authentication interoperability

**Purpose**: a credential created by either server is accepted by the other, in both directions. This is what
allows a domain-by-domain cutover and what keeps members signed in. Every value below is read from the Node
code (`[repo]` file in brackets); items not yet reproduced in .NET are marked **TEST**.

## 1. Access token

| Aspect | Value |
|--------|-------|
| Format | JWS compact serialisation, three base64url parts |
| `alg` | `EdDSA` (Ed25519). **Only** this. [`09-jwt.ts`] |
| Claims | exactly `sub` (account id), `sid` (session id), `aud`, `typ = "access"`, `jti` (ULID), `iat`, `exp = iat + 86400` [`tokens.ts`, `ACCESS_TOKEN_TTL_SECONDS`] |
| `aud` values | `member`, `admin` (staff), `merchant`, `partner` |
| Route → expected `aud` | `member→member`, `staff→admin`, `merchant→merchant`, `partner→partner`; `public` routes expect none |
| Clock tolerance | 30 s [`09-jwt.ts` `clockTolerance: 30`] |
| Keys | the existing `JWT_PRIVATE_KEY` (PKCS#8 PEM) and `JWT_PUBLIC_KEY` (SPKI PEM) environment values, shared by both servers |
| Transport | cookie `gwc_at` (browser) **or** `Authorization: Bearer` (app). One verification path |
| Failure mapping | bad `aud` → **403** `insufficient-permission` ("This credential is not valid for this interface."), audited as `permission_denied` with `requiredPermission = "audience:<expected>"`; any other verification failure → `unauthenticated` (status from the problem catalogue) |
| Strictness | a token with any claim outside the list is refused **at mint time** (strict schema); on verify, unknown claims are ignored but `typ`, `alg`, `exp` are mandatory |

**TEST (S5)**: Node-signed → .NET-verified; .NET-signed → Node-verified; both with the shared keys. Negative vectors that
**must** be refused: `alg: none`; `alg: HS256` signed with the public key as secret; `alg: RS256`; `typ` other than `access`;
missing `exp`; expired by more than 30 s (and accepted at 29 s); wrong `aud`; payload altered; signature truncated;
signature of a different key; non-canonical or padded base64url; header with `crit`; oversized token (> 4 KiB).

## 2. Session liveness (per request, after the signature)

1. `denylist:sid:<sid>` exists in Redis → `session-revoked`.
2. `sessions` row for `sid` missing or `revoked_at IS NOT NULL` → `session-revoked`.
3. Then the account gates (`data-model.md` B1): live state is read from the database every request; **nothing** except identity comes from the token.

Revocation writes `revoked_at` **and** the denylist key (`SETEX 86400 '1'`); the key's lifetime equals the access-token lifetime and
is derived from it, never a second constant.

## 3. Refresh token and cookies

| Item | Value |
|------|-------|
| Refresh token | 32 random bytes, base64url on the wire; **SHA-256 of the UTF-8 plaintext** stored (`bytea`); single use; presenting a consumed token revokes the lineage |
| Lifetime | web 30 days, mobile 90 days (`REFRESH_TTL_DAYS`) |
| `gwc_at` | `HttpOnly`, `Secure` in production, `SameSite=Lax`, `Path=/`, `Max-Age=86400` unless the sign-in was non-persistent (then no `Max-Age`) |
| `gwc_rt` | `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/auth/refresh`, `Max-Age=30d` unless non-persistent |
| `gwc_keep` | as `gwc_rt`; value `1` kept, `0` not kept. **A missing `gwc_keep` counts as kept**, or every browser predating it would be signed out |
| `gwc_bid` | browser id, `HttpOnly`, scoped to `/auth`, long-lived; only its SHA-256 is stored |
| `gwc_csrf` | CSRF secret cookie (§5) |
| Clearing | `gwc_at` at `/`; `gwc_rt` and `gwc_keep` at `/auth/refresh` |
| Renewal | the client's single refresh on `unauthenticated` (feature 029). The refresh cookie's path must **not** be widened to let a hook renew a session |

## 4. Passwords and one-time codes

| Item | Value |
|------|-------|
| Password hash | Argon2id PHC string, `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>` for new hashes; **verify with the parameters stored in the string**; non-`$argon2` ⇒ `RESET_REQUIRED` |
| Unknown account | verify against a dummy hash so timing does not reveal existence |
| Concurrency | at most `MAX_CONCURRENT_HASHES` verifications at once (default 4, the size of libuv's pool that implicitly limits Node) |
| OTP digest | `SHA-256("<challengeId>:<code>")`, compared in constant time [`otp.ts`] |
| OTP rules | 4 digits (6 for `password_reset`, from `digitsForPurpose`), 5 attempts, 5 minutes, bound to `device_id` (`'web'` for browsers), purpose-checked: an endpoint redeems only its own purposes |
| Reset challenge visibility | invisible (answered `invalid`, not counted, not consumed) to every endpoint that does not redeem resets; `/code/confirm` answers every failure with one `401 invalid-otp` |

**TEST (S4)**: Node-hashed fixtures (non-ASCII password; library-default parameters; `19456/2/1`) verify in .NET; a .NET hash verifies in
Node; a challenge issued by Node is redeemed by .NET and the reverse; a wrong code increments attempts identically.

## 5. CSRF (double submit)

Cookie-borne **unsafe** requests (`POST`, `PUT`, `PATCH`, `DELETE`) that carry `gwc_at` or `gwc_rt` and **no** `Authorization: Bearer`
must present `x-csrf-token`, checked **before** authentication [`csrf-on-request.ts`]. `GET /auth/csrf` is public, mints the secret
cookie and returns `{ csrfToken }`. Failure → `csrf-token-invalid` (a type clients already recover from by re-fetching).

**TEST (S5b)**: read `@fastify/csrf-protection` and the `csrf` package it uses; record `(secret, token)` vectors; the .NET
implementation must generate tokens Node accepts and accept tokens Node generated. If not reproducible: accepted fallback in
`research.md` D26.

## 6. What a client must never see change

`unauthenticated` vs `insufficient-permission` vs `session-revoked` vs `csrf-token-invalid` vs `account-locked|inactive|membership-ended`
vs `approval-pending|application-denied|profile-incomplete|profiling-incomplete|city-required`: each keeps its type, status and
the English `detail` used today. Clients branch on `type`.
