/**
 * Loud skipping. A suite that needs a scratch database or a reachable server and finds none must SAY SO and, under `CI`, FAIL: a green
 * run that tested nothing is worse than a red one (the same rule as `RepoFactAttribute` on the .NET side).
 *
 *   describe.skipIf(skip.reason !== null)(...)   // reads the reason once, prints it once
 *   skip.require('a scratch database')           // inside a test: throws under CI, otherwise skips with the reason
 */
import { describe, it } from 'vitest'
import { hasScratchDatabase, scratchDatabaseProblem } from './db.ts'
import { BASE_URL } from './servers.ts'

export const underCi = (): boolean => (process.env.CI ?? '') !== ''

export type Need = 'server' | 'database'

/** Why the requirements cannot be met here, or `null` when they can. */
export function whyNot(...needs: Need[]): string | null {
  if (needs.includes('server') && BASE_URL === undefined) return 'BASE_URL is not set (no server to talk to)'
  if (needs.includes('database') && !hasScratchDatabase()) return scratchDatabaseProblem() ?? 'no scratch database'
  return null
}

const announced = new Set<string>()

/**
 * `describe` that skips when a requirement is missing: announced once on stderr, and an ERROR under `CI`. The caller's
 * `describe` body is not run when it skips, so it never opens a connection past the guard.
 */
export function describeNeeding(needs: Need[], name: string, body: () => void): void {
  const reason = whyNot(...needs)
  if (reason === null) { describe(name, body); return }
  if (underCi()) {
    describe(name, () => { it_fails(`${name}: this check cannot run here: ${reason}. CI must provide it.`) })
    return
  }
  if (!announced.has(reason)) { announced.add(reason); console.warn(`\n  SKIPPED parity suites: ${reason}.\n`) }
  describe.skip(name, body)
}

function it_fails(message: string): void {
  it('requirements are met', () => { throw new Error(message) })
}
