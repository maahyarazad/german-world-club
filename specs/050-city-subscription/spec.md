# Feature Specification: City Subscription

**Feature Branch**: `050-city-subscription`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "Read `City_Subscription_Business_Logic_v3.pdf` and start the plan. This update will affect both the web application and the mobile application. Here is the list of cities" — the 250-city list supplied with the request is reproduced in [city-catalogue.md](./city-catalogue.md). The PDF is two pages and is the authority for the business rules below.

## Clarifications

### Session 2026-12-10

- Q: What should happen to Merchant users with the third role, Staff, who can create offers today but are not mentioned in the PDF? → A: Staff works like a Manager: they can author offers only in cities the Owner assigns to them, from the same Team screen.
- Q: How should the launch handle people who still have an older version of the app installed, which will not know about the new city step? → A: Release the new app first; switch the city step on only after the new build is available in both app stores. No minimum-version mechanism is added.
- Q: After a Member changes city, should likes, replies and reposts on their old-city posts still appear in their Activity feed? → A: No. Activity shows only reactions on current-city content; the old posts stay reachable from the Member's own list.
- Q: Should a Member be able to edit their own threads from earlier cities, even though the platform never lets anyone edit a thread today? → A: No. Members can view and delete them; editing, if wanted, is a separate later feature.
- Q: Which clock decides when a calendar month starts for the once-a-month city change? → A: UTC for everyone.

### Follow-up 2026-12-10 (owner's request after the first build)

- An Owner must be able to ask for several cities in one go, in the web portal and in the app, using the same searchable, region-grouped multi-select the Owner already uses to assign cities to a Manager. Until now the page took one city per request, although User Story 5's first scenario has always said an Owner requests Dubai and Sydney together. The Super Admin still decides each city separately in the existing queue.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A Member chooses their city at first login (Priority: P1)

A Member who signs in for the first time is asked to choose one city from the club's list before they can use anything else. The screen explains that this choice uses the current month's city change. From then on the Member has exactly one city, and everything they see in the club is about that city.

**Why this priority**: Every other rule depends on a Member having a city. Without this step there is nothing to filter by and nothing to label new posts with.

**Independent Test**: Sign in as a Member who has no city, on the web and on the phone. Confirm that nothing but the city choice is reachable, choose a city, and confirm the platform then opens. It delivers value on its own because the Member's city is now known and recorded, even before any content is filtered by it.

**Acceptance Scenarios**:

1. **Given** a Member with no city who is otherwise allowed in, **When** they try to open any member area on the web or in the app, **Then** they are taken to city selection and cannot go past it until they choose.
2. **Given** the city selection screen, **When** it opens, **Then** it offers all 250 cities, grouped by region, findable by typing a city or country name, and tells the Member that this choice uses the current month's city change.
3. **Given** a Member chooses Dubai and confirms, **When** the choice is saved, **Then** Dubai is their current city at once, the choice is recorded with its date, they continue into the platform, and their Profile shows the date the next swap becomes available (the 1st of next month).
4. **Given** a Member who chose a city on the web, **When** they later sign in on their phone, **Then** they are not asked again.
5. **Given** a Member who leaves the selection screen without choosing, **When** they come back, **Then** they are asked again, and no city has been assigned for them.

---

### User Story 2 - A Member sees and posts only in their current city (Priority: P1)

A Member's current city decides which Threads, Marketplace items and Store Offers they see, and where anything they post lands. Every thread, Marketplace item and Store Offer carries a city label, and the label is what the screens filter on. A Member can post only in their current city, the label is applied automatically when they post, and it never changes afterwards.

**Why this priority**: This is the point of the feature. The club becomes one community per city instead of one global feed.

**Independent Test**: With two Members in different cities, post a thread and a Marketplace item as the first Member and confirm the second Member cannot find them anywhere, while a third Member in the first Member's city can.

**Acceptance Scenarios**:

