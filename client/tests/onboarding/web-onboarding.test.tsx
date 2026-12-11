import { describe, it, expect, afterEach, vi } from 'vitest'
import { screen, fireEvent, within } from '@testing-library/react'
import { PROBLEMS } from '@gwc/contracts/errors'
import ConsoleRoutes from '../../src/console/routes'
import { de } from '../../src/i18n/de'
import { en } from '../../src/i18n/en'
import { renderConsole, mockCapabilityFetch, memberSnapshot } from '../helpers/console'
import { describeProblem } from '../../src/lib/problems'
import type { RouteHandler } from '../helpers/console'

/**
 * Onboarding on the web (feature 009) — the same five steps as the app.
 *
 * Driven through the real route table, so what is asserted includes where the
 * console sends somebody, not only what a screen renders once it is there.
 */

afterEach(() => vi.unstubAllGlobals())

const t = de.onboarding
const json = (body: unknown, status = 200) => ({ body: JSON.stringify(body), status })
const refusal = (problem: { type: string; title: string; status: number }) => ({
  body: JSON.stringify(problem),
  status: problem.status,
  headers: { 'content-type': 'application/problem+json' },
})

/** An applicant's session: every member route refuses with APPROVAL_PENDING. */
const applicantMe: RouteHandler = () => refusal(PROBLEMS.APPROVAL_PENDING)

const status = (step: string, denialReason: string | null = null) => () =>
  json({ step, denialReason, submittedAt: step === 'verify_email' ? null : '2026-09-23T10:00:00.000Z', reviewedAt: null })

/** The body a stubbed route received, parsed. */
const bodyOf = (fetchMock: ReturnType<typeof mockCapabilityFetch>, path: string) => {
  const call = fetchMock.mock.calls.find(([url]) => String(url) === path)
  return call ? JSON.parse(String((call[1] as RequestInit).body)) : undefined
}

async function fillDetails(copy: typeof t = t) {
  fireEvent.change(await screen.findByLabelText(copy.fullName), { target: { value: 'Anna Applicant' } })
  fireEvent.change(screen.getByLabelText(copy.email), { target: { value: 'Anna@Example.com' } })
  fireEvent.change(screen.getByLabelText(copy.password), { target: { value: 'correct-horse-battery' } })
  fireEvent.change(screen.getByLabelText(copy.mobile), { target: { value: '+49 151 1234 5678' } })
  fireEvent.change(screen.getByLabelText(copy.birthday), { target: { value: '1990-04-12' } })
  fireEvent.click(screen.getByLabelText(copy.genders.female))
  fireEvent.click(screen.getByLabelText(copy.primaryLanguages.german))
  fireEvent.click(screen.getByLabelText(copy.ageConfirm))
}

describe('the way in', () => {
  it('the sign-in screen links to registration, next to the password reset', async () => {
    mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route: '/konsole/anmelden' })
    const register = await screen.findByRole('link', { name: de.signIn.becomeMember })
    expect(screen.getByRole('link', { name: de.signIn.forgotPassword })).toBeInTheDocument()
    fireEvent.click(register)
    // Counter-assertion: the sign-in form is gone, so the click really navigated.
    expect(await screen.findByRole('button', { name: t.continue })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: de.signIn.becomeMember })).toBeNull()
  })
})

