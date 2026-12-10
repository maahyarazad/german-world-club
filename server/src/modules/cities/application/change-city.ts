import { PROBLEMS } from '@gwc/contracts/errors'
import type { ChangeCityRequest, MemberCity } from '@gwc/contracts/cities'
import { withTransaction } from '../../../db/query.ts'
import { auditInTransaction } from '../../../ops/audit.ts'
import { cityProblem } from '../problems.ts'
import { readMemberCity } from './member-city.ts'
import type { PoolClient } from 'pg'
import type { GwcApp } from '../../../app.ts'

/**
 * Choose a first city, or swap to another (feature 050).
 *
 * The rules that must hold under concurrency are the database's: one ledger row per
 * Member per UTC month (a unique constraint), no swap while a listing is active
 * (a trigger), the city row is never deleted. This function decides in what order a
 * client is told, and what facts it is given, but it never *relies* on its own
 * checks: each one is repeated by a constraint, and a violation that slips past is
 * translated into the same refusal rather than a 500.
 *
 * Order of refusals (contracts/member-city-api.md): unknown city, unchanged, stale
 * confirmation, active listings, month already used. A refused attempt writes
 * nothing, so it uses up nothing (FR-020, FR-021, FR-024).
 *
 * Ten simultaneous requests from one Member: they queue on the Member's advisory lock;
 * the first commits and each of the others then reads a different current city than its
 * `confirm.fromCityId` claims and is refused as stale. Exactly one change is recorded.
 */
export async function changeCity(
  app: GwcApp,
  { memberId, body, requestId, signal }:
    { memberId: string; body: ChangeCityRequest; requestId?: string; signal?: AbortSignal },
): Promise<MemberCity> {
  return withTransaction(app.pg, async (client: PoolClient) => {
    // A first selection has no row to lock, so the lock is on the Member: one change
    // at a time per Member, first or swap. The row lock below is for the publish rule
    // (a listing going live takes this row FOR SHARE), which this must exclude.
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`member-city:${memberId}`])

    const { rows: [current] } = await client.query(
      `SELECT city_id FROM member_cities WHERE member_id = $1 FOR UPDATE`, [memberId])
    const currentId: string | null = current ? String(current.city_id) : null

    const { rows: known } = await client.query(`SELECT 1 FROM cities WHERE id = $1`, [body.cityId])
    if (known.length === 0) throw cityProblem(PROBLEMS.CITY_UNKNOWN, 'That city is not in the catalogue.')

    if (currentId === body.cityId) throw cityProblem(PROBLEMS.CITY_UNCHANGED, 'That is already your city.')

    const facts = await readMemberCity(client, memberId)
    if (body.confirm.fromCityId !== currentId || body.confirm.nextWindowOn !== facts.nextWindowOn) {
      throw cityProblem(PROBLEMS.CITY_CONFIRMATION_STALE, 'What you confirmed is no longer current.', { current: facts })
    }

    if (currentId !== null) {
      if (facts.openRecords.length > 0) {
        throw cityProblem(PROBLEMS.CITY_OPEN_RECORDS, 'Close your active listings before changing city.',
          { openRecords: facts.openRecords })
      }
      if (facts.reason === 'month-used') {
        throw cityProblem(PROBLEMS.CITY_CHANGE_NOT_AVAILABLE, 'A change was already made this month.',
          { nextWindowOn: facts.nextWindowOn })
      }
    }

    // The write. A savepoint, so a constraint that fires here (a change landed in the
    // gap, or a listing was published between the read and the write) can be turned
    // into the refusal it stands for with the transaction still usable to read the facts.
    await client.query('SAVEPOINT apply_city')
    try {
      if (currentId === null) {
        await client.query(`INSERT INTO member_cities (member_id, city_id) VALUES ($1, $2)`, [memberId, body.cityId])
      } else {
        await client.query(`UPDATE member_cities SET city_id = $2 WHERE member_id = $1`, [memberId, body.cityId])
      }
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT apply_city')
      const constraint = (error as { constraint?: string }).constraint
      if (constraint === 'member_city_changes_one_per_month') {
        const fresh = await readMemberCity(client, memberId)
        throw cityProblem(PROBLEMS.CITY_CHANGE_NOT_AVAILABLE, 'A change was already made this month.',
          { nextWindowOn: fresh.nextWindowOn })
      }
      if (constraint === 'member_cities_no_open_records') {
        const fresh = await readMemberCity(client, memberId)
        throw cityProblem(PROBLEMS.CITY_OPEN_RECORDS, 'Close your active listings before changing city.',
          { openRecords: fresh.openRecords })
      }
      throw error
    }

    await auditInTransaction(client, {
      action: currentId === null ? 'city_chosen' : 'city_changed', outcome: 'allowed', requestId,
      actorId: memberId, actorKind: 'member', targetType: 'member', targetId: memberId,
      detail: { cityFrom: currentId, cityTo: body.cityId },
    })
    return readMemberCity(client, memberId)
  }, { signal })
}