1. **Given** Member A in Dubai and Member B in Sydney, **When** A posts a thread, **Then** the thread is labelled Dubai, appears for Members in Dubai, and does not appear for B in the feed, search, anyone's profile page, a notification, or by opening a direct link to it.
2. **Given** the same two Members, **When** A creates a Marketplace item, **Then** the same holds: labelled Dubai, visible in Dubai only.
3. **Given** a Store Offer labelled with both Dubai and Singapore, **When** Members in Dubai, Singapore and Sydney browse offers, **Then** the Dubai and Singapore Members each see it once, with both cities shown on it, and the Sydney Member does not see it.
4. **Given** a Member composing a thread or a Marketplace item, **When** they look for a city control, **Then** there is none: the label is the Member's current city and cannot be chosen or edited.
5. **Given** a Member opens a link to a thread, Marketplace item or Store Offer in another city, **When** the page loads, **Then** it looks exactly like a page that does not exist; nothing confirms that the item exists.
6. **Given** a Member searches the Marketplace or Store Offers, **When** results are shown, **Then** they come only from the Member's current city.
7. **Given** a Member in Sydney who redeemed a Dubai offer before swapping, **When** they look at their redemption history, **Then** that redemption is still listed, but they cannot redeem the Dubai offer again, because it is no longer shown to them.

---

### User Story 3 - A Member swaps their city from Profile, once a month (Priority: P2)

A new City section in the Profile, on the web and in the app, shows the Member's current city and, when a swap is not available yet, the date it will be. A Member can change their city once per calendar month. Before anything changes, the Member is told what will happen and must confirm.

**Why this priority**: Members move, and a one-city rule with no way out would trap them. The monthly limit keeps each city's community stable. It comes after the first two stories because it needs both.

**Independent Test**: As a Member whose city was chosen in an earlier month, swap to a new city from Profile, then try to swap again and confirm the second attempt is refused with the date the next swap opens.

**Acceptance Scenarios**:

1. **Given** a Member whose last city change was in an earlier month and who has no active Marketplace records, **When** they open Profile, **Then** the City section shows their current city and lets them choose another.
2. **Given** the Member picks Sydney, **When** they continue, **Then** before anything is applied the screen explains: the current city and the new city; that Threads, the Marketplace, Store Offers and new posts will switch to the new city; and that they cannot swap again until the 1st of next month, with the exact date. For example: "You are switching from Dubai to Sydney. You will see and post content in Sydney. You will not be able to switch again until 1 January 2027."
3. **Given** that explanation is showing, **When** the Member cancels, **Then** nothing changes and their monthly swap is not used.
4. **Given** that explanation is showing, **When** the Member confirms, **Then** the swap is applied and recorded (from Dubai, to Sydney, with the date), Threads, the Marketplace and Store Offers now show Sydney, and the City section shows the date the next swap opens.
5. **Given** a Member who has already changed city this month, **When** they open the City section, **Then** it shows their current city and the date the next swap becomes available, and offers no way to swap.
6. **Given** a Member whose swap was unavailable, **When** the 1st of the next month arrives, **Then** the swap is available again with no action on their part.
7. **Given** a Member chose their first city on 10 December, **When** they open Profile the same month, **Then** a swap is not available and the next one is dated 1 January.
8. **Given** a Member has swapped from Dubai to Sydney, **When** they open the threads they posted in Dubai, **Then** they can still view and delete them, they still carry the Dubai label, and their new posts carry Sydney.

---

### User Story 4 - A swap is blocked while the Member has open Marketplace records (Priority: P2)

A Member cannot leave a city while they still have active Marketplace records in it. When a swap is blocked for that reason, the screen lists the open records and asks the Member to close them first.

**Why this priority**: Without this rule a Member could leave live listings stranded in a city they no longer belong to, with buyers who cannot reach them.

**Independent Test**: As a Member with two active Marketplace items, start a swap and confirm it is blocked with both items listed; close both and confirm the swap then goes through.

**Acceptance Scenarios**:

1. **Given** a Member with two active Marketplace records in their current city, **When** they try to swap, **Then** the swap is blocked before the confirmation step, the two records are listed, and the Member is asked to close them first.
2. **Given** that list, **When** the Member picks a record in it, **Then** they land where they can close it.
3. **Given** the Member closes both records, **When** they try to swap again, **Then** the swap proceeds, and the blocked attempt did not use up their monthly swap.
4. **Given** a Member whose only Marketplace records are drafts, sold, filled, withdrawn, expired or switched off by staff, **When** they try to swap, **Then** they are not blocked.
5. **Given** a Member sees the confirmation step, **When** one of their records becomes active before they confirm, **Then** the swap is refused at confirmation and the open record is listed.

