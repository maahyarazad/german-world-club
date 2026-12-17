# Contract: configuration

**Source of truth**: `server/src/config/env.ts` (read in full 2026-12-16). The .NET server reads the **same variable names** so the host's
`.env` keeps working. A `.env` in the content root is loaded if present (development convenience and host continuity); real environment
variables win over it.

`NODE_ENV` is honoured as a fallback when `ASPNETCORE_ENVIRONMENT` is unset (`production→Production`, `development→Development`,
`test→Testing`). With neither set the environment is Production, ASP.NET's own default.

## 1. Variables

| Variable | Type / default | Required in production? | .NET use |
|----------|----------------|-------------------------|----------|
| `PORT` | int, 3000 | no | bind `http://127.0.0.1:{PORT}` unless `ASPNETCORE_URLS`/`Kestrel:Endpoints` is set |
| `LOG_LEVEL` | `silent\|fatal\|error\|warn\|info\|debug\|trace`, `info` | no | Serilog minimum level (`fatal→Fatal`, `warn→Warning`, `trace→Verbose`, `silent`→ no sink) |
| `DATABASE_URL` | string (URI) | **yes** (always) | converted to an `NpgsqlConnectionStringBuilder`; `statement_timeout`, `application_name=gwc-dotnet`, pool max 10 |
| `REDIS_ENABLED` | `true\|false`, **false** | **must be `true`** | gates the Redis client; off = in-memory limiter and denylist (dev/test only) |
| `REDIS_URL` | string | **yes**; also required whenever `REDIS_ENABLED=true` | `StackExchange.Redis` |
| `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` | PEM strings | **yes** | NSec Ed25519 (`auth-interop.md` §1). Unset in development = a loud warning and authenticated routes cannot issue or verify |
| `CANONICAL_ORIGIN` | URL | **yes** | `CanonicalOrigin` middleware, canonical link tags, `AllowedHosts`, `MAIL` link rule. Development default `http://localhost:{PORT}` |
| `TRUST_PROXY` | `false` or a hop **count**; the literal `true` is refused | **yes** | `ForwardedHeadersOptions.ForwardLimit` and peer trust (§3) |
| `CORS_ORIGINS` | comma list | no | `AddCors` allow-list (no wildcard: routes carry credentials) |
| `KEEP_ALIVE_TIMEOUT_MS` | int; Node's code defaults it to 72000, **`dotnet-server` has no production default** | **yes** (stricter than Node; spec Q4, constitution Baseline). Development default 72000 | `Kestrel.Limits.KeepAliveTimeout`; must exceed the proxy's idle timeout |
| `REQUEST_TIMEOUT_MS` | int, 30000 | no | the ceiling each route class's deadline must stay under; `RequestHeadersTimeout` + `MinRequestBodyDataRate` |
| `CONNECTION_TIMEOUT_MS` | int, 35000 | no | must exceed `REQUEST_TIMEOUT_MS` (refused otherwise) |
| `SERVER_FAULTS_PER_MINUTE` | int, 60 | no | per-instance cap before counting instead of storing |
| `MEDIA_STORAGE_DRIVER` | `local\|s3`, `local` | no | local first; S3 is a later slice |
| `MEDIA_LOCAL_PATH` | string, `./var/media` | no | storage root |
| `FILE_STORAGE_PATH` | string, `./file_storage` | no | uploaded media on disk (host-owned, never deleted by a deploy) |
| `MEDIA_MAX_BYTES` | int, 26 214 400 | no | upload size ceiling (25 MiB) |
| `MEDIA_MAX_PIXELS` | int, 50 000 000 | no | decompression-bomb guard |
| `MEDIA_ACCOUNT_QUOTA_BYTES` | int, 1 073 741 824 | no | per-account stored-bytes quota via the counter primitive, not the limiter |
| `MEDIA_S3_*` (`BUCKET`, `ENDPOINT`, `REGION` default `us-east-1`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`) | optional | no | later slice |
| `SMSGLOBAL_API_KEY`, `SMSGLOBAL_API_SECRET` | optional | no (absent ⇒ sends refused and logged) | SMS client |
| `SMSGLOBAL_ORIGIN` | string, `B P` | no | sender id |
| `SMS_DEV_LOG` | bool; resolves to **true** only when development and unset | **must be unset/false** | prints codes to the console in development only |
| `SMS_BLOCKED_COUNTRIES`, `SMS_ALLOWED_COUNTRIES` | optional lists | no | country policy; invalid entries logged and skipped, never fatal |
| `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (defaults to `SMTP_USER`) | optional | no | MailKit; port 465 = TLS from the first byte, else STARTTLS. Without `SMTP_HOST` queued mail waits and the onboarding email code answers 503 |
| `EXPO_ACCESS_TOKEN` | optional | **yes** | Expo push |
| `FCM_SERVICE_ACCOUNT_FILE` **or** `FCM_PROJECT_ID`+`FCM_CLIENT_EMAIL`+`FCM_PRIVATE_KEY` | optional | all-or-nothing in every environment; the file wins | `FirebaseAdmin`; **no default path** |
| `APPLE_APP_ID` | regex-checked, shipped default | no | `/.well-known/apple-app-site-association` |
| `ANDROID_APP_PACKAGE` | string, shipped default | no | `/.well-known/assetlinks.json` |
| `ANDROID_APP_CERT_SHA256` | comma list of colon-separated SHA-256 | no (unset ⇒ 404) | same |
| `RAG_DATABASE_URL` | optional, falls back to `DATABASE_URL` | no | pgai database |
| `ANTHROPIC_API_KEY` | optional | no (unset ⇒ route 503 and a log line naming the gap) | passed to PostgreSQL as `ai.anthropic_api_key` |
| `OLLAMA_HOST` | URL, `http://host.docker.internal:11434` | no | passed as `ai.ollama_host` |
| `RAG_MODEL` | string, `claude-sonnet-4-5` | no | **not changed by the port**; a newer model id may be wanted, the owner's call |
| `RAG_EMBED_MODEL` | string, `nomic-embed-text` | no | |

### New in `dotnet-server` (do not exist in Node)

| Variable | Default | Purpose |
|----------|---------|---------|
| `JOBS_ENABLED` | **unset = do not schedule** | single-owner switch (`jobs.md` §4). No default on purpose |
| `FFMPEG_PATH` | unset | `ffmpeg` binary; unset ⇒ video upload answers 503 rather than failing a job later |
| `CLIENT_DIST_PATH` | unset | folder with the built client shells (`index.html`, `en.html`) and assets; unset ⇒ shells not served |
| `TRUSTED_PROXY_CIDRS` | loopback only | extra networks whose `X-Forwarded-*` headers are trusted (§3) |
| `MAX_CONCURRENT_HASHES` | 4 | cap on simultaneous Argon2 verifications |
| `SHUTDOWN_TIMEOUT_SECONDS` | 25 | drain window; set `stopwaitsecs` in supervisor larger (S14) |
| `GWC_OPENAPI_BUILD` | unset | set by the build-time OpenAPI generation so boot gates do not throw while the document is generated |

## 2. Boot refusals (ported rule for rule from `env.ts`)

In production the process exits non-zero, naming the variable and never printing a value, when:

1. `CANONICAL_ORIGIN`, `TRUST_PROXY`, `KEEP_ALIVE_TIMEOUT_MS`, `REDIS_URL`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` or `EXPO_ACCESS_TOKEN` is unset (`KEEP_ALIVE_TIMEOUT_MS` is the one the Node code does not require; spec Q4);
2. `REDIS_ENABLED` is not `true` (per-instance limits and an in-memory denylist grant N× every limit and let a revoked session live out its token);
3. `SMS_DEV_LOG` is on;
4. FCM is partly configured (any environment), or `FCM_SERVICE_ACCOUNT_FILE` cannot be read (the message names the path, not the contents).

In every environment: `TRUST_PROXY=true` is refused; `REDIS_ENABLED=true` without `REDIS_URL` is refused; `CONNECTION_TIMEOUT_MS ≤ REQUEST_TIMEOUT_MS` is refused; and the budget gate (`Σ outbound < deadline < REQUEST_TIMEOUT_MS`) runs.
A malformed value of any other variable is a boot refusal too (typed options with `ValidateOnStart`): the one thing the Node server does *not*
do after constitution 2.0.0 is validate every value's type, and the port can restore it for free. **Decision for the owner**: restoring it
means a `.env` that boots Node today by luck (for example `PORT=abc` coerced) could refuse to boot .NET. Default: refuse, because "an invalid value MUST prevent boot" is the baseline's own sentence.

## 3. Proxy trust (the setting that fails silently)

Node: `TRUST_PROXY=N` means "trust N hops". ASP.NET Core has no hop count **[doc]**; it has:

| Option | Default **[doc]** |
|--------|---------|
| `ForwardedHeaders` | `None` (nothing processed) |
| `ForwardLimit` | `1`; headers processed right to left; `null` removes the limit |
| `KnownProxies` | `::1` |
| `KnownNetworks` | `127.0.0.0/8` (the page does not mention a .NET 10 rename to `KnownIPNetworks`) |
| `RequireHeaderSymmetry` | `false` |

Mapping used: `ForwardedHeaders = XForwardedFor | XForwardedProto | XForwardedHost`; `ForwardLimit = TRUST_PROXY`;
trusted peers = loopback plus `TRUSTED_PROXY_CIDRS`; `TRUST_PROXY=false` ⇒ the middleware is not added at all.
`ASPNETCORE_FORWARDEDHEADERS_ENABLED` is **not** used (it "does not enable the `KnownProxies` restriction" **[doc]**).
If the immediate peer is not trusted, forwarded headers are ignored **silently** and every client looks like the proxy, which collapses every
per-address limit into one bucket. Therefore: the boot log prints the effective `ForwardLimit` and trusted networks; and the first request
whose `RemoteIpAddress` is loopback in production while it carries an `X-Forwarded-For` header from an untrusted peer logs one warning.
`AllowedHosts` is set to the canonical host: an empty list "allows all hosts" and the page warns of spoofed links **[doc]**. Spike S8.

## 4. Secrets

No secret is committed. `dotnet-server/.gitignore` ignores `.env*`, `appsettings.*.local.json`, `*-firebase-adminsdk*.json`,
`german-world-club-*.json`, `*.pem`, `.seed-credentials.md`, `logs/`, `var/`, `file_storage/`, `bin/`, `obj/`, `publish/`. A laptop
`.env` must not point `DATABASE_URL` at production (the demo seed and SMS rules in `CLAUDE.md` apply unchanged).
