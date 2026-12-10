import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor, giveMemberCity } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { organisationUser, staff } from '../threads/social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * The city gate (feature 050, FR-001): a signed-in Member with no city reaches nothing
 * but city selection. It is the third step of onboarding, after approval and profiling,
 * so those two refusals win. It is a gate on the Member's state and not a permission, so
 * merchants, partners and staff, who have no city, are never asked.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => { await resetAuthTables(app.pg) })

async function member({ city, application }: { city: string | null; application?: 'pending' | 'approved' | 'denied' | null }) {
  const row = await createMember(app.pg, { passwordHash: null, city })
  if (application) {
    await app.pg.query(
      `INSERT INTO membership_applications (member_id, device_id, state, submitted_at, reviewed_at, denial_reason)
       VALUES ($1, 'device-x', $2::approval_state, now(), now(), CASE WHEN $2 = 'denied' THEN 'no reason given' END)`,
      [row.id, application],
    )
  }
  const headers = await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })
  return { id: String(row.id), headers: headers as unknown as Record<string, string> }
}

const ordinary = (headers: Record<string, string>) => app.inject({ method: 'GET', url: '/profile/me', headers })

describe.skipIf(!hasDatabase)('the city gate', () => {
  it('refuses a Member with no city on an ordinary member route, with nothing but the problem', async () => {
    const m = await member({ city: null })
    const response = await ordinary(m.headers)
    expect(response.statusCode).toBe(403)
    const body = response.json()
    expect(body.type).toBe(PROBLEMS.CITY_REQUIRED.type)
    // No extension members: the refusal must not say anything a probe could use.
    expect(Object.keys(body).sort()).toEqual(['detail', 'instance', 'requestId', 'status', 'title', 'type'])
  })

  it('lets the same Member through once they have a city, on the very next request and the same token', async () => {
    const m = await member({ city: null })
    expect((await ordinary(m.headers)).statusCode).toBe(403)
    await giveMemberCity(app.pg, m.id, 'dubai-ae')
    // The city is read from the database on each request, never from the token.
    expect((await ordinary(m.headers)).statusCode).toBe(200)
  })

  it('passes a Member who has a city (the counter-assertion: the gate is not refusing everyone)', async () => {
    const m = await member({ city: 'dubai-ae' })
    expect((await ordinary(m.headers)).statusCode).toBe(200)
  })

  describe('order: the city step comes third', () => {
    it('a pending applicant is told approval is pending, not asked for a city', async () => {
      const m = await member({ city: null, application: 'pending' })
      expect((await ordinary(m.headers)).json().type).toBe(PROBLEMS.APPROVAL_PENDING.type)
    })

    it('a denied applicant is told so', async () => {
      const m = await member({ city: null, application: 'denied' })
      expect((await ordinary(m.headers)).json().type).toBe(PROBLEMS.APPLICATION_DENIED.type)
    })

    it('an approved applicant who has not finished profiling is sent to profiling, not to the city step', async () => {
      const m = await member({ city: null, application: 'approved' })
      expect((await ordinary(m.headers)).json().type).toBe(PROBLEMS.PROFILING_INCOMPLETE.type)
    })

    it('an approved, profiled applicant with no city is asked for one', async () => {
      const m = await member({ city: null, application: 'approved' })
      await app.pg.query(
        `INSERT INTO member_profiling (member_id, branch, primary_city_country, primary_city_name, outcome, completed_at)
         VALUES ($1, 'elsewhere', 'ZZ', 'Nowhereville', 'in_person_meeting', now())`,
        [m.id],
      )
      expect((await ordinary(m.headers)).json().type).toBe(PROBLEMS.CITY_REQUIRED.type)
    })
  })

  describe('what stays reachable without a city', () => {
    it('city selection itself (a `city: true` route)', async () => {
      const m = await member({ city: null })
      const response = await app.inject({ method: 'GET', url: '/member/city', headers: m.headers })
      expect(response.statusCode).toBe(200)
      expect(response.json().city).toBeNull()
    })

    it('the catalogue, so the picker can be drawn', async () => {
      const m = await member({ city: null })
      const response = await app.inject({ method: 'GET', url: '/member/city-catalogue', headers: m.headers })
      expect(response.statusCode).toBe(200)
    })

    it('signing out, so a Member who does not want to choose can leave', async () => {
      const m = await member({ city: null })
      const response = await app.inject({ method: 'POST', url: '/auth/sign-out', headers: m.headers })
      expect(response.statusCode).toBeLessThan(300)
    })

    it('the onboarding routes, which exist to finish the steps before this one', async () => {
      const m = await member({ city: null })
      const response = await app.inject({ method: 'GET', url: '/profiling/status', headers: m.headers })
      expect(response.json().type).not.toBe(PROBLEMS.CITY_REQUIRED.type)
    })
  })

  describe('who is never asked', () => {
    it('a merchant user has no city and reaches the merchant area', async () => {
      const merchant = await organisationUser(app, 'merchant')
      const response = await app.inject({ method: 'GET', url: '/merchant/club-offers', headers: merchant.headers })
      expect(response.json().type).not.toBe(PROBLEMS.CITY_REQUIRED.type)
      expect(response.statusCode).toBe(200)
    })

    it('a partner user likewise', async () => {
      const partner = await organisationUser(app, 'partner')
      const response = await app.inject({ method: 'GET', url: '/partner/club-offers', headers: partner.headers })
      expect(response.json().type).not.toBe(PROBLEMS.CITY_REQUIRED.type)
    })

    it('a staff account likewise', async () => {
      const admin = await staff(app)
      const response = await app.inject({ method: 'GET', url: '/auth/session', headers: admin.headers })
      expect(response.statusCode).toBe(200)
    })
  })

  it('a Member who is locked is refused as locked, whatever their city', async () => {
    const row = await createMember(app.pg, { passwordHash: null, status: 'locked', city: null })
    const headers = await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })
    const type = (await ordinary(headers as unknown as Record<string, string>)).json().type
    expect(type).not.toBe(PROBLEMS.CITY_REQUIRED.type)
  })
})