---

### User Story 5 - A Merchant organisation is authorised for cities, and its offers carry them (Priority: P2)

A Merchant organisation sells to the club's Members and may serve several cities. The organisation's Owner requests the cities they want to serve. A Super Admin authorises or declines each request. An offer can be created only for authorised cities, is labelled with every city it covers, and is seen only by Members in those cities.

**Why this priority**: Members' offers are filtered by city, so offers need cities. Authorisation is what keeps Merchants from advertising in cities the club has not agreed to serve.

**Independent Test**: As an Owner, request two cities; as a Super Admin, approve one and decline the other; confirm the Owner can create an offer in the approved city only, and that Members see it in that city only.

**Acceptance Scenarios**:

1. **Given** an Owner, **When** they select Dubai and Sydney together and send one request, **Then** both show as pending and no offer can yet be created for either. If one of the two was already pending, the other is still requested and the Owner is told which was already on its way.
2. **Given** pending requests, **When** a Super Admin approves Dubai and declines Sydney, **Then** the Owner sees Dubai as authorised and Sydney as declined, and can create offers for Dubai only.
3. **Given** an organisation authorised for Dubai and Singapore, **When** its Owner creates one offer covering both, **Then** the offer is labelled with both cities and Members in either city see it.
4. **Given** a pending or declined city, **When** the Owner creates or edits an offer, **Then** that city cannot be chosen, and an attempt to force it is refused.
5. **Given** a Merchant account, **When** it signs in, **Then** it is not asked to choose a city and is not limited to one.
6. **Given** a new offer is published for Dubai, **When** Members are told about it, **Then** the announcement reaches Members whose current city is Dubai and no one else.
7. **Given** a staff member or a Merchant looking at lists of threads, Marketplace items or offers, **When** they open them, **Then** each item shows its city, items from every city are available to them, and they can narrow a list to one city.

---

### User Story 6 - An Owner gives a Manager specific cities (Priority: P3)

An organisation's Owner decides which of the organisation's authorised cities each Manager looks after. A Manager can create and edit offers in the cities assigned to them, and only those. The same holds for the platform's existing third organisation role, Staff, which is treated as a Manager throughout this feature.

**Why this priority**: Multinational Merchants need local people running local offers. A single Owner who must do everything works for a one-city shop and fails for the rest.

**Independent Test**: Assign Dubai to a Manager in an organisation also authorised for Singapore; confirm the Manager can create and edit Dubai offers and is refused for Singapore.

**Acceptance Scenarios**:

1. **Given** an organisation authorised for Dubai and Singapore, **When** the Owner assigns Dubai to Manager M, **Then** M can create and edit offers in Dubai.
2. **Given** that assignment, **When** M tries to create or edit an offer in Singapore, **Then** the attempt is refused.
3. **Given** the Owner assigns cities to M, **When** they choose from the available cities, **Then** only the organisation's authorised cities are offered.
4. **Given** the Owner removes Dubai from M's assignment, **When** M next tries to edit a Dubai offer, **Then** it is refused, and the offer itself is unchanged.

---

### User Story 7 - An authorised city with active offers cannot be removed (Priority: P3)

Neither a Super Admin nor an Owner can remove an authorised city from an organisation while that organisation has active offers in it. Once every offer in that city is inactive, the city can be removed.

**Why this priority**: Removing a city under live offers would either leave offers labelled with a city the organisation no longer holds or make them vanish from Members without notice. It is a safety rule more than a daily workflow.

**Independent Test**: With one active offer in Dubai, try to remove Dubai as an Owner and as a Super Admin and confirm both are refused; make the offer inactive and confirm removal now succeeds.

**Acceptance Scenarios**:

