---

description: "Task list for feature 048 — branded HTML emails for every automatic mail"
---

# Tasks: Branded HTML Emails

**Input**: A reference HTML email (the "letter request received" mail of the German Industry Club) to be used as the template for **every automatic email this application sends**, with the club's `gwc-logo-header.png` as the logo.

**Prerequisites**: none. There is no spec.md or plan.md; the context below replaces them. The server needs no database change.

**Tests**: not requested. T017–T018 are small checks recommended because the mails put user-supplied text (names, a denial reason, message bodies, listing titles) into HTML, which is an injection risk; skip them only if you accept that.

## Context the tasks rely on

- **Every automatic mail is rendered in one place**: `renderMail(template, variables, { origin })` in `server/src/integrations/mail-templates.ts`. It returns `{ subject, text }` and nothing else, so today every mail is **plain text, German first and then English**. `createMailClient().send()` in `server/src/integrations/mail.ts` calls it and hands `subject` and `text` to nodemailer. No mail is built anywhere else.
- **The seven templates** (the complete list; `renderMail` throws on any other key): `onboarding.email-code`, `auth.password-reset`, `onboarding.address-in-use`, `onboarding.approved`, `onboarding.thank-you`, `onboarding.denied`, `messaging.new-message`. They are queued through `app.enqueueMail` (`server/src/decorators/mail.ts`, outbox table `mail_outbox`) except `onboarding.email-code`, which `app.sendMailInstantly` sends inside the request; the messaging mail is queued by `server/src/modules/messaging/application/notify-mail.ts`. All of them end in `createMailClient().send()`, so changing `renderMail` and `send` changes them all. Do not touch the outbox, the schedule or the instant-send rules.
- **Origin**: `origin` is `CANONICAL_ORIGIN`, already passed to `renderMail` for links. Every link and the logo in a mail must be built from it.
- **Brand tokens** (from `client/src/styles/theme.css`): navy `#0a2457`, gold `#d49626`, gold text on light `#9a6106`, ink `#171b20`, muted text `#626a73`, hairline `#d9dee4`, ground `#f7f8fa`, gold tint `#fff7e4`. Use these instead of the reference's orange (`#C8541A`, `#D9B144`, `#FBE3CF`), which is the other club's colour.
- **The logo** is `expo-client/german-world-club/assets/gwc-logo-header.png` (296 × 194, transparent background, dark lettering). Like the reference, it needs a white tile in dark mode. Public images of the site live in `client/public/` and are served at the site root (`/gwc-logo.png` is one).
- **Reference template, how to read it**: it is table-based with inline styles plus one `<style>` block for dark mode (`.bg-page`, `.card`, `.text-body`, `.text-muted`, `.text-accent`, `.divider`, `.notice`, `.logo-tile`, with `@media (prefers-color-scheme: dark)` and the Outlook `[data-ogsb]`/`[data-ogsc]` variants). **It contains shell-escape damage: every `!important` is written `\!important`. Write `!important`.** Its `<meta name="apple-mobile-web-app-*">`, `theme-color` and `mobile-web-app-capable` tags belong to web pages, not emails; leave them out. Its `{{PLACEHOLDER}}` markers are replaced by real values from `variables`.
- **Rules that apply** (`CLAUDE.md`): mail text is German then English; every mail carries `Auto-Submitted` headers (keep them); a token, code or reset link is never logged; the one-time email code is never queued.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 = layout and the two security mails, US2 = the other five mails, US3 = preview and verification
- Paths are repository-relative.

---

## Phase 1: Setup

- [X] T001 Create a working branch from `main`: `git checkout main && git checkout -b 048-branded-emails`.
- [X] T002 [P] Copy `expo-client/german-world-club/assets/gwc-logo-header.png` to `client/public/gwc-logo-header.png` (byte-identical, `cmp` to check). Then find how the server serves `/gwc-logo.png` (`grep -rn "gwc-logo.png" server/src client/index.html`) and confirm `/gwc-logo-header.png` is served the same way, with `image/png` and a long-lived cache, with no query string needed. If the server holds an explicit allow-list of public files, or a canonical-origin rule that rewrites unknown public paths, add this file to it. The mail will point at `${origin}/gwc-logo-header.png`, so it must be public: an email client never sends a cookie.

