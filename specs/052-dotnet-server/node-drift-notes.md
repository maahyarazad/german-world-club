
## Argon2 and the empty password (T088)
Node's `argon2` package hashes and verifies an empty password. Konscious refuses to construct with one, so .NET answers "no match". No route can send one (the password schemas have a minimum length), so nothing observable differs; recorded so a future library change is not a surprise.

## Design note: authentication is two middlewares, not `IAuthorizationHandler` (T091/T092)
The task text names `GwcAuthHandler`, `AccessPostureHandler` and `AuthzResultHandler`. The port is two pipeline middlewares (`AuthenticationMiddleware`, `AuthorizationMiddleware`, slots 18 and 19) over `AuthenticationService` and `PermissionResolver`. The framework's authorization pipeline would have added a policy layer whose only job is to rebuild what Node's `onRequest` pair does, and the refusals' order (status gates before module check, 403 for a wrong audience, the principal on the request even for a refusal so the error handler and audit can name them) is simpler to keep exact in one place. Behaviour is the contract; the pieces are tested in `PrincipalGateTests`.

## Audience-mismatch audit has no actor (matches Node)
Node's `auditDenial` for a wrong-audience token runs before `request.principal` is set, so the `permission_denied` row has no actor. .NET records the same.

## Password reset by link for organisation users (T099)
`applyNewPassword` updates `admin_users` for every account kind that is not a member, so a merchant or partner user who spends a reset link has the token consumed, every session ended and the "reset" answered 200, with no password changed. Reproduced, not fixed (`FinishPasswordReset.ApplyNewPasswordAsync`).
