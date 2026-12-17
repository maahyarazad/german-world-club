# Contract: scheduled jobs and queues

**Source**: `server/src/ops/jobs.ts`, `modules/media/queue.ts`, `modules/push/queue.ts`. **Rule**: while both servers exist, exactly one schedules.

## 1. Protocol (unchanged)

- `job_definitions` is seeded at start: `INSERT … ON CONFLICT (name) DO UPDATE SET schedule, description, updated_at` — **`enabled` is never overwritten** (staff control it).
- On every tick the job's `enabled` is read from the database. Not at boot.
- `job_runs` gets a row **when the job starts**; on finish it is updated with `finished_at`, `outcome` (`success` | `failure`), `items_processed`, and on failure `error` (≤ 500 chars). A crash leaves `finished_at` NULL on purpose.
- A failing job is recorded and the exception does not escape the scheduler. `last_run_at` moves on success.
- `runJob(name)` is callable by an operator or a test without waiting for the cron tick.
- In test mode no cron ticks fire.
- .NET adds: an in-process overlap guard, and a session-level advisory lock per job name on a dedicated `NpgsqlConnection` for the run (not EF: the lock belongs to a session) (defends .NET against .NET only; Node does not take it).

## 2. Jobs

| Job | Cron | Double-run safe? | Evidence |
|-----|------|------------------|----------|
| `sessions.expire` | `*/15 * * * *` | yes | idempotent `UPDATE … WHERE revoked_at IS NULL`; reason `expired` is allowed since migration 043 |
| `sessions.prune-orphans` | `0 4 * * *` | yes | idempotent `DELETE … NOT EXISTS` |
| `otp.cleanup` | `*/10 * * * *` | yes | idempotent `DELETE` |
| `denylist.prune` | `*/30 * * * *` | yes | no-op with Redis (keys expire themselves) |
| `sitemap.invalidate` | `0 * * * *` | yes | per-process cache |
| `push.prune-devices` | `0 5 * * *` | yes | idempotent `DELETE` |
| `mail.deliver` | `* * * * *` | yes | rows claimed by moving `next_attempt_at` under `FOR UPDATE SKIP LOCKED` ("two instances can drain concurrently") |
| `onboarding.auto-approve` | `*/15 * * * *` | **not established** | goes through `applyDecision`; **audit before any overlap** (T-job-audit-1) |
| `push.deliver` | `* * * * *` | yes (at-most-once) | claim `pending → sending` in one statement; unique `(notification, device)` |
| `push.receipts` | `*/15 * * * *` | **not established** | **audit before any overlap** (T-job-audit-2) |
| `marketplace-expiry` | `*/5 * * * *` | yes | idempotent `UPDATE`; predicate has **both** halves (`expires_at IS NOT NULL AND expires_at <= now()`) |
| `server-faults.prune` | `30 3 * * *` | yes | batched idempotent `DELETE`; the table's trigger floors deletion at 30 days |

Even where a job is double-run safe, two servers doing the work every minute is waste and noise in `job_runs`. Single ownership is the rule; safety is the backstop.

## 3. Queues

| Node today | .NET |
|-----------|------|
| pg-boss `media.video-derivatives` (`singletonKey = assetId`, `retryLimit 2`, `retryDelay 30 s`, backoff, `expireInSeconds 600`, `teamSize 1`) | **not ported.** Work is derived from table state: an in-process `Channel` kicks at once; a one-minute sweep claims `processing` assets with `FOR UPDATE SKIP LOCKED`. Retries: attempts counted, `not_before` with backoff, a failed asset gets `failed` + reason, never stays `processing`. One transcode at a time per host. `processVideoJob` already locks the asset and writes and charges only the files that are missing, so a .NET worker and a Node worker may meet on one asset without corrupting it |
| pg-boss `push.dispatch` (a kick whose only action is `runJob('push.deliver')`) | **dropped.** The `push.deliver` job runs every minute and picks up anything a lost kick would have; the staff send returns 202 as today |

Cutover for queues: before moving video work, wait until `pgboss.job` has no `created`/`active` rows for `media.video-derivatives`; assets still `processing` afterwards are picked up by the .NET sweep.

## 4. Ownership

| Server | Setting | Effect |
|--------|---------|--------|
| Node | scheduler on (today) | runs all jobs |
| .NET | `JOBS_ENABLED` **unset** | seeds nothing, schedules nothing, logs that it did not |
| .NET | `JOBS_ENABLED=true` | seeds `job_definitions`, schedules |

Order of events at the switch: stop Node's scheduler (stop the Node process, or deploy a Node build with scheduling off) → set `JOBS_ENABLED=true` → restart .NET → check `job_runs` for overlapping starts. Rollback is the reverse order. `job_definitions.enabled = false` still stops a job on both servers.

## 5. Checks

- `JobRegistryTests`: the 12 names, crons and descriptions equal `PLATFORM_JOBS`.
- `JobProtocolTests`: seed leaves `enabled` alone; a disabled job writes no run; a crashed job leaves `finished_at` NULL; a failing job records `failure` and the scheduler survives.
- `JobOverlapCheck` (harness, staging): no two `job_runs` of one `job_name` overlap in time after the switch.