---

## Phase 2: Foundational (blocks both stories)

**Purpose**: One layout, one content model, and the plumbing that sends HTML next to the text.

- [X] T003 Create `server/src/integrations/mail-layout.ts` exporting `escapeHtml(value: unknown): string` (escapes `& < > " '`, and turns `undefined`/`null` into `''`) and `renderEmailHtml(input): string`. `input` is `{ origin: string; title: string; heading: string; sections: Array<{ lang: 'de' | 'en'; blocks: MailBlock[] }> }`, with `MailBlock` defined in the same file as: `{ kind: 'p'; text: string }` | `{ kind: 'code'; label?: string; value: string }` | `{ kind: 'button'; label: string; href: string }` | `{ kind: 'link'; href: string }` (the URL shown as text, for a client that hides buttons) | `{ kind: 'rows'; rows: Array<[label: string, value: string]> }` | `{ kind: 'quote'; lines: Array<{ who: string; text: string }> }`. Every string in a block is escaped by the layout, never by the caller; `href` must start with the `origin` or the call throws (a mail never links anywhere else). The function returns the full HTML document built from the reference template with these changes: (a) `<html lang="de">`, `<title>` is `input.title`; (b) only these `<meta>` tags: charset, `http-equiv="Content-Type"`, `X-UA-Compatible`, `viewport`, `x-apple-disable-message-reformatting`, `format-detection`, `color-scheme` and `supported-color-schemes`; (c) every `!important` written correctly; (d) header row: logo `<img src="${origin}/gwc-logo-header.png" alt="German World Club" width="140" height="92" class="logo-tile">` linking to `${origin}`, and at the right a link "Zur Web-App / Web application →" to `${origin}/konsole`; (e) a navy (`#0a2457`) heading band with eyebrow "German World Club" in `#9aa3ad` and `input.heading` in white; (f) the white card with one section per language, German first, separated by a `divider` row that carries a small label ("Deutsch" / "English") and a hairline; (g) accent text in `#9a6106` on light and `#e0b04c` in dark mode, the code block in `#9a6106`/`#e0b04c` at 28 px with letter-spacing, the `rows` table styled like the reference's details table, the `notice` class for the `quote` block on a `#fff7e4` background (`#2a2621` in dark mode); (h) a footer "© {current year} German World Club" and one line saying replies are not read. Dark mode follows the reference: the same classes and the same `@media (prefers-color-scheme: dark)` and `[data-ogsb]`/`[data-ogsc]` rules with the brand colours: page `#121417`, card `#1d2126`, text `#e4e6e9`, muted `#a2a8b0`, divider `#343a42`, and the logo tile `#ffffff`. Inline styles on every element as in the reference, because many clients drop `<style>`. No script, no external font, no image except the logo, no tracking pixel.
- [X] T004 In `server/src/integrations/mail-templates.ts`, change the return type to `{ subject: string; text: string; html: string }` and add the content model: a template builds `{ subject, heading, de: MailBlock[], en: MailBlock[] }` (import `MailBlock` from `./mail-layout.ts`), and a single function finishes it into `text` and `html`: `html = renderEmailHtml({ origin, title: subject, heading, sections: [{ lang: 'de', blocks: de }, { lang: 'en', blocks: en }] })`, and `text` is made from the **same blocks** by a `blocksToText(blocks)` helper (a `p` is its text; a `code` is the value on its own line indented four spaces, as the plain-text mails do today; a `button` is its `href` on its own line; a `rows` block is `label: value` lines; a `quote` is `who:\ntext` pairs) joined with blank lines and then `both(de, en)` as today. One source for both bodies means the HTML and the text cannot disagree. The greeting helper and the `CODE_MINUTES` / `RESET_MINUTES` constants stay. (Done differently: all seven templates were converted in one pass, so no `legacy` wrapper was needed.)
- [X] T005 In `server/src/integrations/mail.ts`, destructure `html` from `renderMail(...)` and pass it to `transporter().sendMail({ from, to, subject, text, html, messageId, headers })` (nodemailer then sends `multipart/alternative`, text and HTML). Keep the `Auto-Submitted` and `X-Auto-Response-Suppress` headers and the message id exactly as they are. Update the class comment's "Plain text only" statement in `mail-templates.ts` (its file header) to say each mail is sent as text and HTML built from one source.

