import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { buildAuthApp, resetAuthTables } from '../helpers/auth.ts'
import { placeOffer } from '../helpers/cities.ts'
import { hasDatabase } from '../helpers/db.ts'
import {
  stubTransport, resetPush, merchantOffer, publish, memberWithDevice, dispatch, deliveries, notificationRow,
  insertNotification,
} from './helpers.ts'
import type { GwcApp } from '../../src/app.ts'

/**
 * Feature 050, US2: an offer announcement reaches only the Members of the offer's cities.
 *
 * The audience rule is `ELIGIBLE_DEVICE`, the single copy shared by the confirm count, the
 * materialisation and the per-batch re-check, so the city clause goes there and nowhere else.
 * It is evaluated at dispatch, not at publication: an offer whose cities changed, or a Member
 * who moved, between the two is judged on how things are when the send runs. A broadcast is
 * the club speaking to everyone and has no city.
 */
const DUBAI = 'dubai-ae'
const BERLIN = 'berlin-de'

let app: GwcApp
beforeAll(async () => { app = await buildAuthApp() })
afterAll(async () => { await app.close() })
beforeEach(async () => {
  await resetPush(app.pg)
  await resetAuthTables(app.pg)
})

const idFor = async (offerId: string) =>
  String((await app.pg.query('SELECT id FROM push_notifications WHERE offer_id = $1', [offerId])).rows[0].id)

/** A Member with a device, living in `city` from the start (a move in the month of the choice is refused). */
const deviceIn = (city: string) => memberWithDevice(app, { city })

/** A Member who chose their city two months ago, so the one move this month is still theirs to make. */
const deviceWhoCanMove = (city: string) =>
  memberWithDevice(app, { city, cityChosenAt: new Date(Date.now() - 62 * 86_400_000) })

/** Put a published offer in exactly these cities, replacing the fixture's own. */
async function setCities(offerId: string, cities: string[]) {
  const client = await app.pg.connect()
  try {
    await client.query('BEGIN')
    await placeOffer(client, offerId, cities)
    await client.query('DELETE FROM offer_cities WHERE offer_id = $1 AND NOT (city_id = ANY($2::text[]))', [offerId, cities])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

describe.skipIf(!hasDatabase)('offer announcements are scoped to the offer\'s cities (US2)', () => {
  it('reaches the Members of the offer\'s city and nobody else', async () => {
    const dubai = await deviceIn(DUBAI)
    const berlin = await deviceIn(BERLIN)
    const offer = await merchantOffer(app.pg)
    await publish(app.pg, offer.id)
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens()).toEqual([dubai.token])
    expect(transport.sentTokens()).not.toContain(berlin.token)
    expect((await deliveries(app.pg, await idFor(offer.id))).map((d) => d.device_id)).toEqual([dubai.deviceId])
  })

  it('reaches every city of a multi-city offer', async () => {
    const dubai = await deviceIn(DUBAI)
    const berlin = await deviceIn(BERLIN)
    const paris = await deviceIn('paris-fr')
    const offer = await merchantOffer(app.pg)
    await setCities(offer.id, [DUBAI, BERLIN])
    await publish(app.pg, offer.id)
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens().sort()).toEqual([dubai.token, berlin.token].sort())
    expect(transport.sentTokens()).not.toContain(paris.token)
  })

  it('is judged when the send runs: cities changed before dispatch decide who is reached', async () => {
    const dubai = await deviceIn(DUBAI)
    const berlin = await deviceIn(BERLIN)
    const offer = await merchantOffer(app.pg, {
      validFrom: new Date(Date.now() + 3_600_000), validUntil: new Date(Date.now() + 30 * 86_400_000),
    })
    await publish(app.pg, offer.id)
    // The merchant moves the offer from Dubai to Berlin while it is still held back.
    await setCities(offer.id, [BERLIN])
    await app.pg.query(`UPDATE offers SET valid_from = now() - interval '1 minute' WHERE id = $1`, [offer.id])
    await app.pg.query(`UPDATE push_notifications SET not_before = now() WHERE offer_id = $1`, [offer.id])
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens()).toEqual([berlin.token])
    expect(transport.sentTokens()).not.toContain(dubai.token)
  })

  it('is judged when the send runs: a Member who moved before dispatch is not reached by the old city\'s offer', async () => {
    const mover = await deviceWhoCanMove(DUBAI)
    const stayer = await deviceIn(DUBAI)
    const offer = await merchantOffer(app.pg)
    await publish(app.pg, offer.id)
    await app.pg.query('UPDATE member_cities SET city_id = $2 WHERE member_id = $1', [mover.id, BERLIN])
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens()).toEqual([stayer.token])
  })

  it('re-checks the city for each batch: a delivery already queued is skipped once its Member has moved', async () => {
    const mover = await deviceWhoCanMove(DUBAI)
    const stayer = await deviceIn(DUBAI)
    const offer = await merchantOffer(app.pg)
    await publish(app.pg, offer.id)
    const id = await idFor(offer.id)
    // Materialise for both Members, then let one move before anything is claimed.
    await app.pg.query(`UPDATE push_notifications SET not_before = now() + interval '1 hour' WHERE id = $1`, [id])
    await app.pg.query(
      `INSERT INTO push_deliveries (notification_id, device_id, member_id, provider, platform, locale)
       SELECT $1, d.id, d.member_id, d.provider, d.platform, d.locale FROM push_devices d`, [id],
    )
    await app.pg.query(`UPDATE push_notifications SET status = 'sending', not_before = now() WHERE id = $1`, [id])
    await app.pg.query('UPDATE member_cities SET city_id = $2 WHERE member_id = $1', [mover.id, BERLIN])
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens()).toEqual([stayer.token])
    const byMember = new Map((await deliveries(app.pg, id)).map((d) => [String(d.member_id), d]))
    expect(byMember.get(mover.id)).toMatchObject({ status: 'skipped', error_message: 'no longer eligible' })
    expect(byMember.get(stayer.id)).toMatchObject({ status: 'sent' })
  })

  it('does not narrow a broadcast: the club speaks to every city', async () => {
    const dubai = await deviceIn(DUBAI)
    const berlin = await deviceIn(BERLIN)
    const broadcast = await insertNotification(app.pg)
    const transport = stubTransport()

    await dispatch(app, transport)

    expect(transport.sentTokens().sort()).toEqual([dubai.token, berlin.token].sort())
    expect((await notificationRow(app.pg, broadcast)).status).toBe('done')
  })

  it('does not narrow the staff count a broadcast confirms', async () => {
    await deviceIn(DUBAI)
    await deviceIn(BERLIN)
    const { countAudience } = await import('../../src/modules/push/application/audience.ts')
    expect(await countAudience(app, { audience: 'broadcasts' })).toEqual({ members: 2, devices: 2 })
  })
})