describe('steps 1 and 2: details, then country', () => {
  it('refuses what the server would refuse, field by field', async () => {
    mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    fireEvent.click(await screen.findByRole('button', { name: t.continue }))

    for (const message of [t.errors.fullName, t.errors.email, t.errors.password, t.errors.mobile, t.errors.birthday, t.errors.gender, t.errors.ageConfirmed, t.errors.primaryLanguage]) {
      expect(screen.getByText(message)).toBeInTheDocument()
    }
    // Still on step 1: nothing was sent.
    expect(screen.queryByLabelText(t.country)).not.toBeInTheDocument()
  })

  it('submits one registration, without a deviceId, and moves to the SMS step', async () => {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/onboarding/register': () => json({ challengeId: '11111111-1111-4111-8111-111111111111', expiresIn: 300, sentTo: '•••• 5678' }, 202),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))

    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))

    expect(await screen.findByRole('heading', { name: t.mobileTitle })).toBeInTheDocument()
    expect(screen.getByText(/•••• 5678/)).toBeInTheDocument()

    const sent = bodyOf(fetchMock, '/onboarding/register')
    expect(sent).toMatchObject({
      fullName: 'Anna Applicant', email: 'anna@example.com', mobile: '+4915112345678',
      birthday: '1990-04-12', gender: 'female', countryOfResidence: 'DE',
      ageConfirmed: true, primaryLanguage: 'german',
    })
    // The web face: a deviceId would bind approval to a device a browser does not have.
    expect(sent).not.toHaveProperty('deviceId')
  })

  it('says the email is already registered, on the email field, back at step 1', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockCapabilityFetch(null, {
      extraRoutes: { '/onboarding/register': () => refusal(PROBLEMS.EMAIL_IN_USE) },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))

    expect(await screen.findByText(t.emailRegistered)).toBeInTheDocument()
    // Back on step 1 with what was typed, so only the address needs changing.
    expect(screen.getByLabelText(t.email)).toHaveValue('Anna@Example.com')
    expect(screen.queryByRole('heading', { name: t.mobileTitle })).not.toBeInTheDocument()
    error.mockRestore()
  })

  it('shows "temporarily unavailable", not "Bad Gateway", when the proxy cannot reach the server', async () => {
    // What the applicant saw in production at step 2 while Node was down.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockCapabilityFetch(null, {
      extraRoutes: {
        '/onboarding/register': () => ({ status: 502, body: '<html>Bad Gateway</html>', headers: { 'content-type': 'text/html' } }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))

    const expected = describeProblem({ ...PROBLEMS.SERVICE_UNAVAILABLE, status: 502 }, 'de')
    expect(await screen.findByText(`${expected.title}: ${expected.body}`)).toBeInTheDocument()
    expect(screen.queryByText(/Bad Gateway/)).not.toBeInTheDocument()
    // Still on step 2, so submitting again is one click.
    expect(screen.getByRole('button', { name: t.submit })).toBeInTheDocument()
    error.mockRestore()
  })

  it('builds the number from the picked calling code, and lets a typed + win', async () => {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/onboarding/register': () => json({ challengeId: '11111111-1111-4111-8111-111111111111', expiresIn: 300, sentTo: '•••• 5678' }, 202),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    // Germany (+49) is the default; the picker offers every country that has a calling code.
    const picker = screen.getByLabelText(t.mobileCountry) as HTMLSelectElement
    expect(picker.value).toBe('DE')
    expect(Array.from(picker.options).map((o) => o.value)).toEqual(expect.arrayContaining(['AT', 'CH', 'AE', 'US']))
    expect(Array.from(picker.options).map((o) => o.value)).not.toContain('AQ')

    fireEvent.change(picker, { target: { value: 'AT' } })
    fireEvent.change(screen.getByLabelText(t.mobile), { target: { value: '0664 1234567' } })
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))
    await screen.findByRole('heading', { name: t.mobileTitle })
    expect(bodyOf(fetchMock, '/onboarding/register')).toMatchObject({ mobile: '+436641234567' })
  })

  it('offers Germany, Austria, Switzerland and Others; Others opens every other country', async () => {
    mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren', locale: 'en' })
    // English labels throughout: the form follows the locale, not just the list.
    await fillDetails(en.onboarding)
    fireEvent.click(screen.getByRole('button', { name: en.onboarding.continue }))

    for (const name of ['Germany', 'Austria', 'Switzerland', en.onboarding.countryOthers]) {
      expect(await screen.findByLabelText(name)).toBeInTheDocument()
    }
    expect(screen.queryByLabelText(en.onboarding.countryOther)).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText(en.onboarding.countryOthers))
    const other = await screen.findByLabelText(en.onboarding.countryOther)
    const codes = within(other).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)
    // The three shortcuts are not repeated in the list.
    for (const shortcut of ['DE', 'AT', 'CH']) expect(codes).not.toContain(shortcut)
    expect(codes).toContain('AE')
  })

  it('sends the chosen country for Others, the language and the age confirmation', async () => {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/onboarding/register': () => json({ challengeId: '11111111-1111-4111-8111-111111111111', expiresIn: 300, sentTo: '•••• 5678' }, 202),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByLabelText(t.primaryLanguages.non_german))
    fireEvent.click(screen.getByRole('button', { name: t.continue }))

    fireEvent.click(await screen.findByLabelText(t.countryOthers))
    fireEvent.change(await screen.findByLabelText(t.countryOther), { target: { value: 'AE' } })
    fireEvent.click(screen.getByRole('button', { name: t.submit }))
    await screen.findByRole('heading', { name: t.mobileTitle })
    expect(bodyOf(fetchMock, '/onboarding/register')).toMatchObject({
      countryOfResidence: 'AE', primaryLanguage: 'non_german', ageConfirmed: true,
    })
  })

  it('does not submit Others without a country', async () => {
    const fetchMock = mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText(t.countryOthers))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))
    expect(await screen.findByText(t.errors.country)).toBeInTheDocument()
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/onboarding/register'))).toBe(false)
  })
})

