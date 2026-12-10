# Contract: web and app screens

What each client shows, in which states, and from which facts. The rules themselves are the server's ([member-city-api.md](./member-city-api.md), [merchant-cities-api.md](./merchant-cities-api.md), [content-scoping.md](./content-scoping.md)); a screen renders `canChange`, `reason`, `nextWindowOn` and `openRecords` and never recomputes them (Constitution I, FR-035). Web is `client/` (the console at `/konsole/…`); app is `expo-client/german-world-club/`.

Both clients log a failed call with `console.error('<Component>.<function>', error instanceof ApiError ? error.problem : error)` and keep no refusal in state, apart from what changes behaviour (CLAUDE.md). The exceptions this feature adds, shown on screen as well as logged because the person cannot proceed without knowing why: the swap refusals (`city-open-records`, `city-change-not-available`, `city-confirmation-stale`) and the offer-editor refusals (`city-not-authorised`, `city-not-assigned`, `offer-city-required`), `city-has-active-offers` on removal.

## 1. Shared pieces

| Piece | Web (`client/src/…`) | App (`…/src/…`) |
|---|---|---|
| City picker | `components/CityPicker.tsx`: a search field (matches city or country, case-insensitive, accents not folded as everywhere else) above the 250 cities grouped by region, with the region names as interface strings. A single choice. `onSelect(city)`. | `components/city-picker.tsx`, modelled on the existing `country-picker.tsx`: a `FlashList` of sections, with the search box **outside** any loading swap so it never unmounts per keystroke (the offers-search rule). |
| City label | `components/CityBadge.tsx`: `Name, Country` as a small tag; for several cities, the first and a `+N` that opens the full list. | `components/city-badge.tsx`: same text; a multi-city offer shows all names wrapped, never truncated to one. |
| City hook | `member/useMemberCity.ts`: loads `GET /member/city`, exposes `refresh()`. | `hooks/use-member-city.ts`. Same. |
| Catalogue | One fetch per session, cached in memory (`GET …/city-catalogue`). | Same. |
| Date | Formatted by the existing locale helper (`lib/format.ts`; the app's formatter) from `nextWindowOn`, in the interface language. City names are never translated. | Same. |

City names appear exactly as in the catalogue in both languages (spec assumption), so no key exists per city. Region names are interface strings.

## 2. The gate (US1)

**Trigger.** The server answers `403 city-required`, or (web, app) the status/state is already known from sign-in.

| | Web | App |
|---|---|---|
| Mechanism | `lib/capabilities.tsx` maps `city-required` to status `CITY_REQUIRED`, beside `APPLICANT`; `console/routes.tsx` renders `onboarding/CitySelection.tsx` in place of the member area for that status and nothing else. | `session.tsx` gains state `city`, entered after profiling completes (`route()`), and by `api/client.ts` when any request answers `city-required`. `app/_layout.tsx` adds a `(city)` group behind `Stack.Protected`, like `(profiling)`; the group has one screen, `app/(city)/index.tsx`. |
| Reachable meanwhile | Sign-out only. No navigation into the member area; a typed URL shows the same screen. | Sign-out only. Android back does not leave the group. |
| Landing | `/` and `/en` show the signed-out page for this Member (server). | n/a |

**Screen content.** Title, one line saying the Member belongs to one city and can change it once a month, the search field, the grouped list. Choosing a city opens a confirmation stating **that this choice uses this month's city change** (FR-005) and showing the city; the primary button applies it (`PUT /member/city` with `confirm: { fromCityId: null, nextWindowOn }`).

**States.** Loading: `PageLoader` / `ScreenLoader` (never a blank list). Catalogue failed: retry button, error to the console. Choosing: the button shows `loading` (`AsyncButton` / `useAction`: one request per press). Success: the status refreshes and the Member continues to the area their kind lands on today (`HOME_FOR_KIND`: Threads). `city-confirmation-stale` / `city-change-not-available` here means the city was set on another device a moment ago: re-read `GET /member/city` and continue as signed in, since the Member now has a city.

## 3. Profile: City section (US3, US4)

Both clients show it in the Member's own profile: web `member/profile/CitySection.tsx` rendered by `MyProfile.tsx`; app a "City" row in `app/(member)/profile/index.tsx` that opens `app/(member)/profile/city.tsx`. Another Member's profile never shows a city.

**Content (all from `GET /member/city`).**

| Situation | Shows |
|---|---|
| `canChange` | The current city and a **Change city** button. |
| `reason = 'month-used'` | The current city; the button disabled; "You can change your city again on {nextWindowOn}". |
| `reason = 'open-records'` | The current city; the button disabled; a notice that open Marketplace records must be closed first, with the **list of `openRecords`**. Each row links to where it can be closed: web `member/MyListings.tsx`, app `marketplace/mine.tsx` (the row's own listing page). The refused attempt used nothing, and closing the records enables the button with no wait (SC-006). |

**Change flow.** Change city → picker (the current city is shown but not selectable, FR-021) → **confirmation** → apply.

The confirmation is built by the client from three facts: the current city, the chosen city and `nextWindowOn`. English wording, German to be approved by the owner:

> You are switching from **{from}** to **{to}**. You will see and post content in **{to}**. Your Threads, the Marketplace and Store Offers will switch to **{to}**. You will not be able to switch again until **{date}**.

The PDF's own example is the shorter form; ours adds the sentence naming the four things that change (FR-019 asks for them) and the exact date. Buttons: **Switch to {to}** (applies) and **Cancel** (nothing is sent, nothing is used, FR-020).

**After success.** The section shows the new city and the used state; every list the Member then opens is the new city's. The cached lists are discarded on both clients so a stale list of the old city is never shown for even a moment (web: the console's query cache; app: the lists' keys include the city id).

**Refusals while confirming.**

| Problem | What the screen does |
|---|---|
| `city-confirmation-stale` | Replaces the dialog's content with `error.extensions.current` (so no extra call) and asks the Member to confirm again. Nothing was applied. |
| `city-open-records` | Closes the dialog and shows the open-records state above with the list from `extensions.openRecords`. |
| `city-change-not-available` | Closes the dialog and shows the used state with `extensions.nextWindowOn`. |
| `city-unchanged`, `city-unknown` | Should be unreachable from the UI; logged, and the dialog closes with the generic failure message. |
| anything else | The generic failure message; logged. |

**Web specifics.** `useReveal` on the outcome message (give it the page's own value; a new object per outcome; called above any early `return <PageLoader />`); the message is a success `FormMessage` after applying, and a refusal is revealed too only if the page passes it. `outcome-reveal-guard.test.ts` gets `CitySection` on its list by hand. **App specifics.** Header actions stay a `HeaderMenu`/`HeaderIconButton`; this screen needs none.

## 4. Content screens (US2)

| Where | Change |
|---|---|
| Threads feed, post cards, post view, profile tabs, Activity | Each post shows its `city` (`CityBadge`). The feed's empty state is "Nothing here yet for {city}", never an error and never another city's content. The composer shows the city the post will be in ("Posting in {city}") and has **no city control**. |
| Own threads (Activity > your posts; web profile tabs) | Posts from earlier cities appear with their label and can be opened and deleted; there is no edit control and none is added. |
| Marketplace browse, detail | `CityBadge` on the detail. Empty state "Nothing here yet for {city}". The new-listing form shows the city the listing will be published in and has no city control; saving as a draft shows none. |
| My listings (web `member/MyListings.tsx`, app `marketplace/mine.tsx`) | Every state and every city, each with its label. |
| Offers list, detail, store page, redemption history | `CityBadge` with all the offer's cities. Empty state per city. History rows show the offer's cities and are never hidden. A store page with no offers in the Member's city shows the store and the empty message. |
| A link to something in another city (a deep link, an old notification) | The screen's normal "not found" state, with no hint that it exists elsewhere. |

The list screens already show `PageLoader`/`ScreenLoader` while loading; the empty message must only ever follow a loaded, empty response (`loading-states.test.tsx` guards this).

## 5. Merchant screens (US5, US6, US7)

Web `organisation/Cities.tsx` (new), `Offers.tsx`, `OfferEditor.tsx`; app `app/(organisation)/cities.tsx` (new) and `my-offer/[id].tsx`, with a new "Cities" entry in the organisation home on both. Everything below is for an **Owner** unless stated; a Manager or Staff account sees the read-only first table only.

| Screen | Content and behaviour |
|---|---|
| **Cities** (Owner) | One list of `GET /merchant/cities`: each city with its status as a label (`Pending`, `Authorised`, `Declined`), and `activeOfferCount` on authorised ones. **Request a city** opens the picker (cities already requested or authorised are shown but not selectable) → `POST /merchant/cities`. Declined rows offer **Request again**. **Remove** on any row: for an authorised city with active offers the server refuses and the screen shows the named offers (`city-has-active-offers`). Pending rows can be cancelled. |
| **Cities** (Manager or Staff) | The authorised cities assigned to them, read-only. No request, no remove, no assign. |
| **Team** (Owner), a section of the same screen | `GET /merchant/team`; for each Manager and each Staff account, a multi-select of the organisation's **authorised** cities (the only ones offered) saved with `PUT /merchant/team/:userId/cities`. Owners show no control (they already have every authorised city). |
| **Offer editor** | A required multi-select of cities: an Owner is offered every authorised city, a Manager or Staff account only their assigned ones, so one with no assignment yet sees an empty list and the editor says why it cannot be saved (`city-not-assigned`). An offer must keep at least one. Publishing without one shows `offer-city-required`. An offer a Manager may not edit (a city of its own is outside their set) opens read-only, because `canEdit` is false. The refusals `city-not-authorised` and `city-not-assigned` are shown by name of city from `extensions.cityIds`. |
| **Offers list** | Each row shows its cities (`CityBadge`); an optional filter by city (a merchant has no city of its own). |

The same picker component serves the Member, the request and the editor, as a single-choice and a multi-choice mode.

## 6. Staff console (US5)

| Screen | Content |
|---|---|
| **City requests** (`console/admin/MerchantCities.tsx`, new; sidebar entry for Super Admins only, behind `RequireGrant` for `merchant_offers.edit`) | The pending queue: organisation, city, requested on; **Authorise** and **Decline** per row. Both send `PUT …/decision`; a row decided by someone else a moment ago (`city-request-decided`) refreshes and says so. A second tab lists authorised cities with a **Remove** action that surfaces `city-has-active-offers` with the named offers. |
| **Threads, Marketplace, Marketplace listings, Stores/offers lists** (`console/admin/*`) | A city column on each row (`—` for content that pre-dates the feature) and a city filter beside the existing filters. No contact detail is added. |
| **Support** | The ledger is an API (`GET /admin/members/:id/city-changes`) in this feature; a console screen for it is not part of the spec's stories and is left for a later slice. |

Staff console navigation is untouched for non-Super-Admins, whose sidebar the existing `RequireGrant` logic already trims.

## 7. Strings

Every string below is added to both catalogues (web `client/src/i18n/{en,de}.ts`, app `src/i18n/{en,de}.ts`), so `test:i18n` and the no-hard-coded-strings test hold. Keys are indicative; `{…}` are interpolations. The German is a **draft for the owner to approve**.

| Key | English | German (draft) |
|---|---|---|
| `city.gate.title` | Choose your city | Wähle deine Stadt |
| `city.gate.intro` | You belong to one city. You can change it once a month. | Du gehörst zu einer Stadt. Du kannst sie einmal im Monat wechseln. |
| `city.search` | Search city or country | Stadt oder Land suchen |
| `city.region.<id>` (7) | North & Central America · Latin America & Caribbean · Europe · Middle East · Asia · Africa · Oceania | Nord- & Mittelamerika · Lateinamerika & Karibik · Europa · Naher Osten · Asien · Afrika · Ozeanien |
| `city.firstChoice.confirm` | This uses your city change for this month. | Damit nutzt du deinen Stadtwechsel für diesen Monat. |
| `city.section.title` | City | Stadt |
| `city.change` | Change city | Stadt wechseln |
| `city.nextWindow` | You can change your city again on {date}. | Du kannst deine Stadt am {date} wieder wechseln. |
| `city.openRecords.title` | Close your open listings first | Schließe zuerst deine offenen Inserate |
| `city.openRecords.body` | A city change is not possible while you have active Marketplace listings. | Ein Stadtwechsel ist nicht möglich, solange du aktive Marktplatz-Inserate hast. |
| `city.confirm.body` | You are switching from {from} to {to}. You will see and post content in {to}. Your Threads, the Marketplace and Store Offers will switch to {to}. You will not be able to switch again until {date}. | Du wechselst von {from} nach {to}. Du siehst und veröffentlichst Inhalte in {to}. Deine Threads, der Marktplatz und die Store-Angebote wechseln zu {to}. Du kannst erst am {date} wieder wechseln. |
| `city.confirm.apply` / `.cancel` | Switch to {to} / Cancel | Zu {to} wechseln / Abbrechen |
| `city.stale` | Something changed. Please check and confirm again. | Es hat sich etwas geändert. Bitte prüfe und bestätige erneut. |
| `city.empty` | Nothing here yet for {city}. | Für {city} gibt es noch nichts. |
| `city.postingIn` | Posting in {city} | Veröffentlichen in {city} |
| `city.label.more` | +{n} more | +{n} weitere |
| `merchantCities.*` (title, request, requestAgain, remove, status.pending / authorised / declined, activeOffers, blockedBy, team, assign, none) | | |
| `offer.cities.label` / `.required` / `.notAuthorised` / `.notAssigned` | Cities / Choose at least one city / This city is not authorised for your organisation / This city is not assigned to you | Städte / Wähle mindestens eine Stadt / Diese Stadt ist für deine Organisation nicht freigegeben / Diese Stadt ist dir nicht zugewiesen |
| `admin.cityRequests.*` (title, authorise, decline, empty, decidedElsewhere, remove) | | |
| `problems.city-*`, `offer-city-required` | One message per `type`, as `describeProblem` already does for others | |

## 8. What the clients must not do

- Compute whether a swap is allowed, or the next date (the server sends both).
- Send a city with a post or a listing (the server labels it; the schema refuses one).
- Keep a list from a previous city on screen after a swap.
- Cache the catalogue past the session, or ship a copy of it.
- Put a city in the access token, the session storage or a URL.
- Add a native module for the picker: it is a list and a text field; no new EAS build.
