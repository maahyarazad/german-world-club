import { PROBLEMS } from '@gwc/contracts/errors'
import type { ProblemResponse } from '@gwc/contracts/errors'
import { DEFAULT_LOCALE } from '../i18n/locales'
import type { Locale } from '../i18n/locales'

/**
 * RFC 9457 problems, rendered.
 *
 * Every lookup is keyed on `type`. `detail` is specific to one occurrence and
 * may change between releases; branching on it is how a client ends up parsing
 * English prose to decide what to do. Because the keys come from the shared
 * PROBLEMS object, a typo here is a missing property rather than a silent
 * mis-branch (Constitution Principle I, FR-018).
 */

/**
 * Whether retrying can possibly succeed.
 *
 * This is the distinction FR-019 exists for. A 429 is a transport limit: wait
 * and the same request works. A quota is a business limit: nothing changes
 * until state does, so offering a retry sends the user in a circle. The server
 * already separates them (429 vs 422); the console must not flatten them back
 * together.
 */
export const RETRY = Object.freeze({
  NEVER: 'never',
  AFTER_WAIT: 'after-wait',
  IMMEDIATE: 'immediate',
  REAUTHENTICATE: 'reauthenticate',
} as const)

/** What the console may offer the user in response to a refusal. */
export type RetryPolicy = (typeof RETRY)[keyof typeof RETRY]

/** One locale's rendering of a problem. */
type Copy = { title: string; body: string }

/** A registered problem: its identity, its policy, and its copy per locale. */
type Entry = {
  type: string
  status: number
  retry: RetryPolicy
  staleCapabilities?: boolean
  copy: Record<Locale, Copy>
}

/** What `register` is given: both locales' copy plus the locale-independent policy. */
type Registration = { de: Copy; en: Copy; retry: RetryPolicy; staleCapabilities?: boolean }

/**
 * Copy per locale, keyed on problem `type`.
 *
 * The keying is what makes a second language free here: the server sends
 * English `detail` strings the console never renders, so English is a second
 * copy table against the same keys rather than a change to any response. That
 * is the payoff of "clients branch on `type`, never on `detail`".
 */
const byType = new Map<string, Entry>()

function register(problem: { type: string; status: number }, { de, en, ...shared }: Registration): void {
  byType.set(problem.type, {
    ...shared,
    type: problem.type,
    status: problem.status,
    copy: { de, en },
  })
}

// --- Authentication ---------------------------------------------------------

register(PROBLEMS.UNAUTHENTICATED, {
  de: { title: 'Anmeldung erforderlich', body: 'Bitte melden Sie sich an, um fortzufahren.' },
  en: { title: 'Sign-in required', body: 'Please sign in to continue.' },
  retry: RETRY.REAUTHENTICATE,
})