describe('step 3: the SMS code', () => {
  /** Registers through the real screens and lands on step 3, like an applicant would. */
  async function reachStepThree(contact: RouteHandler) {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/onboarding/register': () => json({ challengeId: '11111111-1111-4111-8111-111111111111', expiresIn: 300, sentTo: '•••• 5678' }, 202),
        '/onboarding/contact': contact,
        '/auth/otp/resend': () => json({ resent: true, cooldownSeconds: 60, challengeId: '33333333-3333-4333-8333-333333333333' }, 202),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))
    await screen.findByRole('heading', { name: t.mobileTitle })
    fireEvent.click(screen.getByRole('button', { name: t.changeDetails }))
    return fetchMock
  }

  it('corrects a mistyped number without starting over, and texts the new one', async () => {
    const fetchMock = await reachStepThree(() =>
      json({ challengeId: '22222222-2222-4222-8222-222222222222', expiresIn: 300, sentTo: '•••• 9999' }, 202))

    // Pre-filled with what was registered, so only the wrong part is retyped.
    expect(screen.getByLabelText(t.email)).toHaveValue('anna@example.com')
    fireEvent.change(screen.getByLabelText(t.mobile), { target: { value: '+49 176 1234 9999' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeDetailsSave }))

    // In the subtitle and in the confirmation notice.
    expect(await screen.findAllByText(/•••• 9999/)).toHaveLength(2)
    // Only what changed is sent, against the pending challenge.
    expect(bodyOf(fetchMock, '/onboarding/contact')).toEqual({
      challengeId: '11111111-1111-4111-8111-111111111111', mobile: '+4917612349999',
    })
  })

  it('says so when the new number already belongs to someone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await reachStepThree(() => refusal(PROBLEMS.MOBILE_IN_USE))
    fireEvent.change(screen.getByLabelText(t.mobile), { target: { value: '+49 176 1234 9999' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeDetailsSave }))

    expect(await screen.findByText(t.mobileInUse)).toBeInTheDocument()
    // Still on the form, so another number can be entered.
    expect(screen.getByRole('button', { name: t.changeDetailsSave })).toBeInTheDocument()
    error.mockRestore()
  })

  it('sends a new code to the same number when save is pressed with nothing changed', async () => {
    // Both fields filled, nothing changed: the button still means "send a new
    // code". It used to be refused — first as "check the highlighted fields",
    // then as "enter a new email or number" — when the applicant only wanted
    // the SMS that never came.
    const fetchMock = await reachStepThree(() => json({}, 202))
    fireEvent.click(screen.getByRole('button', { name: t.changeDetailsSave }))

    expect(await screen.findByText(t.resent)).toBeInTheDocument()
    // Back on the code screen, with a fresh code requested for the same challenge.
    expect(screen.getByRole('heading', { name: t.mobileTitle })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: t.changeDetailsSave })).not.toBeInTheDocument()
    expect(bodyOf(fetchMock, '/auth/otp/resend')).toEqual({ challengeId: '11111111-1111-4111-8111-111111111111' })
    // Counter-assertion: nothing was "changed" on the server.
    expect(fetchMock.mock.calls.some(([url]) => String(url) === '/onboarding/contact')).toBe(false)
    expect(screen.queryByText(/markierten Felder/)).not.toBeInTheDocument()
  })

  it('explains, on the mobile field, when the number cannot receive texts', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await reachStepThree(() => refusal(PROBLEMS.SMS_DESTINATION_NOT_ALLOWED))
    fireEvent.change(screen.getByLabelText(t.mobile), { target: { value: '+1 212 555 0100' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeDetailsSave }))

    expect(await screen.findByText(t.mobileUnavailable)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: t.changeDetailsSave })).toBeInTheDocument()
    error.mockRestore()
  })

  it('says the verification has ended, and offers to continue, when the code session is gone', async () => {
    // The server answers 404 when the pending challenge can no longer be
    // edited — spent, replaced, already verified, or the made-up id a resend
    // returns for a dead challenge. Not "the requested entry does not exist".
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await reachStepThree(() => refusal(PROBLEMS.NOT_FOUND))
    fireEvent.change(screen.getByLabelText(t.mobile), { target: { value: '+971 58 583 1595' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeDetailsSave }))

    expect(await screen.findByRole('heading', { name: t.challengeEndedTitle })).toBeInTheDocument()
    expect(screen.getByText(t.challengeEndedBody)).toBeInTheDocument()
    expect(screen.queryByText(/existiert nicht|does not exist/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: t.restart }))
    expect(await screen.findByRole('heading', { name: t.detailsTitle })).toBeInTheDocument()
    error.mockRestore()
  })

  it('after a reload, sends the applicant back to registration rather than to a dead form', async () => {
    mockCapabilityFetch(null)
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren/mobil' })
    expect(await screen.findByRole('heading', { name: t.missingChallengeTitle })).toBeInTheDocument()
  })
})

