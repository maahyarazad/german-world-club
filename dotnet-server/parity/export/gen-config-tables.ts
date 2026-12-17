import { jsonFile } from './emit.ts'
import { loadModule } from './source.ts'
import type { Generator } from './types.ts'

type Bucket = { dimension: string; max: number; timeWindow: string; skipOnError: boolean; why: string }
type RouteBudget = { deadlineMs: number; calls: readonly string[] }
type Breaker = {
  timeout: number
  errorThresholdPercentage: number
  volumeThreshold: number
  resetTimeout: number
  fallback: string
  retrySafe: boolean
  why: string
}

// The Node server's resilience tables, as data. Later tasks compare the C# tables with this file entry by entry, so
// a number changed on one side and not the other is a failing test and not a difference nobody notices. Source
// order is kept: it is the order a reader of the Node files sees.
export const configTables: Generator = {
  name: 'config-tables',
  generate: async () => {
    const limits = await loadModule<{ BUCKETS: Record<string, Bucket>; CRAWLER_ALLOWLIST: readonly string[] }>(
      'server/src/config/rate-limits.ts',
    )
    const budgets = await loadModule<{
      OUTBOUND: Record<string, number>
      ROUTE_BUDGETS: Record<string, RouteBudget>
      tightestDeadlineMs: () => number
    }>('server/src/config/budgets.ts')
    const breakers = await loadModule<{ BREAKERS: Record<string, Breaker> }>('server/src/config/breakers.ts')

    // Fail here, by name, if the shape is not what this file believes: a missing field would otherwise become
    // a silent `undefined` that JSON.stringify drops, and the comparison would then pass for the wrong reason.
    for (const [name, b] of Object.entries(limits.BUCKETS)) {
      for (const k of ['dimension', 'max', 'timeWindow', 'skipOnError', 'why'] as const) {
        if (b[k] === undefined) throw new Error(`bucket ${name} has no ${k}`)
      }
    }
    for (const [name, b] of Object.entries(breakers.BREAKERS)) {
      for (const k of ['timeout', 'errorThresholdPercentage', 'volumeThreshold', 'resetTimeout', 'fallback', 'retrySafe', 'why'] as const) {
        if (b[k] === undefined) throw new Error(`breaker ${name} has no ${k}`)
      }
    }
    for (const [name, r] of Object.entries(budgets.ROUTE_BUDGETS)) {
      if (typeof r.deadlineMs !== 'number' || !Array.isArray(r.calls)) throw new Error(`route budget ${name} is malformed`)
    }

    return [
      jsonFile('contracts-generated/config-tables.json', {
        buckets: Object.fromEntries(Object.entries(limits.BUCKETS).map(([n, b]) => [n, { ...b }])),
        crawlerAllowlist: [...limits.CRAWLER_ALLOWLIST],
        outboundBudgetsMs: { ...budgets.OUTBOUND },
        routeBudgets: Object.fromEntries(
          Object.entries(budgets.ROUTE_BUDGETS).map(([n, b]) => [n, { deadlineMs: b.deadlineMs, calls: [...b.calls] }]),
        ),
        tightestDeadlineMs: budgets.tightestDeadlineMs(),
        breakers: Object.fromEntries(Object.entries(breakers.BREAKERS).map(([n, b]) => [n, { ...b }])),
      }),
    ]
  },
}