1. **Given** an organisation with an active offer in Dubai, **When** its Owner or a Super Admin tries to remove Dubai, **Then** the removal is refused and the active offers that hold it are named.
2. **Given** every offer in Dubai has become inactive, **When** the removal is attempted, **Then** it succeeds, Dubai can no longer be chosen for new offers, and any Manager assignments for Dubai end.
3. **Given** an active offer covering both Dubai and Singapore, **When** someone tries to remove Dubai, **Then** it is refused, because the offer is active in Dubai.

---

### Edge Cases

- **Swapping to the city the Member is already in.** The current city is not offered as a target. If it is forced, it is refused and the monthly swap is not used.
- **Two devices swap at the same moment** (web and phone, or two phones). Exactly one swap is applied; the other is told that the next swap opens on the 1st.
- **The month rolls over while the confirmation is open.** The date and availability shown are checked again at the moment of confirming, so the Member never confirms a message that is no longer true. If the facts changed, the Member is shown the new explanation and confirms again.
- **A Member's own old threads after a swap.** They are listed in the Member's own list of their threads whatever the city, each with its city label, so they can be viewed and deleted. Other Members see them only while those Members are in that city.
- **Activity after a swap.** The Activity feed (where a Member sees likes, replies and reposts on their posts) follows the same rule as everything else a Member looks at: it shows only current-city content. After a swap, reactions to the Member's earlier-city posts stop appearing there. The posts themselves stay reachable, and deletable, from the Member's own list of their threads.
- **Replies, quotes and reposts across cities.** A Member can reply to, quote or repost only a post that is visible in their current city. A reply carries the replier's current city. When a Member opens one of their own earlier-city threads, they see it as it stands in that city: the thread and the replies that Members of that city made to it.
- **Drafts and expired items.** A draft Marketplace item has no city until it is published, and an expired item that is published again is posted again. In both cases the item takes the Member's current city at the moment of publishing, because the label is applied when the item is posted.
- **A listing switched off by staff.** It does not block a swap, because the Member cannot act on it. If staff later restore it, it returns to the city it was labelled with, not the Member's new one.
- **A city with nothing in it yet.** A Member sees a plain "nothing here yet for <city>" message, never an error and never another city's content.
- **An offer covering several cities** appears once, and only when one of its cities is the Member's current city.
- **An offer left in draft carrying a city the organisation has since lost.** It cannot be published until that city is taken off it.
- **A Manager (or Staff) and an offer covering several cities.** A Manager can create or change an offer only if every city on it is one assigned to them, so they can never alter an offer's reach in a city that is not theirs.
- **An Owner asks again for a city that was declined.** Allowed; it becomes a new pending request. Asking for a city that is already pending or authorised is not duplicated.
- **A Member in a city with no Merchants.** Fully valid; they simply see no Store Offers.
- **Direct links, old notifications and bookmarks** to content in another city behave as if the content does not exist (see User Story 2, scenario 5).
- **A Member (or Merchant) who has not yet updated the app.** An older version of the app does not know about the city step, so until the person updates it cannot get past it, and an older Merchant app cannot create offers (they now need a city). This is accepted for the gap between the new build reaching the stores and people installing it; the launch order below keeps that gap as short as possible.

## Requirements *(mandatory)*

### Functional Requirements

**Cities**

- **FR-001**: The platform MUST offer one fixed catalogue of 250 cities, each with a name, a country and a region, exactly as listed in [city-catalogue.md](./city-catalogue.md). Members and Merchant organisations can choose only from this catalogue.
- **FR-002**: Every city MUST be identified unambiguously by its name together with its country, so two cities that share a name can never be confused.

**A Member's city**

- **FR-003**: A Member MUST have exactly one current city at any time once they have chosen one. A Member cannot remove their city; they can only replace it with another.
- **FR-004**: A Member who has no city MUST be taken to city selection before reaching any member area, on the web and in the app, and MUST NOT be able to proceed until they choose. This applies on every sign-in until a city exists.
- **FR-005**: City selection MUST tell the Member that the choice uses the current month's city change.
- **FR-006**: A Member's first city selection MUST take effect immediately and MUST count as that calendar month's city change.
- **FR-007**: A Member's city belongs to the Member, not to a device; once chosen on one device it applies on all of them.

**Labels and what is shown**