**Checkpoint**: `renderMail` returns `html` for every template (through `legacy`), and `send` delivers it.

---

## Phase 3: User Story 1 — The two mails that carry a code or a link, branded (Priority: P1) 🎯 MVP

**Goal**: The email confirmation code and the password-reset mail use the branded layout with the code and the button prominent.

**Independent Test**: Render both templates (T014's preview) and open the HTML in a browser and in dark mode: the logo, the navy band, the large code, and the reset button all show; the plain-text part is unchanged in wording.

- [X] T006 [US1] Convert `onboarding.email-code` in `server/src/integrations/mail-templates.ts` to the content model. Subject unchanged. Heading `Ihr Bestätigungscode / Your confirmation code`. German blocks: `p` `${greeting(name, true)}`; `p` "Ihr Code zur Bestätigung Ihrer E-Mail-Adresse lautet:"; `code` with `label: 'Code'` and the value; `p` "Er ist {CODE_MINUTES} Minuten gültig. Falls Sie keinen Code angefordert haben, können Sie diese Nachricht ignorieren." English blocks: the same in the existing English wording. The closing "German World Club" line moves into the layout's footer, so it is not a block.
- [X] T007 [US1] Convert `auth.password-reset` the same way. Heading `Passwort zurücksetzen / Reset your password`. Blocks per language: `p` greeting ("Hallo," / "Hello,"), `p` the existing sentence introducing the link, a `button` (label "Neues Passwort festlegen" / "Set a new password") whose `href` is the existing `link` (`${origin}/konsole/passwort?token=${encodeURIComponent(token)}`), a `link` block with the same href for clients that hide buttons, then `p` with the validity (`RESET_MINUTES`), the "works once" and "every signed-in session is ended" sentences and the "ignore this message" sentence from today's text. The token must be URL-encoded exactly as now and must never appear anywhere but inside that href.
- [X] T008 [US1] Check the plain-text bodies of these two mails still contain every phrase the existing tests assert (`server/tests/ops/mail-smtp.test.ts`: the code in subject and body, `Hallo Anna`, `Hello Anna`, and `${origin}/konsole/passwort?token=tok%20en%2F1`). If `blocksToText` changed one, fix the helper in `mail-templates.ts`, not the test.

**Checkpoint**: US1 complete. Ship it alone if needed.

---

## Phase 4: User Story 2 — Every other automatic mail, branded (Priority: P2)

**Goal**: The remaining five templates use the same layout, and the temporary `legacy` wrapper is gone.

**Independent Test**: Render all seven templates: none uses `legacy`, each has the logo, German then English, and the footer.

- [X] T009 [P] [US2] Convert `onboarding.thank-you` in `server/src/integrations/mail-templates.ts`: heading `Vielen Dank für Ihren Antrag / Thank you for your application`; blocks: `p` greeting, `p` the existing "vielen Dank … bis zu 48 Stunden … informieren wir Sie per E-Mail" sentences (English likewise), and a `rows` block `["Status", "In Prüfung" / "Under review"]` and `["Dauer", "bis zu 48 Stunden" / "Up to 48 hours"]`. Keep "48" in both languages (an existing test asserts `48 Stunden` and `48 hours`).
- [X] T010 [P] [US2] Convert `onboarding.approved`: heading `Willkommen im German World Club / Welcome to the German World Club`; blocks: greeting, `p` "Ihre Mitgliedschaft wurde bestätigt. Sie können sich jetzt in der App und unter {origin}/konsole anmelden." split into the sentence and a `button` ("Jetzt anmelden" / "Sign in now") to `${origin}/konsole`, and the `link` block.
- [X] T011 [P] [US2] Convert `onboarding.denied`: heading `Ihr Mitgliedsantrag / Your membership application`; blocks: greeting, `p` "Ihr Mitgliedsantrag wurde leider nicht angenommen." and, only when `reason` is non-empty, a `quote` block `[{ who: 'Begründung' / 'Reason', text: reason }]`. The reason is staff-written free text: it reaches the HTML only through the layout's escaping.
- [X] T012 [P] [US2] Convert `onboarding.address-in-use`: heading `Registrierung mit Ihrer E-Mail-Adresse / Registration with your email address`; blocks: `p` greeting ("Hallo," / "Hello,"), the three existing paragraphs as `p` blocks, and a `button` ("Zur Anmeldung" / "Sign in") to `${origin}/konsole/anmelden`. Do not add anything that confirms more than the existing text does: the mail exists so the page's answer never reveals whether an address has an account.
- [X] T013 [US2] Convert `messaging.new-message`: heading `Neue Nachricht / New message` (the existing subject, with the count and the listing title, is unchanged). Blocks: greeting (`variables.recipientName`), the existing "Sie haben … zu Ihrer Unterhaltung über „{title}“" sentence, a `quote` block with one line per quoted message (`who` = sender name, `text` = body, as `lines` already builds them) and the "… und N weitere." line as a `p` when `count > quoted.length`, then a `button` ("Zur Unterhaltung" / "Open the conversation") to the existing conversation link, the `link` block, and the "Antworten auf diese E-Mail werden nicht gelesen" paragraph. Names and bodies are member-written: they reach the HTML only through the layout's escaping. Never add an email address or phone number to this mail.
- [X] T014 [US2] Remove the `legacy` helper from `server/src/integrations/mail-templates.ts` and confirm the `switch` has no `{ subject, text }` result left: `grep -n "legacy\|text:" server/src/integrations/mail-templates.ts` finds only the final assembly.

**Checkpoint**: all seven mails are branded.

---

## Phase 5: User Story 3 — See them and prove them (Priority: P3)

**Goal**: A developer can look at every mail in a browser, and the injection and branding rules are checked.

**Independent Test**: Run the preview script, open the seven files, toggle the system to dark mode; run the two small checks.

- [X] T015 [US3] Add `server/src/scripts/mail-preview.ts` and the script `"mail:preview": "node src/scripts/mail-preview.ts"` in `server/package.json`. It refuses unless `NODE_ENV` is `development` (the same bargain `seed:demo` makes: it prints sample content). For each of the seven template keys it renders with fixed sample variables (code `482913`, token `sample-token`, name `Anna`, a reason containing `<b>bold</b>`, two quoted messages, `count` 3) and `origin` from `CANONICAL_ORIGIN` or `http://localhost:3000`, and writes `server/tmp/mail-preview/<template>.html` plus an `index.html` listing them. Add `server/tmp/` to `.gitignore` if it is not already ignored. The logo `<img>` points at the origin, so for a local look also print the line "run the client dev server or serve client/public for the logo".
- [ ] T016 [US3] **(Partly done: previews rendered and one checked in light mode in headless Chrome, the logo broken only because no origin served it. Dark mode, a real mailbox, Gmail/Apple Mail/Outlook are not checked.)** Run `npm run -w server mail:preview`, open all seven files in a browser in light and dark mode, and record the result in `specs/048-branded-emails/verification.md` (create it, dated): the logo shows (or is a broken image only because the origin is not serving it), the German and English sections are both there, the code and the buttons are legible in both modes, the white logo tile appears in dark mode, and a bold tag in the denial reason is shown as text. Then send one real mail to a mailbox you own through the dev SMTP and check it in Gmail's and Apple Mail's dark mode, and in Outlook if available; note any client that drops the dark styles. (Real delivery needs `SMTP_HOST`; in development without it, mail is only logged, which is by design.)
- [X] T017 [P] [US3] In `server/tests/ops/mail-smtp.test.ts`, extend the `sentMessage` helper's type with `html: string`, and add cases: (a) for each of the seven templates `renderMail(...).html` contains `${origin}/gwc-logo-header.png`, `prefers-color-scheme: dark`, and a German and an English section, and does **not** contain `german-industry-club`, `\!important` or `#C8541A`; (b) a name or reason of `<script>alert(1)</script>` appears as `&lt;script&gt;alert(1)&lt;/script&gt;` and never raw, in `onboarding.denied`, `messaging.new-message` (a message body) and `onboarding.email-code` (the name); (c) a counter-assertion: `renderEmailHtml` called with a `button` whose `href` does not start with the origin throws, so the test cannot pass against a layout that links anywhere.
- [X] T018 [P] [US3] In the same file, update "has text for every template the server queues" so its template list includes `onboarding.thank-you` and `messaging.new-message` (with `{ listingTitle: 'T', conversationId: 'c', count: 1, messages: [] }`), and assert that the **text** part of every template still contains `German World Club`. Run `npm run -w server test -- tests/ops/mail-smtp.test.ts tests/onboarding/thank-you-mail.test.ts`; both files must pass (SQL suites skip without a database).

**Checkpoint**: US3 complete.

---

## Phase 6: Polish

- [X] T019 [P] Add a short rule to `CLAUDE.md`, next to the entries on mail (the outbox and the email code): every automatic mail is one content model rendered to both text and branded HTML (`server/src/integrations/mail-layout.ts`); user-written text reaches the HTML only through the layout's escaping and every link starts with `CANONICAL_ORIGIN`; the logo is a public file at `/gwc-logo-header.png`; a new template must be added to `renderMail` and to the template list in `tests/ops/mail-smtp.test.ts`.
- [X] T020 Run `npx tsc --noEmit` in `server/` and confirm no new error in `integrations/mail*.ts` or `scripts/mail-preview.ts` (the file already has older errors elsewhere), then `git status` to confirm the logo copy, the layout, the templates, the script and the docs are the only changes.

---

## Dependencies and execution order

- T001 first; T002 in parallel with it.
- **Phase 2**: T003 → T004 → T005 in that order (T004 imports T003's types, T005 reads T004's return value).
- **US1** (T006–T008) needs Phase 2. T006 and T007 edit the same file, so do them in order; T008 last.
- **US2** (T009–T013) needs Phase 2 and edits the same file as US1. The five are independent in content but share `mail-templates.ts`, so they are marked [P] only for different people on separate branches; one person does them in order. T014 needs T006–T013.
- **US3**: T015 needs Phase 2; T016 needs T015 and the stories you ship; T017–T018 need T014.
- **Polish** last.

```
T001,T002 → T003 → T004 → T005 ─┬─ T006 → T007 → T008        (US1, MVP)
                                └─ T009…T013 → T014           (US2)
                                       T015 → T016 ; T017,T018 (US3)  → T019, T020
```

## Parallel example

```text
At the start: T001 (branch) and T002 (logo file in client/public).
Late, on different files: T015 (server/src/scripts/mail-preview.ts), T017 and T018 (server/tests/ops/mail-smtp.test.ts), T019 (CLAUDE.md).
```

## Implementation strategy

1. **MVP = Phases 1–2 and US1 (T001–T008)**: the layout, the logo, and the two mails that carry a code or a link. Every other mail keeps working through `legacy`, now with the branded frame.
2. **US2** finishes the other five and removes `legacy`.
3. **US3** is how you see it and how you know the user text is safe. Run T016 on a real mailbox before shipping: dark mode and Outlook are where email layouts break, and nothing in this repo can test them.

## Notes

- Total: **20 tasks**. Setup 2, Foundational 3, US1 3, US2 6, US3 4, Polish 2.
- The reference mail's German Industry Club branding (name, colours, `german-industry-club.com`, `gic-logo-transparent.png`) is replaced everywhere; its "letter of recommendation" copy is not used, it only supplied the layout.
- Every mail stays German first, then English, in one message, as the club does today.
- Replies are still not read, and the `Auto-Submitted` headers stay.
- Open question: the logo is a remote image. Many clients block remote images until the reader allows them, so the mail must read fine without it (the heading band carries the club's name in text, and the logo has an `alt`).

## Amendment: embedded logo and the app's colours

The logo is no longer a public URL (`client/public/gwc-logo-header.png`, T002, was removed). It is the base64 PNG in `server/src/integrations/mail-logo.ts`, attached to each sent mail as an inline `cid:gwc-logo` image by `mail.ts`; `npm run -w server mail:preview` embeds it as a `data:` URI instead. The palette is the Expo app's (`Colors` in `expo-client/german-world-club/src/constants/theme.ts`), not the web console's.
