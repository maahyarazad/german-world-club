import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { hasDatabase } from '../helpers/db.ts'
import { createMember, bearerFor } from '../helpers/auth.ts'
import { buildSocialApp, resetSocial, post, staff } from './social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'
import type { Member } from './social-helpers.ts'

/**
 * Feature 050, T047: what staff see of a post's city.
 *
 * A Member is confined to one city, and staff are not: the moderation queue shows every report
 * with the city its post was written in, and `?cityId=` narrows it to one. Each filter result is
 * paired with the unfiltered one, so a server that ignored the parameter (everything) or applied
 * it to nothing (empty) would fail one half, and the city label is checked on the row itself.
 */
const DUBAI = 'dubai-ae'
const BERLIN = 'berlin-de'

describe.skipIf(!hasDatabase)('the staff report queue knows a post\'s city (feature 050)', () => {
  let app: GwcApp
  let seq = 0

  beforeAll(async () => { app = await buildSocialApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetSocial(app) })

  async function living(name: string, city: string): Promise<Member> {
    seq += 1
    const handle = `${name.toLowerCase()}_${seq}`
    const row = await createMember(app.pg, { displayName: name, handle, city })
    return {
      id: String(row.id), email: String(row.email), handle,
      headers: await bearerFor(app, { accountId: String(row.id), accountKind: 'member' }),
    }
  }

  /** `reporter` files a report on a fresh post by `author`; both live in the same city, or the report is refused. */
  async function reportedPost(author: Member, reporter: Member, body: string) {
    const made = (await post(app, author, { body })).json()
    const filed = await app.inject({
      method: 'POST', url: `/threads/posts/${made.id}/report`, headers: reporter.headers, payload: { reason: 'Spam content' },
    })
    expect(filed.statusCode).toBe(202)
    return String(made.id)
  }

  async function queue(moderator: { headers: Record<string, string> }, query = '') {
    const response = await app.inject({ method: 'GET', url: `/admin/threads/reports${query}`, headers: moderator.headers })
    expect(response.statusCode).toBe(200)
    return response.json().items as Array<{ postId: string; postCity: { id: string; name: string } | null }>
  }

  it('lists every city\'s reports, each labelled, and narrows to one city on request', async () => {
    const dubaiPost = await reportedPost(await living('Anna', DUBAI), await living('Carl', DUBAI), 'A Dubai post')
    const berlinPost = await reportedPost(await living('Ben', BERLIN), await living('Dora', BERLIN), 'A Berlin post')
    const moderator = await staff(app, { threads_moderation: { read: true } })

    const all = await queue(moderator)
    expect(all.map((r) => r.postId).sort()).toEqual([dubaiPost, berlinPost].sort())
    expect(all.find((r) => r.postId === dubaiPost)!.postCity).toMatchObject({ id: DUBAI, name: 'Dubai' })
    expect(all.find((r) => r.postId === berlinPost)!.postCity).toMatchObject({ id: BERLIN, name: 'Berlin' })

    expect((await queue(moderator, `?cityId=${DUBAI}`)).map((r) => r.postId)).toEqual([dubaiPost])
    expect((await queue(moderator, `?cityId=${BERLIN}`)).map((r) => r.postId)).toEqual([berlinPost])
    // A city nothing was reported in is an empty queue, not an error and not everything.
    expect(await queue(moderator, '?cityId=tokyo-jp')).toEqual([])
  })

  it('shows a report on a post from before the feature as having no city, and never inside a city filter', async () => {
    const author = await living('Anna', DUBAI)
    const reporter = await living('Carl', DUBAI)
    const old = await reportedPost(author, reporter, 'Written before cities existed')
    // The migration leaves old posts unlabelled, and a label never changes afterwards, so the legacy
    // state is reproduced the way tests/marketplace/helpers.ts does it: triggers off for one statement.
    const client = await app.pg.connect()
    try {
      await client.query(`SET session_replication_role = replica`)
      await client.query(`UPDATE thread_posts SET city_id = NULL WHERE id = $1`, [old])
    } finally {
      await client.query(`RESET session_replication_role`)
      client.release()
    }
    const moderator = await staff(app, { threads_moderation: { read: true } })

    expect((await queue(moderator)).find((r) => r.postId === old)!.postCity).toBeNull()
    expect(await queue(moderator, `?cityId=${DUBAI}`)).toEqual([])
  })

  it('refuses a malformed city filter as a bad request', async () => {
    const moderator = await staff(app, { threads_moderation: { read: true } })
    const response = await app.inject({
      method: 'GET', url: '/admin/threads/reports?cityId=Not%20A%20Slug!', headers: moderator.headers,
    })
    expect(response.statusCode).toBe(400)
  })
})