describe('an applicant with a session', () => {
  it('is sent to the application, never to the console or its error screen', async () => {
    mockCapabilityFetch(null, { extraRoutes: { '/auth/me': applicantMe, '/onboarding/status': status('awaiting_approval') } })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied' })

    expect(await screen.findByRole('heading', { name: t.waitingTitle })).toBeInTheDocument()
    expect(screen.queryByText(de.console.capabilitiesFailedTitle)).not.toBeInTheDocument()
  })

  it('verifies the email: sends the code once, then submits it', async () => {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/auth/me': applicantMe,
        '/onboarding/status': status('verify_email'),
        '/onboarding/email/send': () => json({ challengeId: '22222222-2222-4222-8222-222222222222', expiresIn: 1800, sentTo: 'a•••@example.com' }, 202),
        '/onboarding/email/verify': status('awaiting_approval'),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/bewerbung' })

    expect(await screen.findByText(/a•••@example.com/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(t.code), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: t.verify }))

    expect(await screen.findByRole('heading', { name: t.waitingTitle })).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === '/onboarding/email/send')).toHaveLength(1)
    expect(bodyOf(fetchMock, '/onboarding/email/verify')).toEqual({
      challengeId: '22222222-2222-4222-8222-222222222222', code: '123456',
    })
  })

  it('corrects a mistyped email at step 4, and verifies against the new code', async () => {
    const fetchMock = mockCapabilityFetch(null, {
      extraRoutes: {
        '/auth/me': applicantMe,
        '/onboarding/status': status('verify_email'),
        '/onboarding/email/send': () => json({ challengeId: '22222222-2222-4222-8222-222222222222', expiresIn: 1800, sentTo: 'a•••@exmaple.com' }, 202),
        '/onboarding/email': () => json({ challengeId: '33333333-3333-4333-8333-333333333333', expiresIn: 1800, sentTo: 'a•••@example.com' }, 202),
        '/onboarding/email/verify': status('awaiting_approval'),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/bewerbung' })
    await screen.findByText(/a•••@exmaple.com/)

    fireEvent.click(screen.getByRole('button', { name: t.changeEmail }))
    fireEvent.change(screen.getByLabelText(t.newEmail), { target: { value: 'Anna@Example.com' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeEmailSave }))

    expect(await screen.findByText(/a•••@example.com/)).toBeInTheDocument()
    expect(bodyOf(fetchMock, '/onboarding/email')).toEqual({ email: 'anna@example.com' })

    // The code now belongs to the new challenge, not the one for the typo.
    fireEvent.change(screen.getByLabelText(t.code), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: t.verify }))
    expect(await screen.findByRole('heading', { name: t.waitingTitle })).toBeInTheDocument()
    expect(bodyOf(fetchMock, '/onboarding/email/verify')).toEqual({
      challengeId: '33333333-3333-4333-8333-333333333333', code: '123456',
    })
  })

  it('says so when the corrected email already belongs to someone', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockCapabilityFetch(null, {
      extraRoutes: {
        '/auth/me': applicantMe,
        '/onboarding/status': status('verify_email'),
        '/onboarding/email/send': () => json({ challengeId: '22222222-2222-4222-8222-222222222222', expiresIn: 1800, sentTo: 'a•••@example.com' }, 202),
        '/onboarding/email': () => refusal(PROBLEMS.EMAIL_IN_USE),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/bewerbung' })
    fireEvent.click(await screen.findByRole('button', { name: t.changeEmail }))
    fireEvent.change(screen.getByLabelText(t.newEmail), { target: { value: 'taken@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: t.changeEmailSave }))

    expect(await screen.findByText(t.emailInUse)).toBeInTheDocument()
    error.mockRestore()
  })

  it('shows the reason staff gave for a denial', async () => {
    mockCapabilityFetch(null, {
      extraRoutes: { '/auth/me': () => refusal(PROBLEMS.APPLICATION_DENIED), '/onboarding/status': status('denied', 'Details could not be verified.') },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/bewerbung' })
    expect(await screen.findByRole('heading', { name: t.deniedTitle })).toBeInTheDocument()
    expect(screen.getByText('Details could not be verified.')).toBeInTheDocument()
  })

  it('an approved member who lands on the application goes to the member area instead', async () => {
    mockCapabilityFetch(memberSnapshot())
    renderConsole(<ConsoleRoutes />, { route: '/konsole/bewerbung' })
    expect((await screen.findAllByText(de.portals.member)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: t.waitingTitle })).not.toBeInTheDocument()
  })
})

/**
 * Feature 018: a referral code carried in by the landing page's `?ref=`.
 * Prefilled, formatted for reading, sent as typed — and never judged here.
 */
describe('registering through a referral link', () => {
  const register = () => json({ challengeId: '11111111-1111-4111-8111-111111111111', expiresIn: 300, sentTo: '•••• 5678' }, 202)

  async function submit() {
    await fillDetails()
    fireEvent.click(screen.getByRole('button', { name: t.continue }))
    fireEvent.click(await screen.findByLabelText('Deutschland'))
    fireEvent.click(screen.getByRole('button', { name: t.submit }))
    await screen.findByRole('heading', { name: t.mobileTitle })
  }

  it('prefills the code from ?ref=, formatted, and sends it normalised', async () => {
    const fetchMock = mockCapabilityFetch(null, { extraRoutes: { '/onboarding/register': register } })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren?ref=abcd-efgh' })

    const field = (await screen.findByLabelText(de.referrals.codeField)) as HTMLInputElement
    expect(field.value).toBe('ABCD-EFGH')
    await submit()
    expect(bodyOf(fetchMock, '/onboarding/register')).toMatchObject({ referralCode: 'ABCDEFGH' })
  })

  it('sends a code it cannot recognise as typed, and says nothing about it', async () => {
    const fetchMock = mockCapabilityFetch(null, { extraRoutes: { '/onboarding/register': register } })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren?ref=nope' })
    await submit()
    expect(bodyOf(fetchMock, '/onboarding/register')).toMatchObject({ referralCode: 'nope' })
  })

  it('sends no referralCode at all without one', async () => {
    // Counter-assertion: the field above is filled by the link, not by default.
    const fetchMock = mockCapabilityFetch(null, { extraRoutes: { '/onboarding/register': register } })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/registrieren' })
    expect(((await screen.findByLabelText(de.referrals.codeField)) as HTMLInputElement).value).toBe('')
    await submit()
    expect(bodyOf(fetchMock, '/onboarding/register')).not.toHaveProperty('referralCode')
  })
})
