import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * No `SELECT *` or `RETURNING *` on any path that reaches a client (feature 050).
 *
 * The city modules answer a Member with the city they chose and a Merchant with their
 * organisation's standing, and staff with a queue: all of it shaped by named columns. A column
 * added to `organisation_cities` later (who decided, say, which is for the audit log and never for
 * a Merchant) must not reach a response by accident. Same convention as the offers and marketplace
 * scans; those cover their own roots, and these two are the feature's own.
 */
const ROOTS = ['src/modules/cities', 'src/modules/merchant-cities']

function* sourceFiles(dir: string): Generator<string> {
  let entries: string[]
  try { entries = readdirSync(dir) } catch { return }
  for (const entry of entries) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) yield* sourceFiles(full)
    else if (entry.endsWith('.ts')) yield full
  }
}

describe('city queries name their columns', () => {
  const files = ROOTS.flatMap((root) => [...sourceFiles(join(process.cwd(), root))])

  it('has files to scan — the suite is not vacuous', () => {
    expect(files.length).toBeGreaterThan(8)
  })

  it.each(files.map((f) => [f.replace(`${process.cwd()}/`, ''), f]))('%s', (_name, file) => {
    const source = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    expect(source).not.toMatch(/(SELECT|RETURNING)\s+\*/i)
    // A qualified star (`oc.*`) reaches a response just as surely.
    expect(source).not.toMatch(/\b[a-z_]+\.\*\s*(,|FROM)/i)
  })

  it('STILL catches a planted SELECT * — the counter-assertion', () => {
    expect("await query(app.pg, 'SELECT * FROM organisation_cities')").toMatch(/(SELECT|RETURNING)\s+\*/i)
    expect('SELECT oc.* FROM organisation_cities oc').toMatch(/\b[a-z_]+\.\*\s*(,|FROM)/i)
  })
})