- **FR-008**: Every thread, Marketplace item and Store Offer MUST carry a city label. A thread and a Marketplace item carry exactly one city; a Store Offer carries one or more.
- **FR-009**: A Member MUST be shown only the Threads, Marketplace items and Store Offers labelled with their current city, in every place those appear: lists and feeds, search results, replies and quotes, other Members' profile pages, detail pages, and notifications.
- **FR-010**: Content outside a Member's current city MUST be unreachable by any route, including a direct link, and MUST look exactly like content that does not exist.
- **FR-011**: A Member MUST be able to post a thread or create a Marketplace item only in their current city. The label MUST be applied automatically at the time of posting and MUST NOT be chosen or edited by the Member.
- **FR-012**: A label MUST NOT change after it is applied, including when its author swaps city.
- **FR-013**: After a swap, a Member MUST keep the ability to view and delete their own threads from earlier cities. This feature adds no way to edit a thread (see Assumptions).
- **FR-014**: A Member MUST be able to see all of their own threads and all of their own Marketplace items, from every city, in their own lists of them, each showing its city. *(Marketplace items added during planning: without it a Member could not reach their own sold, expired or draft items from an earlier city.)*
- **FR-015**: A notification announcing a new Store Offer MUST reach only Members whose current city is one of that offer's cities.
- **FR-016**: A Member MUST be able to redeem a Store Offer only if it is shown to them under FR-009. A Member's own history of past redemptions is not hidden by a swap.

**Swapping**

- **FR-017**: The Profile on both the web and the app MUST have a City section that shows the Member's current city and, when a swap is not available, the date the next swap becomes available.
- **FR-018**: A Member MUST be limited to one city change per calendar month. The count resets on the 1st of every month. The first city selection counts as that month's change.
- **FR-019**: Before applying a swap, the platform MUST show the Member, and the Member MUST confirm: the current city and the new city; that Threads, the Marketplace, Store Offers and new posts will switch to the new city; and that they cannot swap again until the 1st of next month, with the exact date.
- **FR-020**: A swap MUST be applied only after the Member confirms. Cancelling MUST NOT use up the monthly swap.
- **FR-021**: The current city MUST NOT be offered as the target of a swap, and a swap to it MUST be refused without using up the monthly swap.
- **FR-022**: Whether a swap is allowed MUST be decided by the platform at the moment of confirming, not only by what the screen showed earlier. Simultaneous swap attempts by one Member, from any mix of devices and faces, MUST result in exactly one swap.

**Conditions before swapping**

- **FR-023**: A swap MUST be refused while the Member has any active Marketplace record in their current city.
- **FR-024**: When a swap is refused for that reason, the Member MUST be shown the list of their open records and asked to close them first, and each record in the list MUST lead to where it can be closed. The refused attempt MUST NOT use up the monthly swap.

**Merchants**

- **FR-025**: A Merchant organisation MUST have two kinds of authority, Owner and Manager; an account with the platform's existing third role, Staff, has Manager authority and is covered by every Manager rule below. The one-city and monthly-swap rules apply to Members only; Merchant accounts have no current city and are not limited to one.
- **FR-026**: An Owner MUST be able to request cities for the organisation, one or several in a single action. Each requested city MUST be pending until a Super Admin authorises or declines it, and the Owner MUST be able to see the status of every request. Asking for a city that is already pending or authorised MUST NOT create a duplicate or fail the other cities in the same action: it is reported as already requested, so sending the same selection twice is harmless.
- **FR-027**: A Super Admin MUST be able to see pending city requests and authorise or decline each one. Every decision MUST be recorded with who decided and when.
- **FR-028**: An offer MUST be creatable only for cities that are authorised for its organisation. Pending, declined and never-requested cities MUST NOT receive offers, and this MUST hold even if a screen is bypassed.
- **FR-029**: An organisation MUST be able to post offers to more than one authorised city. Each offer MUST be labelled with all the cities it covers.
- **FR-030**: Staff-facing lists of threads, Marketplace items and Store Offers MUST show each item's city. Merchant, partner and staff accounts are not limited to one city when viewing and MUST be able to narrow lists by city.

**Managers**

