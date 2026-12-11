import { describe, it, expect } from 'vitest'
import { requestCityBodySchema, requestCitiesBodySchema, requestCitiesResultSchema } from '../src/cities.ts'

/**
 * The Owner's request for several cities at once (feature 050 follow-up, FR-026).
 *
 * The body is strict and asks for at least one city: unlike assigning cities to a Manager, where an empty
 * list means "none", asking for nothing is a mistake the server should name rather than answer with an
 * empty success. A repeated id is refused rather than ignored, so a client bug that doubles an id is seen.
 */
const ids = (count: number) => Array.from({ length: count }, (_, i) => `city-${String(i).padStart(3, '0')}-xx`)

describe('requestCitiesBodySchema', () => {
  it('accepts one city and the most the catalogue holds', () => {
    expect(requestCitiesBodySchema.safeParse({ cityIds: ['dubai-ae'] }).success).toBe(true)
    expect(requestCitiesBodySchema.safeParse({ cityIds: ids(250) }).success).toBe(true)
  })

  it.each([
    ['an empty list', { cityIds: [] }],
    ['a repeated id', { cityIds: ['dubai-ae', 'sydney-au', 'dubai-ae'] }],
    ['more than 250 ids', { cityIds: ids(251) }],
    ['an id that is not a slug', { cityIds: ['Dubai!'] }],
    ['no cityIds at all', {}],
    ['an unknown extra key', { cityIds: ['dubai-ae'], organisationId: '00000000-0000-0000-0000-000000000000' }],
  ])('refuses %s', (_name, body) => {
    expect(requestCitiesBodySchema.safeParse(body).success).toBe(false)
  })

  it('names the repeated id problem, not just "invalid"', () => {
    const result = requestCitiesBodySchema.safeParse({ cityIds: ['dubai-ae', 'dubai-ae'] })
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain('must not repeat')
  })

  it('is not the single-city body: the two routes cannot be mixed up', () => {
    // Counter-assertion: the older single request still reads { cityId } and nothing else.
    expect(requestCityBodySchema.safeParse({ cityId: 'dubai-ae' }).success).toBe(true)
    expect(requestCityBodySchema.safeParse({ cityIds: ['dubai-ae'] }).success).toBe(false)
    expect(requestCitiesBodySchema.safeParse({ cityId: 'dubai-ae' }).success).toBe(false)
  })
})

describe('requestCitiesResultSchema', () => {
  it('reads what was requested and what was left alone', () => {
    const parsed = requestCitiesResultSchema.safeParse({
      requested: [],
      skipped: [{ cityId: 'dubai-ae', currentStatus: 'pending' }, { cityId: 'doha-qa', currentStatus: 'authorised' }],
    })
    expect(parsed.success).toBe(true)
  })

  it('never reports a declined city as skipped: that one is requested again', () => {
    const parsed = requestCitiesResultSchema.safeParse({ requested: [], skipped: [{ cityId: 'dubai-ae', currentStatus: 'declined' }] })
    expect(parsed.success).toBe(false)
  })

  it('needs both lists, so a client can always tell "none skipped" from "not said"', () => {
    expect(requestCitiesResultSchema.safeParse({ requested: [] }).success).toBe(false)
    expect(requestCitiesResultSchema.safeParse({ skipped: [] }).success).toBe(false)
  })
})
