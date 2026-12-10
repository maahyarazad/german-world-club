# Test audit: members inserted with raw SQL (task T001)

Collected with `grep -rn "INSERT INTO members" server/tests` and the member routes each file calls (checked 2026-12-10). Once the city gate exists, a Member with no `member_cities` row is refused `403 city-required` on every member route that is not `city: true` or `onboarding: true`, so a test that inserts a member itself and then calls such a route needs a city.

`createMember` in `server/tests/helpers/auth.ts` is the shared fix for everything that uses it (task T010). The files below insert members themselves.

| File | Routes it calls | Needs a city? | Why |
|---|---|---|---|
| `tests/helpers/auth.ts` (`createMember`) | `/auth/sign-in` | Yes, by default | T010: the helper assigns `dubai-ae` unless `city: null` |
| `tests/admin-dashboard/figures.test.ts` | `/admin/dashboard/figures` | No | Staff route; members are only counted |
| `tests/devices/list.test.ts` | `/auth/sign-out`, `/member/devices` | **Yes** | `/member/devices` is a gated member route |
| `tests/marketplace/posting.test.ts` | `/marketplace/listings` | **Yes** | Gated member route; also needs the city to label the listing |
| `tests/offers/visibility.test.ts` | `/member/offers/…` | **Yes** | Gated member route; offers also need `offer_cities` |
| `tests/profiling/branch-freeze.test.ts` | `/profiling`, `/profiling/status` | No | Profiling routes run before the city gate |
| `tests/profiling/elsewhere-flow.test.ts` | `/profiling*`, `/admin/onboarding/applications` | No | Same |
| `tests/profiling/future-work.test.ts` | `/profiling*` | No | Same |
| `tests/profiling/germany-flow.test.ts` | `/profiling*` | No | Same |
| `tests/profiling/support.ts` | `/profiling*` | No | Same |
| `tests/profiling/gate.test.ts` | `/profile/me`, `/profiling*` | **Yes, for `/profile/me`** | The "complete profiling, then reach the member area" assertion now also needs a city |
| `tests/push/audience.test.ts` | (none: SQL only) | Only for the offer-city cases (T038) | Audience is computed from the tables |
| `tests/push/onboarding-gate.test.ts` | `/push/devices` | **Yes** for the counter-assertion that a normal member passes | The applicant refusal itself is earlier than the city gate |
| `tests/redemptions/any-account.test.ts` | (calls through helpers) | **Yes** | Member redemption path; the offer also needs `offer_cities` |
| `tests/referrals/applicant-refused.test.ts` | `/referrals` | No | The refusals under test (applicant) come before the city gate; any counter-assertion member needs one |
| `tests/referrals/balance.test.ts` | `/referrals/xp` | **Yes** | Gated member route |
| `tests/referrals/ledger-immutable.test.ts` | (none) | No | SQL only |
| `tests/seo/landing-viewer.test.ts` | `/`, `/profile/me/avatar` | **Yes** | A signed-in Member sees their avatar only with a city (T017) |

## Other fixtures that change

- `resetAuthTables` in `tests/helpers/auth.ts` deletes `@test.invalid` members. `member_cities` and `member_city_changes` reference `members` with `ON DELETE RESTRICT`, so they must be truncated first. `TRUNCATE` fires no row trigger, so the append-only and delete-refusal triggers stay armed (T009).
- `tests/offers/helpers.ts` truncates `offers, stores … CASCADE` and `tests/admin-dashboard/figures.test.ts` truncates `organisations … CASCADE`: both reach `offer_cities` and `organisation_cities` through their foreign keys, so nothing to add.
- Any suite that creates an offer and expects a Member to see it needs `offer_cities` rows, and those need `organisation_cities` authorised rows (the deferred trigger refuses a published offer otherwise). `tests/offers/helpers.ts` gets one helper for it.