- **FR-031**: An Owner MUST be able to assign authorised cities of the organisation to each Manager (and Staff account), and to change or remove those assignments. Only the organisation's authorised cities can be assigned.
- **FR-032**: A Manager (and a Staff account) MUST be able to create and edit offers in the cities assigned to them and MUST be refused for any other city, even if the screen is bypassed. An Owner can create and edit offers in all of the organisation's authorised cities.

**Removing a city**

- **FR-033**: An authorised city MUST NOT be removable, by a Super Admin or by an Owner, while the organisation has an active offer in it. The refusal MUST name the active offers that hold it.
- **FR-034**: A city MUST be removable once every offer in it is inactive. Removing it MUST also end every Manager assignment for that city.

**Both faces, language and history**

- **FR-035**: The web application and the mobile application MUST apply the same rules and show the same facts (the same cities, dates and messages for the same situation). The rules MUST be enforced by the platform itself, not only by the screens, so that no screen, app or tool can get around them.
- **FR-036**: All new interface text MUST be available in both German and English, and dates MUST be shown in the Member's language and date format. City names are shown as listed in the catalogue in both languages.
- **FR-037**: Every city selection and swap MUST be recorded (which Member, from which city, to which city, when) and kept, so support can answer where a Member was on any date.

**Launch**

- **FR-038**: The city model MUST launch from a clean state: no migration of existing Members, posts, Marketplace items or offers is required. Demonstration and test data MUST be updated so every demonstration Member has a city and every demonstration post, item and offer carries one.

### Key Entities

- **City**: One of the 250 catalogue entries. Has a name, a country and a region. Fixed for this feature.
- **Member's City Subscription**: A Member's single current city, and when it was last chosen or changed. From that moment the next available swap date follows (the 1st of the next calendar month).
- **City Change**: One recorded selection or swap by a Member: the Member, the previous city (none for a first selection), the new city, and when. Kept as history.
- **City Label**: The city attached to a thread or Marketplace item (exactly one) or to a Store Offer (one or more) when it is posted. Never changes for a thread or Marketplace item.
- **Open Marketplace Record**: A Member's Marketplace item that is live (published) and not closed. Blocks a swap.
- **Merchant City Authorisation**: An organisation's standing with a city: pending, authorised or declined, with who requested it, who decided it, and when.
- **Manager City Assignment**: The link between a Manager (or Staff account) and an authorised city of their organisation, granting the right to create and edit offers there.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of Members reach a member area only after they have a city. A new Member can find and choose their city in under 30 seconds.
- **SC-002**: In a test population spread over at least three cities, zero items from outside a Member's current city appear anywhere that Member can look (lists, search, profile pages, notifications, direct links), checked on both the web and the app.
- **SC-003**: 100% of new threads and Marketplace items carry the poster's city at the moment of posting, and none changes its label after the poster swaps.
- **SC-004**: A Member can complete a swap from Profile in under one minute, and in 100% of swaps the confirmation shows the exact date the next swap opens.
- **SC-005**: With ten simultaneous swap attempts by one Member across devices, exactly one swap is applied.
- **SC-006**: 100% of swap attempts by a Member with an active Marketplace record are refused, the refusal lists every open record, and closing them lets the next attempt through without waiting for a new month.
- **SC-007**: In testing, zero offers can be created in a city that is not authorised for the organisation, zero Manager edits succeed outside the Manager's assigned cities, and zero authorised cities with active offers can be removed.
- **SC-008**: The same scripted scenarios give the same outcomes and the same dates on the web and the app.
- **SC-009**: Threads, Marketplace and Store Offers lists load for a Member no more than 10% slower than they do today, with the full catalogue and a realistic volume of content.
- **SC-010**: For 100% of Members, support can state from the recorded history which city the Member chose and when, and when they swapped.
- **SC-011**: After launch, 100% of the demonstration Members have a city, and 100% of the demonstration threads, Marketplace items and offers carry one, so a demonstration of the platform never shows an unlabelled item.

## Assumptions

