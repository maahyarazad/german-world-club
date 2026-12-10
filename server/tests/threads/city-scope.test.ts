import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasDatabase } from '../helpers/db.ts'
import { createMember, bearerFor } from '../helpers/auth.ts'
import { buildSocialApp, resetSocial, post, get, canonical, ABSENT } from './social-helpers.ts'
import type { GwcApp } from '../../src/app.ts'
import type { Member } from './social-helpers.ts'

/**
 * Feature 050, US2: Threads belong to a city.
 *
 * A post carries its author's city when it is written, a Member sees only their own city's
 * posts through every door, and a post from another city answers exactly like an id that does
 * not exist: same status, same body, same headers (FR-010). The author's own posts are the one
 * exception, reachable from any city through three doors only (the author's profile tabs, their
 * post detail, and delete), because a Member who has moved must still be able to see and remove
 * what they wrote.
 *
 * Every refusal here is paired with a same-city success, so a server that returned 404 for
 * everything, or showed everything, would fail one half of each pair.
 */
const DUBAI = 'dubai-ae'
const BERLIN = 'berlin-de'

describe.skipIf(!hasDatabase)('threads are scoped to the viewer\'s city (US2)', () => {
  let app: GwcApp
  let seq = 0

  beforeAll(async () => { app = await buildSocialApp() })
  afterAll(async () => { await app.close() })
  beforeEach(async () => { await resetSocial(app) })

  /** A signed-in member living in `city`, with a handle (a post needs one). */
  async function living(name: string, city: string, cityChosenAt?: Date): Promise<Member> {
    seq += 1
    const handle = `${name.toLowerCase()}_${seq}`
    const row = await createMember(app.pg, { displayName: name, handle, city, cityChosenAt })
    return {
      id: String(row.id), email: String(row.email), handle,
      headers: await bearerFor(app, { accountId: String(row.id), accountKind: 'member' }),
    }
  }

  const sameHeaders = (r: { headers: Record<string, unknown> }) => Object.fromEntries(
    Object.entries(r.headers).filter(([k]) => ![
      'x-request-id', 'date', 'content-length', 'content-security-policy', 'etag', 'ratelimit-remaining', 'ratelimit-reset',
    ].includes(k)),
  )

  const ids = (response: { json: () => { items: Array<{ id?: string; post?: { id: string } }> } }) =>
    response.json().items.map((i) => i.id ?? i.post!.id)

  it('labels a post with its author\'s city, with no city in the request', async () => {
    const anna = await living('Anna', DUBAI)
    const made = await post(app, anna, { body: 'Hello Dubai' })
    expect(made.statusCode).toBe(201)
    expect(made.json().city).toMatchObject({ id: DUBAI, name: 'Dubai' })
    const { rows } = await app.pg.query('SELECT city_id FROM thread_posts WHERE id = $1', [made.json().id])
    expect(rows[0].city_id).toBe(DUBAI)
  })

  it('refuses a request that names a city: the label is never the client\'s to choose', async () => {
    const anna = await living('Anna', DUBAI)
    const made = await post(app, anna, { body: 'Sneaky', cityId: BERLIN })
    expect(made.statusCode).toBe(400)
    const { rows } = await app.pg.query('SELECT 1 FROM thread_posts')
    expect(rows).toHaveLength(0)
  })

  it('shows each feed only its own city\'s posts, in both tabs', async () => {
    const anna = await living('Anna', DUBAI)
    const ben = await living('Ben', DUBAI)
    const carl = await living('Carl', BERLIN)
    const inDubai = (await post(app, anna, { body: 'Dubai post' })).json()
    const inBerlin = (await post(app, carl, { body: 'Berlin post' })).json()
    for (const viewer of [ben, carl]) {
      await app.inject({ method: 'PUT', url: `/threads/follows/${anna.id}`, headers: viewer.headers })
      await app.inject({ method: 'PUT', url: `/threads/follows/${carl.id}`, headers: viewer.headers })
    }

    for (const scope of ['all', 'following']) {
      const dubaiFeed = ids(await get(app, ben, `/threads/feed?scope=${scope}`))
      expect(dubaiFeed, `Dubai, ${scope}`).toContain(inDubai.id)
      expect(dubaiFeed, `Dubai, ${scope}`).not.toContain(inBerlin.id)
      const berlinFeed = ids(await get(app, carl, `/threads/feed?scope=${scope}`))
      expect(berlinFeed, `Berlin, ${scope}`).toContain(inBerlin.id)
      expect(berlinFeed, `Berlin, ${scope}`).not.toContain(inDubai.id)
    }
  })

  it('answers a post of another city exactly like an id that does not exist, through every door', async () => {
    const anna = await living('Anna', DUBAI)
    const ben = await living('Ben', DUBAI)
    const carl = await living('Carl', BERLIN)
    const inDubai = (await post(app, anna, { body: 'Dubai post' })).json()

    const doors: Array<[string, (id: string) => Promise<Awaited<ReturnType<GwcApp['inject']>>>]> = [
      ['detail', (id) => get(app, carl, `/threads/posts/${id}`)],
      ['quotes', (id) => get(app, carl, `/threads/posts/${id}/quotes`)],
      ['likes', (id) => get(app, carl, `/threads/posts/${id}/likes`)],
      ['like', (id) => app.inject({ method: 'PUT', url: `/threads/posts/${id}/like`, headers: carl.headers })],
      ['repost', (id) => app.inject({ method: 'PUT', url: `/threads/posts/${id}/repost`, headers: carl.headers })],
      ['report', (id) => app.inject({ method: 'POST', url: `/threads/posts/${id}/report`, headers: carl.headers, payload: { reason: 'spam' } })],
      ['delete', (id) => app.inject({ method: 'DELETE', url: `/threads/posts/${id}`, headers: carl.headers })],
      ['reply', (id) => post(app, carl, { body: 'hi', replyToId: id })],
      ['quote', (id) => post(app, carl, { body: 'hi', quoteOfId: id })],
    ]
    for (const [name, door] of doors) {
      const foreign = await door(inDubai.id)
      const absent = await door(ABSENT)
      expect(foreign.statusCode, name).toBe(404)
      expect(canonical(foreign), name).toEqual(canonical(absent))
      // Headers too: a cache header or a different content type would tell the two apart. What is
      // removed varies per request by construction (the same list tests/marketplace/ownership uses).
      expect(sameHeaders(foreign), name).toEqual(sameHeaders(absent))
    }

    // Counter-assertion: the same doors open for a Member of the post's own city.
    expect((await get(app, ben, `/threads/posts/${inDubai.id}`)).statusCode).toBe(200)
    expect((await get(app, ben, `/threads/posts/${inDubai.id}/quotes`)).statusCode).toBe(200)
    expect((await app.inject({ method: 'PUT', url: `/threads/posts/${inDubai.id}/like`, headers: ben.headers })).statusCode).toBeLessThan(300)
    expect((await post(app, ben, { body: 'a reply', replyToId: inDubai.id })).statusCode).toBe(201)
  })

  it('shows another Member\'s profile tabs only their posts in your city', async () => {
    const anna = await living('Anna', DUBAI)
    const carl = await living('Carl', BERLIN)
    const inBerlin = (await post(app, carl, { body: 'Berlin post' })).json()

    const asDubai = await get(app, anna, `/threads/members/${carl.id}/posts`)
    expect(asDubai.statusCode).toBe(200)
    expect(ids(asDubai)).toEqual([])
    // Counter-assertion: a Berlin viewer sees it, so the empty list is the city rule and not the route.
    const asBerlin = await living('Bea', BERLIN)
    expect(ids(await get(app, asBerlin, `/threads/members/${carl.id}/posts`))).toEqual([inBerlin.id])
  })

  describe('an author who has moved', () => {
    // Chosen two months ago, so the swap below is the month's first change.
    const twoMonthsAgo = () => new Date(Date.now() - 62 * 24 * 60 * 60 * 1000)

    async function danaMoves() {
      const dana = await living('Dana', DUBAI, twoMonthsAgo())
      const anna = await living('Anna', DUBAI)
      const carl = await living('Carl', BERLIN)
      const old = (await post(app, dana, { body: 'Written in Dubai' })).json()
      await app.pg.query(`UPDATE member_cities SET city_id = $2 WHERE member_id = $1`, [dana.id, BERLIN])
      return { dana, anna, carl, old }
    }

    it('still sees their old posts, with their label, through the three own doors', async () => {
      const { dana, old } = await danaMoves()
      const tabs = await get(app, dana, `/threads/members/${dana.id}/posts`)
      expect(ids(tabs)).toEqual([old.id])
      expect(tabs.json().items[0].city).toMatchObject({ id: DUBAI })
      const detail = await get(app, dana, `/threads/posts/${old.id}`)
      expect(detail.statusCode).toBe(200)
      expect(detail.json().post.city).toMatchObject({ id: DUBAI })
    })

    it('can delete an old post from the new city', async () => {
      const { dana, old } = await danaMoves()
      const deleted = await app.inject({ method: 'DELETE', url: `/threads/posts/${old.id}`, headers: dana.headers })
      expect(deleted.statusCode).toBe(204)
      expect(ids(await get(app, dana, `/threads/members/${dana.id}/posts`))).toEqual([])
    })

    it('does not see them anywhere else: not in the feed, not by a reply, not in Activity', async () => {
      const { dana, anna, old } = await danaMoves()
      expect(ids(await get(app, dana, '/threads/feed?scope=all'))).not.toContain(old.id)
      expect((await post(app, dana, { body: 'reply from Berlin', replyToId: old.id })).statusCode).toBe(404)
      // Anna (still in Dubai) likes it: an interaction on a post of a city Dana has left.
      await app.inject({ method: 'PUT', url: `/threads/posts/${old.id}/like`, headers: anna.headers })
      const activity = await get(app, dana, '/threads/activity')
      expect(activity.statusCode).toBe(200)
      expect(JSON.stringify(activity.json())).not.toContain(old.id)
    })

    it('leaves the post visible to the city it was written in, and invisible to the one it was not', async () => {
      const { anna, carl, old } = await danaMoves()
      expect((await get(app, anna, `/threads/posts/${old.id}`)).statusCode).toBe(200)
      expect((await get(app, carl, `/threads/posts/${old.id}`)).statusCode).toBe(404)
    })
  })

  it('never mixes cities in one conversation', async () => {
    const anna = await living('Anna', DUBAI)
    const ben = await living('Ben', DUBAI)
    const root = (await post(app, anna, { body: 'Root' })).json()
    const reply = (await post(app, ben, { body: 'Reply', replyToId: root.id })).json()
    const { rows } = await app.pg.query('SELECT id, city_id FROM thread_posts WHERE id = ANY($1::uuid[])', [[root.id, reply.id]])
    expect(new Set(rows.map((r) => r.city_id))).toEqual(new Set([DUBAI]))
    // The database says so too, whatever the application does: a reply in another city is refused.
    await expect(app.pg.query(
      `INSERT INTO thread_posts (author_id, body, reply_to_id, root_id, city_id)
       SELECT $1, 'across cities', $2, $2, $3`, [ben.id, root.id, BERLIN],
    )).rejects.toThrow()
  })

  it('refuses a post from a Member with no city, with nothing written', async () => {
    const orphan = await createMember(app.pg, { displayName: 'Orphan', handle: 'orphan_x', city: null })
    const headers = await bearerFor(app, { accountId: String(orphan.id), accountKind: 'member' })
    const made = await post(app, { id: String(orphan.id), headers }, { body: 'No city' })
    expect(made.statusCode).toBe(403)
    expect((await app.pg.query('SELECT 1 FROM thread_posts')).rows).toHaveLength(0)
  })

  describe('source scan', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/modules/threads/application')
    const sources = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((file) => ({ file, source: readFileSync(join(dir, file), 'utf8') }))
    const codeLines = (source: string) => source.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))

    it('lets no query read posts for a Member without the city-aware visibility rule', () => {
      // Staff moderation reads across cities on purpose (it labels them); compose only writes. Every
      // other statement that names thread_posts must carry the rule, or be one of the few named below,
      // each of which only feeds a statement that does.
      const exempt = new Set(['moderate.ts', 'compose.ts'])
      const feeds = [
        ["activity.ts", "'like'::text AS kind"],          // raw events, narrowed by VISIBLE_EVENTS, which joins VISIBLE_POST
        ["threads.ts", 'p.id, p.body, p.reply_to_id'],     // POST_COLUMNS: counts of replies and quotes, same city by trigger
        ["threads.ts", 'p.id AS post_id, NULL::uuid AS reposter_id'], // the feed's entries, narrowed by the outer VISIBLE_POST
        ["threads.ts", 'UPDATE thread_posts SET state'],   // delete: by author id, needs no visibility
      ]
      const offenders: string[] = []
      for (const { file, source } of sources) {
        if (exempt.has(file)) continue
        for (const literal of source.match(/`[^`]*`/g) ?? []) {
          if (!/\b(FROM|JOIN|UPDATE)\s+thread_posts\b/.test(literal) && !/p\.reply_to_id, p\.root_id/.test(literal)) continue
          if (/VISIBLE_POST|VISIBLE_OWN_POST|\$\{visible\}/.test(literal)) continue
          if (feeds.some(([f, text]) => f === file && literal.includes(text!))) continue
          offenders.push(`${file}: ${literal.replace(/\s+/g, ' ').slice(0, 90)}`)
        }
      }
      expect(offenders).toEqual([])
    })

    it('uses the own-post exception in exactly two statements, and asks for it from exactly one caller', () => {
      const own = sources.flatMap(({ file, source }) =>
        codeLines(source).filter((l) => /VISIBLE_OWN_POST/.test(l) && !/export const VISIBLE_OWN_POST/.test(l)).map(() => file))
      // The profile tabs, and the single-post read that the post detail asks for.
      expect(own).toEqual(['threads.ts', 'threads.ts'])
      const askers = sources.flatMap(({ file, source }) =>
        codeLines(source).filter((l) => /,\s*'own'\s*\)/.test(l)).map(() => file))
      expect(askers).toEqual(['threads.ts'])
    })
  })
})
