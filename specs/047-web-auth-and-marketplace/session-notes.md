# Renewal diagnosis (US5, T020/T021) — from reading the code

No browser was available. What the code does today:

- An ordinary route never sees the refresh cookie (path `/auth/refresh`, `SameSite=Strict`), so the server cannot renew a session inside an auth hook; widening that cookie's path would undo feature 029's narrow scope. The renewal is the client's: `client/src/lib/api.ts` answers a 401 `unauthenticated` with one `POST /auth/refresh` and one retry, shared across tabs.
- `lib/capabilities.tsx` loads the snapshot through that same `get`, so a console page load with a lapsed access cookie and a live refresh cookie renews and loads. A refresh that fails (no cookie, expired, revoked) leaves the original 401, `needsSignIn` is true, and the snapshot becomes `ANONYMOUS`; `Authenticated` in `console/routes.tsx` redirects that to `/konsole/anmelden`. `useApiError` does the same for a 401 that arrives after the console is open.
- Only the public landing pages show "Anmelden" after the 24 h access token lapses (the server cannot read the refresh cookie there). That is documented as accepted in `CLAUDE.md`.

Changes made: none to the renewal path. What was added is the session kind: "Keep me signed in" (`gwc_keep` = `1`/`0`). A refresh renews a session as the kind it is, and a browser with no `gwc_keep` cookie (a session that predates this) counts as kept, so nobody is signed out by the change.

If a real failure remains, record here the request order (the 401, `POST /auth/refresh` and its status, the retry) from the Network tab.