- **Source of the rules.** `City_Subscription_Business_Logic_v3.pdf` (repo root, untracked) is the authority for the rules, and the 250 cities are the catalogue. This spec keeps the PDF's terms: a "Marketplace record" is a Member's Marketplace item, and a "Store Offer" is what the platform already calls an offer (the club Offers list).
- **Spec number.** The number 050 is used because "feature 049" is already used in the commit history and CLAUDE.md for the password show/hide fix, even though that work has no spec folder. Renaming this folder is harmless.
- **The catalogue is fixed.** No role can add, rename or retire a city in this feature, and there is no screen for it. City names are shown as listed in both languages; translated city names are out of scope.
- **The monthly boundary uses one clock: UTC (confirmed with the owner, 2026-12-10).** "Calendar month" and "the 1st" mean the 1st in UTC, so a Member sees the same date on every device. A Member in a far-east time zone may therefore see a swap open a few hours after the local 1st. A different reference clock would be a small change if the owner ever prefers it.
- **Where the city step sits.** City selection comes after the existing onboarding gates (approval, then profiling) and before the first member screen. Those gates are unchanged. Members who sign in with no city, whether new or created later by any route, are caught by the same rule.
- **Profiling's club-city list is separate and unchanged.** Onboarding already uses a list of seven designated club cities (the emirates) to match non-German applicants. It is a different concept from the catalogue and is not touched here, and the Member's current city is not derived from, or checked against, anything in the Member's profile.
- **"Active" Marketplace record means published and live.** Drafts, sold, filled, withdrawn, expired and staff-disabled items are not active and do not block a swap.
- **Threads stay immutable (confirmed with the owner, 2026-12-10).** The PDF says a Member can still "view, edit and delete" their threads in a previous city. The platform deliberately never edits a thread, by anyone, and this feature keeps that: Members keep view and delete, and no edit is added. Editable threads, if the owner wants them later, are a separate feature that reverses a deliberate rule.
- **The third organisation role is treated as a Manager (decided with the owner, 2026-12-10).** The PDF names two Merchant roles, Owner and Manager. Organisations also have a third role today (Staff) which the PDF does not mention. A Staff account keeps the ability to create and edit offers, but like a Manager only in the cities the Owner assigns to it. Until an Owner assigns it a city it can author nothing, which narrows what it can do today the moment this feature launches.
- **Owners can author offers in all of their organisation's authorised cities,** and Managers (and Staff) can see all of their organisation's offers but change only those whose every city is assigned to them.
- **Owner and Manager accounts are not created by this feature.** Today they exist only because the seed or support created them; there is no screen or request for adding one. This feature lets an Owner assign cities to Managers and Staff accounts that already exist. Adding or removing people is a separate feature.
- **Non-Member accounts are not city-limited.** Merchants, partners and staff see content from every city, with city labels and a city filter. Staff moderation is not limited by city. The Super Admin decisions on city requests happen in the staff console, which is web only; Merchant offer work is on both web and app.
- **Public pages are not city-specific.** The public site, the landing pages and the public Marketplace summary are unchanged by this feature.
- **Conversations are unaffected by a swap.** Messages a Member already has stay with them, including about items that have since closed.
- **Launch data.** The PDF says the platform has no live data, so the data can be cleared and no existing Member needs migrating. That is a destructive one-off step. It is a statement of fact from the owner, not something to rely on silently: the plan must confirm which environment is cleared and that it holds no live data before anything is removed. *(Resolved in planning: no step in this feature deletes anything. Content created before launch simply has no city and is shown to no Member; see plan.md and research.md R13.)*
- **Launch order (decided with the owner, 2026-12-10).** The new version of the mobile app is released and available in both app stores before the city step is switched on for Members. No minimum-app-version check is added by this feature; people on an older build see the failure described in Edge Cases until they update.
- **Dependencies on what exists today:** the onboarding gates, Threads, the Marketplace (including drafts, publishing and closing), Store Offers and their merchant stores, Merchant organisation roles, offer announcements to Members' phones, redemptions, and the Profile on both faces.
- **Out of scope:** moving existing content between cities; letting a Member look at another city's content (a "travel" view); city-specific pricing or fees; managing the catalogue; translated city names; changing the one-swap-per-month limit; city limits for Merchants; any change to Threads editing.
