import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { cityCatalogueSchema } from '@gwc/contracts/cities'
import { buildAuthApp, resetAuthTables, createMember, bearerFor } from '../helpers/auth.ts'
import { hasDatabase } from '../helpers/db.ts'
import { organisationUser, staff } from '../threads/social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * The catalogue is the same 250 cities for every audience that picks one, served on each
 * audience's own path so a route's posture says who may read it. It is reference data
 * (nothing about anyone), so the only things to prove are the content, the order and the
 * audience of each door.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => { await resetAuthTables(app.pg) })

describe.skipIf(!hasDatabase)('the city catalogue', () => {
  const get = (url: string, headers?: Record<string, string>) => app.inject({ method: 'GET', url, headers })

  it('gives a Member the 250 cities in the owner\'s order, even before they have chosen one', async () => {
    const row = await createMember(app.pg, { passwordHash: null, city: null })
    const headers = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
    const response = await get('/member/city-catalogue', headers)
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('private, max-age=3600')
    const parsed = cityCatalogueSchema.parse(response.json())
    expect(parsed.cities).toHaveLength(250)
    expect(parsed.cities.map((c) => c.sortOrder)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1))
    expect(parsed.cities[0]).toMatchObject({ id: 'new-york-city-us', name: 'New York City', countryCode: 'US' })
    expect(Object.keys(response.json().cities[0]).sort()).toEqual(['countryCode', 'countryName', 'id', 'name', 'region', 'sortOrder'])
  })

  it('gives a merchant user the same list on the merchant path', async () => {
    const merchant = await organisationUser(app, 'merchant')
    const response = await get('/merchant/city-catalogue', merchant.headers as unknown as Record<string, string>)
    expect(response.statusCode).toBe(200)
    expect(response.json().cities).toHaveLength(250)
  })

  it('gives any staff account the same list on the admin path', async () => {
    const admin = await staff(app)
    const response = await get('/admin/city-catalogue', admin.headers as unknown as Record<string, string>)
    expect(response.statusCode).toBe(200)
    expect(response.json().cities).toHaveLength(250)
  })

  it('is the same list on every door', async () => {
    const row = await createMember(app.pg)
    const member = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
    const merchant = (await organisationUser(app, 'merchant')).headers as unknown as Record<string, string>
    const admin = (await staff(app)).headers as unknown as Record<string, string>
    const [a, b, c] = await Promise.all([
      get('/member/city-catalogue', member), get('/merchant/city-catalogue', merchant), get('/admin/city-catalogue', admin),
    ])
    expect(b.json()).toEqual(a.json())
    expect(c.json()).toEqual(a.json())
  })

  describe('each door is for its own audience', () => {
    it('refuses a request with no sign-in', async () => {
      for (const url of ['/member/city-catalogue', '/merchant/city-catalogue', '/admin/city-catalogue']) {
        expect((await get(url)).statusCode, url).toBe(401)
      }
    })

    it('refuses a Member on the merchant and admin doors, and a merchant on the Member door', async () => {
      const row = await createMember(app.pg)
      const member = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
      const merchant = (await organisationUser(app, 'merchant')).headers as unknown as Record<string, string>
      for (const [url, headers] of [
        ['/merchant/city-catalogue', member], ['/admin/city-catalogue', member], ['/member/city-catalogue', merchant],
      ] as const) {
        const response = await get(url, headers)
        expect(response.statusCode, url).toBe(403)
        expect(response.json().type, url).toBe(PROBLEMS.INSUFFICIENT_PERMISSION.type)
      }
    })
  })
})
