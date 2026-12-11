# Specification Quality Checklist: City Subscription

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-12-10
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

Validated in two passes.

**Pass 1 found and fixed:**

- FR-036 said city names follow the Member's language, which contradicted the assumption that names are shown as listed. FR-036 now says dates follow the language and names are as listed.
- Four requirements had no scenario or criterion that would show them working: FR-015 (offer announcements by city), FR-016 (redeeming), FR-030 (staff and Merchant filtering) and FR-038 (launch data). Added US2 scenario 7, US5 scenarios 6 and 7, and SC-011. FR-037 (recording city changes) gained a mention in US1 scenario 3 and US3 scenario 4.
- FR-035 used the word "client"; reworded for a business reader.
- A scripted scan of the spec for technical terms (database, API, token, server and similar) found nothing else.

**Pass 2:** all items pass. 38 functional requirements and 11 success criteria are numbered without gaps; 7 user stories carry 39 acceptance scenarios, each with a priority, a reason and an independent test.

**Catalogue:** `city-catalogue.md` was generated from the supplied list by a script that checks consecutive numbering, each region's declared total (45 / 25 / 75 / 16 / 54 / 25 / 10 = 250) and the absence of duplicate city and country pairs.

**Zero clarification markers, on purpose.** Each open question had a reasonable default, so none was left as a blocker. Four defaults change what the owner might expect and are written into Assumptions with "(to confirm with the owner)" or an explicit statement, so they are decisions made on the owner's behalf, not silent ones:

1. Threads stay uneditable, although the PDF says Members can "edit" old threads (conflicts with the platform's deliberate rule that a thread is never edited).
2. The monthly boundary uses UTC.
3. The third Merchant role (Staff), which the PDF omits, loses the ability to create or edit offers.
4. The PDF's "the data can be truncated" is treated as a fact to confirm for the target environment before anything is removed, not as an instruction.

## Planning note (2026-12-10)

`/speckit-plan` amended the spec in three small, additive ways (FR-014 also covers a Member's own Marketplace items; the drafts edge case also covers re-publishing an expired item; two assumptions added: Owner and Manager accounts are not created by this feature, and no step deletes data). Default 4 above is resolved by the plan: the migration is additive and deletes nothing (plan.md, research.md R13). Planning added decisions for the owner: rollout order of app and server (R23), Activity after a swap (R6), and the store page (content-scoping.md).

`/speckit-clarify` (2026-12-10) settled default 3 above: the third Merchant role (Staff) is treated as a Manager and keeps offer authoring in the cities an Owner assigns to it, so it no longer "loses the ability". The launch order was also settled: the new app is released first and the city step is switched on after (spec Assumptions and Edge Cases). Activity was settled too: it shows only current-city content (spec Edge Cases). Default 1 is confirmed: threads stay uneditable. Default 2 is confirmed: the monthly boundary is UTC. All 16 checklist items still pass.

## Implementation note (2026-12-10)

`/speckit-implement` changed no requirement, only the means. Where the plan's text named a mechanism that the code ended up shaping differently, the plan, research and contracts were corrected: the authoring rule is `checkOfferCities` (with `assertMayChange` and `editableOffers`) rather than one `authorisedCitiesFor`; the city audit entries are written inside the transaction, not after commit; there is no `GET /merchant/offers/:id`; and the problem extension that carries a request's standing is `currentStatus`, because `status` is the problem's own HTTP status member. The spec itself is unchanged, and `City_Subscription_Business_Logic_v4.pdf` (repo root) is the owner-facing statement of the same rules. The performance check (`perf.md`) found one list slower than before, fixed in the query without changing any index or requirement. All 16 checklist items still pass.

**Follow-up (2026-12-10).** FR-026 was reworded so an Owner can request one or several cities in one action, and User Story 5's first scenario with it. Re-read against the checklist: the requirement is still testable (the scenario names an outcome and the tests assert it), still unambiguous about the already-requested case (it is reported, not an error, and nothing is duplicated), and adds no new entity, dependency or scope beyond the request panel on the two clients. All 16 items still pass.
