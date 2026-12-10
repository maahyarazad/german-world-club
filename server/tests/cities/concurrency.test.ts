import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PROBLEMS } from '@gwc/contracts/errors'
import { buildAuthApp, resetAuthTables, createMember, bearerFor } from '../helpers/auth.ts'
import { resetMarketplace } from '../marketplace/helpers.ts'
import { hasDatabase } from '../helpers/db.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Exactness under concurrency (feature 050, SC-005): ten simultaneous swaps by one Member
 * give exactly one success and one ledger row. The rule is the database's (a unique
 * constraint on the ledger, a lock on the Member), so the test fires real parallel requests
 * through the real routes rather than calling a function twice in a row.
 */
let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetAuthTables(app.pg)
  await resetMarketplace(app.pg)
})

const now = new Date()
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15))
const NEXT_WINDOW = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
const TARGETS = ['sydney-au', 'london-gb', 'tokyo-jp', 'paris-fr', 'berlin-de', 'rome-it', 'oslo-no', 'lima-pe', 'doha-qa', 'toronto-ca']

async function resident() {
  const row = await createMember(app.pg, { city: 'dubai-ae', cityChosenAt: lastMonth })
  const headers = (await bearerFor(app, { accountId: String(row.id), accountKind: 'member' })) as unknown as Record<string, string>
  return { id: String(row.id), headers }
}
const swapTo = (headers: Record<string, string>, to: string) =>
  app.inject({
    method: 'PUT', url: '/member/city', headers,
    payload: { cityId: to, confirm: { fromCityId: 'dubai-ae', nextWindowOn: NEXT_WINDOW } },
  })
const ledger = async (memberId: string) =>
  (await app.pg.query(`SELECT from_city_id, to_city_id FROM member_city_changes WHERE member_id = $1 ORDER BY changed_at, id`, [memberId])).rows
const currentCity = async (memberId: string) =>
  String((await app.pg.query('SELECT city_id FROM member_cities WHERE member_id = $1', [memberId])).rows[0].city_id)

describe.skipIf(!hasDatabase)('simultaneous city changes', () => {
  it('ten swaps to ten different cities: exactly one succeeds, the rest are refused, one ledger row is added', async () => {
    const m = await resident()
    const responses = await Promise.all(TARGETS.map((to) => swapTo(m.headers, to)))

    const winners = responses.filter((r) => r.statusCode === 200)
    expect(winners).toHaveLength(1)
    // Every loser is a 409: the winner has moved the Member, so their confirmation is stale (or, had
    // they raced past that, the ledger's one-per-month constraint refuses them). Never a 500.
    const losers = responses.filter((r) => r.statusCode !== 200)
    expect(losers.map((r) => r.statusCode)).toEqual(Array(9).fill(409))
    for (const r of losers) {
      expect([PROBLEMS.CITY_CONFIRMATION_STALE.type, PROBLEMS.CITY_CHANGE_NOT_AVAILABLE.type]).toContain(r.json().type)
    }

    const winnerCity = winners[0]!.json().city.id
    expect(await currentCity(m.id)).toBe(winnerCity)
    // The first selection, last month's, and the one swap: no more.
    expect(await ledger(m.id)).toEqual([
      { from_city_id: null, to_city_id: 'dubai-ae' },
      { from_city_id: 'dubai-ae', to_city_id: winnerCity },
    ])
  })

  it('the same swap sent ten times: one success, and the other nine are told it is already their city', async () => {
    const m = await resident()
    const responses = await Promise.all(Array.from({ length: 10 }, () => swapTo(m.headers, 'sydney-au')))
    expect(responses.filter((r) => r.statusCode === 200)).toHaveLength(1)
    const others = responses.filter((r) => r.statusCode !== 200)
    // A repeat that arrives after the first committed meets "unchanged"; one that read before it committed
    // meets the stale confirmation. Both are refusals that changed nothing.
    for (const r of others) {
      expect([422, 409]).toContain(r.statusCode)
      expect([PROBLEMS.CITY_UNCHANGED.type, PROBLEMS.CITY_CONFIRMATION_STALE.type]).toContain(r.json().type)
    }
    expect(await ledger(m.id)).toHaveLength(2)
  })
})