register(PROBLEMS.INVALID_CREDENTIALS, {
  de: { title: 'Anmeldung fehlgeschlagen', body: 'E-Mail-Adresse oder Passwort ist nicht korrekt.' },
  en: { title: 'Sign-in failed', body: 'That email address or password is not correct.' },
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.SESSION_REVOKED, {
  de: { title: 'Sitzung beendet', body: 'Diese Sitzung wurde beendet, weil das Konto an einem anderen Gerät angemeldet wurde.' },
  en: { title: 'Session ended', body: 'This session ended because the account signed in on another device.' },
  // At most one session per account is active, so this is the expected
  // outcome of signing in elsewhere — not an error the user caused.
  retry: RETRY.REAUTHENTICATE,
})

register(PROBLEMS.INVALID_REFRESH_TOKEN, {
  de: { title: 'Sitzung abgelaufen', body: 'Bitte melden Sie sich erneut an.' },
  en: { title: 'Session expired', body: 'Please sign in again.' },
  retry: RETRY.REAUTHENTICATE,
})

register(PROBLEMS.INVALID_RESET_TOKEN, {
  de: { title: 'Link nicht mehr gültig', body: 'Dieser Link kann nicht mehr verwendet werden. Bitte fordern Sie einen neuen an.' },
  en: { title: 'Link no longer valid', body: 'This link can no longer be used. Please request a new one.' },
  // Deliberately does not say WHY. The server does not distinguish "expired"
  // from "already used" from "never existed", because doing so would tell an
  // attacker which reset tokens have existed.
  // NOT reauthenticate: sending someone who cannot remember their password
  // back to sign-in is a loop. A new link is the only thing that helps.
  retry: RETRY.NEVER,
})

// --- Account state ----------------------------------------------------------
//
// The server states the remedy in each of these. The console shows it and does
// not invent one of its own.

register(PROBLEMS.ACCOUNT_LOCKED, {
  de: { title: 'Konto gesperrt', body: 'Dieses Konto ist gesperrt. Bitte wenden Sie sich an den Support.' },
  en: { title: 'Account locked', body: 'This account is locked. Please contact support.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.ACCOUNT_INACTIVE, {
  de: { title: 'Konto inaktiv', body: 'Dieses Konto ist inaktiv. Setzen Sie Ihr Passwort zurück, um es zu reaktivieren.' },
  en: { title: 'Account inactive', body: 'This account is inactive. Reset your password to reactivate it.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.MEMBERSHIP_ENDED, {
  de: { title: 'Mitgliedschaft beendet', body: 'Diese Mitgliedschaft ist beendet.' },
  en: { title: 'Membership ended', body: 'This membership has ended.' },
  retry: RETRY.NEVER,
})

// --- Onboarding (feature 009) ------------------------------------------------
//
// The account exists and the credential is valid; what stands in the way is a
// step of the application. None of them is solved by signing in again, so none
// is REAUTHENTICATE — the capability layer routes these to the application
// screen instead of the sign-in screen.

register(PROBLEMS.APPROVAL_PENDING, {
  de: { title: 'Freigabe ausstehend', body: 'Ihr Mitgliedsantrag wird noch vom GWC-Team geprüft.' },
  en: { title: 'Approval pending', body: 'Your membership application is still being reviewed by the GWC team.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.PROFILE_INCOMPLETE, {
  de: { title: 'E-Mail-Adresse nicht bestätigt', body: 'Bitte bestätigen Sie zuerst Ihre E-Mail-Adresse.' },
  en: { title: 'Email address not confirmed', body: 'Please confirm your email address first.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.APPLICATION_DENIED, {
  de: { title: 'Antrag nicht angenommen', body: 'Ihr Mitgliedsantrag wurde nicht angenommen.' },
  en: { title: 'Application not approved', body: 'Your membership application was not approved.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.INVALID_OTP, {
  de: { title: 'Code nicht korrekt', body: 'Der eingegebene Code stimmt nicht. Bitte prüfen Sie ihn.' },
  en: { title: 'Incorrect code', body: 'That code is not correct. Please check it.' },
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.OTP_EXPIRED, {
  de: { title: 'Code abgelaufen', body: 'Dieser Code ist abgelaufen. Bitte fordern Sie einen neuen an.' },
  en: { title: 'Code expired', body: 'This code has expired. Please request a new one.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.OTP_ATTEMPTS_EXCEEDED, {
  de: { title: 'Zu viele Versuche', body: 'Dieser Code ist gesperrt. Bitte fordern Sie einen neuen an.' },
  en: { title: 'Too many attempts', body: 'This code is locked. Please request a new one.' },
  // Not AFTER_WAIT: waiting does not unlock the challenge; a new code does.
  retry: RETRY.NEVER,
})

// --- Authorization ----------------------------------------------------------

register(PROBLEMS.INSUFFICIENT_PERMISSION, {
  de: { title: 'Keine Berechtigung', body: 'Sie haben keine Berechtigung für diesen Bereich.' },
  en: { title: 'No permission', body: 'You do not have permission for this area.' },
  // Deliberately identical wording whether the record is missing or simply not
  // theirs. An authorization refusal must not reveal whether the resource
  // exists (FR-007), and the server does not distinguish the two either.
  retry: RETRY.NEVER,
  staleCapabilities: true,
})

register(PROBLEMS.PERMISSION_REQUIRED, {
  de: { title: 'Berechtigung erforderlich', body: 'Für diese Aktion fehlt Ihnen die erforderliche Berechtigung.' },
  en: { title: 'Permission required', body: 'You lack the permission this action requires.' },
  retry: RETRY.NEVER,
  staleCapabilities: true,
})

register(PROBLEMS.CSRF_TOKEN_INVALID, {
  de: { title: 'Sicherheitsprüfung fehlgeschlagen', body: 'Bitte laden Sie die Seite neu und versuchen Sie es erneut.' },
  en: { title: 'Security check failed', body: 'Please reload the page and try again.' },
  // api.js retries once with a fresh token before this is ever shown, so
  // reaching this copy means the second attempt failed too.
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.CANNOT_MANAGE_ADMIN, {
  de: { title: 'Nicht möglich', body: 'Dieses Administratorkonto kann nicht von Ihnen verwaltet werden.' },
  en: { title: 'Not possible', body: 'This administrator account cannot be managed by you.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CANNOT_CHANGE_SELF, {
  de: { title: 'Nicht möglich', body: 'Sie können Ihr eigenes Konto nicht herabstufen oder deaktivieren.' },
  en: { title: 'Not possible', body: 'You cannot demote or deactivate your own account.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.LAST_SUPERADMIN, {
  de: { title: 'Nicht möglich', body: 'Mindestens ein aktiver Superadmin muss bestehen bleiben.' },
  en: { title: 'Not possible', body: 'At least one active superadmin must remain.' },
  retry: RETRY.NEVER,
})

// --- Resources --------------------------------------------------------------

register(PROBLEMS.NOT_FOUND, {
  de: { title: 'Nicht gefunden', body: 'Der angeforderte Eintrag existiert nicht.' },
  en: { title: 'Not found', body: 'The requested entry does not exist.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CONFLICT, {
  de: { title: 'Konflikt', body: 'Dieser Eintrag wurde zwischenzeitlich geändert. Bitte laden Sie ihn neu.' },
  en: { title: 'Conflict', body: 'This entry changed in the meantime. Please reload it.' },
  retry: RETRY.IMMEDIATE,
})

// --- Push notifications (011) -----------------------------------------------

register(PROBLEMS.PUSH_NO_TEST_RECIPIENTS, {
  de: { title: 'Keine Testnutzer', body: 'Fügen Sie zuerst mindestens einen Testnutzer hinzu, bevor Sie eine Probe senden.' },
  en: { title: 'No test users', body: 'Add at least one test user before sending a rehearsal.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.PUSH_IDEMPOTENCY_CONFLICT, {
  de: { title: 'Bitte erneut senden', body: 'Diese Nachricht wurde geändert, nachdem sie schon einmal gesendet wurde. Senden Sie sie erneut, um sie als neue Nachricht einzureihen.' },
  en: { title: 'Please send again', body: 'This message changed after it was already sent once. Send it again to queue it as a new message.' },
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.GONE, {
  de: { title: 'Nicht mehr verfügbar', body: 'Dieser Eintrag ist nicht mehr verfügbar.' },
  en: { title: 'No longer available', body: 'This entry is no longer available.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.VALIDATION_FAILED, {
  de: { title: 'Eingabe unvollständig', body: 'Bitte prüfen Sie die markierten Felder.' },
  en: { title: 'Incomplete input', body: 'Please check the highlighted fields.' },
  retry: RETRY.IMMEDIATE,
})

// Mapped so a refused number reads as a reason, not the bare server title.
register(PROBLEMS.INVALID_MOBILE, {
  de: { title: 'Mobilnummer ungültig', body: 'Diese Mobilnummer ist nicht gültig. Bitte prüfen Sie Land und Nummer.' },
  en: { title: 'Invalid mobile number', body: 'This mobile number is not valid. Please check the country and the number.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.SMS_DESTINATION_NOT_ALLOWED, {
  de: { title: 'Nummer nicht unterstützt', body: 'An diese Nummer können wir keinen Bestätigungscode senden. Bitte eine andere verwenden.' },
  en: { title: 'Number not supported', body: 'We can’t send a verification code to this number. Please try another.' },
  retry: RETRY.NEVER,
})

// --- Limits -----------------------------------------------------------------

register(PROBLEMS.RATE_LIMITED, {
  de: { title: 'Zu viele Anfragen', body: 'Bitte warten Sie einen Moment und versuchen Sie es erneut.' },
  en: { title: 'Too many requests', body: 'Please wait a moment and try again.' },
  retry: RETRY.AFTER_WAIT,
})

// --- Profiles and threads (feature 010) ---------------------------------------

register(PROBLEMS.HANDLE_REQUIRED, {
  de: { title: 'Benutzername erforderlich', body: 'Wählen Sie einen Benutzernamen, bevor Sie posten.' },
  en: { title: 'Username required', body: 'Choose a username before you post.' },
  // Not a dead end: the composer opens the username dialog on this type, and
  // the same post goes through once one is chosen.
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.HANDLE_CHANGE_TOO_SOON, {
  de: { title: 'Benutzername kürzlich geändert', body: 'Ein Benutzername kann nur alle 30 Tage geändert werden.' },
  en: { title: 'Username changed recently', body: 'A username can only be changed once every 30 days.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.QUOTA_EXCEEDED, {
  de: { title: 'Kontingent erreicht', body: 'Das Kontingent für diesen Vorgang ist erschöpft. Ein erneuter Versuch ändert daran nichts.' },
  en: { title: 'Quota reached', body: 'The quota for this operation is exhausted. Trying again will not change that.' },
  // The whole point of separating this from RATE_LIMITED: retrying cannot
  // help, so the copy must not suggest waiting.
  retry: RETRY.NEVER,
})

// --- City subscription (feature 050) ------------------------------------------
//
// The server sends the facts (a type, and for a few of them extension members with the
// date or the records); every sentence is here. City names are never translated, so none
// of this copy contains one: a screen that wants to name a city does it from its own data.

register(PROBLEMS.CITY_REQUIRED, {
  de: { title: 'Stadt wählen', body: 'Bitte wählen Sie zuerst Ihre Stadt, um fortzufahren.' },
  en: { title: 'Choose your city', body: 'Please choose your city first to continue.' },
  retry: RETRY.NEVER,
  // A request refused this way means the console's picture of the Member is out of date:
  // re-reading it is what moves them to the city step.
  staleCapabilities: true,
})

register(PROBLEMS.CITY_UNKNOWN, {
  de: { title: 'Stadt nicht verfügbar', body: 'Diese Stadt steht nicht zur Auswahl.' },
  en: { title: 'City not available', body: 'That city is not one you can choose.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_UNCHANGED, {
  de: { title: 'Bereits Ihre Stadt', body: 'Das ist bereits Ihre Stadt.' },
  en: { title: 'Already your city', body: 'That is already your city.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_CONFIRMATION_STALE, {
  de: { title: 'Es hat sich etwas geändert', body: 'Bitte prüfen Sie die Angaben und bestätigen Sie erneut.' },
  en: { title: 'Something changed', body: 'Please check the details and confirm again.' },
  // Nothing was applied; the screen redraws from the problem's `current` and asks again.
  retry: RETRY.IMMEDIATE,
})

register(PROBLEMS.CITY_OPEN_RECORDS, {
  de: { title: 'Zuerst offene Inserate schließen', body: 'Ein Stadtwechsel ist nicht möglich, solange Sie aktive Marktplatz-Inserate haben.' },
  en: { title: 'Close your open listings first', body: 'A city change is not possible while you have active Marketplace listings.' },
  // A retry changes nothing until the listings are closed.
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_CHANGE_NOT_AVAILABLE, {
  de: { title: 'Stadtwechsel diesen Monat bereits genutzt', body: 'Sie haben Ihre Stadt in diesem Monat bereits gewechselt.' },
  en: { title: 'City already changed this month', body: 'You have already changed your city this month.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_ALREADY_REQUESTED, {
  de: { title: 'Bereits angefragt', body: 'Diese Stadt ist für Ihre Organisation bereits angefragt oder freigegeben.' },
  en: { title: 'Already requested', body: 'This city is already requested or authorised for your organisation.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_REQUEST_DECIDED, {
  de: { title: 'Bereits entschieden', body: 'Über diese Anfrage wurde bereits entschieden.' },
  en: { title: 'Already decided', body: 'This request has already been decided.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_HAS_ACTIVE_OFFERS, {
  de: { title: 'Aktive Angebote vorhanden', body: 'In dieser Stadt laufen noch aktive Angebote. Beenden Sie diese zuerst.' },
  en: { title: 'Active offers still run here', body: 'Active offers still run in this city. End them first.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_NOT_ASSIGNABLE, {
  de: { title: 'Stadt nicht zuweisbar', body: 'Diese Stadt kann diesem Konto nicht zugewiesen werden.' },
  en: { title: 'City cannot be assigned', body: 'This city cannot be assigned to that account.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_NOT_AUTHORISED, {
  de: { title: 'Stadt nicht freigegeben', body: 'Diese Stadt ist für Ihre Organisation nicht freigegeben.' },
  en: { title: 'City not authorised', body: 'This city is not authorised for your organisation.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.CITY_NOT_ASSIGNED, {
  de: { title: 'Stadt nicht zugewiesen', body: 'Diese Stadt ist Ihnen nicht zugewiesen.' },
  en: { title: 'City not assigned', body: 'This city is not assigned to you.' },
  retry: RETRY.NEVER,
})

register(PROBLEMS.OFFER_CITY_REQUIRED, {
  de: { title: 'Stadt erforderlich', body: 'Wählen Sie mindestens eine Stadt für dieses Angebot.' },
  en: { title: 'City required', body: 'Choose at least one city for this offer.' },
  retry: RETRY.NEVER,
})

// --- Server -----------------------------------------------------------------

register(PROBLEMS.REQUEST_DEADLINE_EXCEEDED, {
  de: { title: 'Zeitüberschreitung', body: 'Die Anfrage hat zu lange gedauert. Bitte versuchen Sie es erneut.' },
  en: { title: 'Timed out', body: 'The request took too long. Please try again.' },
  retry: RETRY.AFTER_WAIT,
})

register(PROBLEMS.SERVICE_UNAVAILABLE, {
  de: { title: 'Dienst nicht verfügbar', body: 'Der Dienst ist vorübergehend nicht erreichbar.' },
  en: { title: 'Service unavailable', body: 'The service is temporarily unreachable.' },
  retry: RETRY.AFTER_WAIT,
})

register(PROBLEMS.INTERNAL, {
  de: { title: 'Unerwarteter Fehler', body: 'Es ist ein unerwarteter Fehler aufgetreten.' },
  en: { title: 'Unexpected error', body: 'An unexpected error occurred.' },
  retry: RETRY.AFTER_WAIT,
})

/**
 * Render a problem, in the given locale.
 *
 * An unrecognised `type` is not an error condition — the server may add one at
 * any time, and a console that threw on an unknown problem would break on a
 * deploy it had nothing to do with. It falls back to the problem's own `title`,
 * which RFC 9457 requires the server to send. That fallback is the same in
 * every language, because it IS the server's string.
 */
export type DescribedProblem = {
  title: string
  body: string
  retry: RetryPolicy
  known: boolean
  type?: string
  status?: number
  staleCapabilities?: boolean
  instance?: string
}

export function describeProblem(
  problem: ProblemResponse | null | undefined,
  locale: Locale = DEFAULT_LOCALE,
): DescribedProblem {
  const pick = (entry: Entry): Copy => entry.copy[locale] ?? entry.copy[DEFAULT_LOCALE]

  // Non-null assertions here and below are safe by construction: INTERNAL is
  // registered unconditionally at module load, a few dozen lines above.
  const internal = byType.get(PROBLEMS.INTERNAL.type)!

  if (!problem) {
    return { ...pick(internal), retry: RETRY.AFTER_WAIT, known: false }
  }

  const known = byType.get(problem.type)
  if (known) {
    const { copy: _copy, ...rest } = known
    return { ...rest, ...pick(known), known: true, instance: problem.instance }
  }

  return {
    title: problem.title || pick(internal).title,
    body: '',
    retry: problem.status >= 500 ? RETRY.AFTER_WAIT : RETRY.NEVER,
    known: false,
    instance: problem.instance,
  }
}

/**
 * Whether this refusal means the client's capability snapshot is stale.
 *
 * Locale-independent, like every other decision below: what the console DOES
 * about a refusal must not depend on which language it is showing.
 */
export function invalidatesCapabilities(problem: ProblemResponse | null | undefined): boolean {
  return (problem ? byType.get(problem.type)?.staleCapabilities : false) === true
}

/** Whether this refusal means the credential is gone and sign-in is the remedy. */
export function requiresReauthentication(problem: ProblemResponse | null | undefined): boolean {
  return retryFor(problem) === RETRY.REAUTHENTICATE
}

/** Whether the console may offer a retry control at all (FR-019). */
export function isRetryable(problem: ProblemResponse | null | undefined): boolean {
  const retry = retryFor(problem)
  return retry === RETRY.AFTER_WAIT || retry === RETRY.IMMEDIATE
}

/** The retry policy for a problem, independent of language. */
function retryFor(problem: ProblemResponse | null | undefined): RetryPolicy {
  if (!problem) return RETRY.AFTER_WAIT
  const known = byType.get(problem.type)
  if (known) return known.retry
  return problem.status >= 500 ? RETRY.AFTER_WAIT : RETRY.NEVER
}
