import { defineConfig } from 'vitest/config'

// The cases that need the sign-in routes of User Story 2 live in *.needs-auth.test.ts. They are excluded until
// PARITY_STAGE=auth, which task T101 turns on once /auth/* is served by dotnet-server; a suite that cannot pass
// yet must not be a red suite that everyone learns to ignore.
const authStage = process.env.PARITY_STAGE === 'auth'

// Vitest mirrors Vite's own `import.meta.env.BASE_URL` ("/") into process.env.BASE_URL inside every test worker, OVERWRITING what
// the command line gave (`BASE_URL=http://127.0.0.1:5000 npm test` arrives in a test as "/"). This file runs in the main process,
// before the workers, where the value is still the engineer's, so it is handed on under a name Vite does not own. lib/servers.ts
// reads PARITY_BASE_URL first. Tools run outside Vitest (node tools/*.ts) read BASE_URL directly, as documented.
const givenBase = process.env.BASE_URL ?? ''
const baseUrlForWorkers: Record<string, string> = /^https?:\/\//i.test(givenBase) ? { PARITY_BASE_URL: givenBase } : {}

export default defineConfig({
  test: {
    env: baseUrlForWorkers,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: authStage ? ['**/node_modules/**'] : ['**/node_modules/**', '**/*.needs-auth.test.ts'],
    // Suites share one scratch database and one Redis, so they must not race each other.
    pool: 'forks',
    maxWorkers: 1,
    // A suite that has nothing to run yet (the early phases) is not a failure.
    passWithNoTests: true,
  },
})
