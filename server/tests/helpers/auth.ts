import { randomUUID } from 'node:crypto'
import { buildApp } from '../../src/app.ts'
import { createFixtureContentSource } from '../../src/modules/public/content.ts'
import { hashPassword } from '../../src/modules/auth/passwords.ts'
import { resetReferrals } from './db.ts'
import { MODULES, FLAGS } from '@gwc/contracts/permissions'
import type { Pool } from 'pg'
import type { Module, Flag } from '@gwc/contracts/permissions'
import type { GwcApp } from '../../src/app.ts'

/**
 * Shared scaffolding for the authorization suites.
 *
 * The app is built through the same `buildApp` seam every other suite uses, so
 * these tests exercise the real plugin chain — the posture gate, the deadline
 * signal, the audit writer — rather than a hand-assembled subset that could
 * drift from what actually boots.
 */

export const PASSWORD = 'correct-horse-battery'

export async function buildAuthApp() {
  const app = await buildApp({ contentSource: createFixtureContentSource([]) })
  await app.ready()
  return app
}

/** Truncate everything these suites write, in dependency order. */
export async function resetAuthTables(pool: Pool) {
  await pool.query(`
    TRUNCATE refresh_tokens, sessions, member_devices, otp_challenges, device_approvals,
             admin_permissions, password_reset_tokens, audit_log RESTART IDENTITY CASCADE`)
  // Members gained dependents in feature 008. owner_id and sender_id are
  // ON DELETE RESTRICT — correct, because members are never deleted in
  // production, only transitioned (§12 rule 4) — so the member delete below
  // fails unless these go first. CASCADE reaches their own dependents.
  await pool.query(`
    TRUNCATE marketplace_listings, conversations, marketplace_terms_acceptances
             RESTART IDENTITY CASCADE`)
  // Feature 009's member-referencing tables, for the same reason.
  await pool.query(`
    TRUNCATE membership_applications, thread_posts, thread_likes, thread_reposts,
             member_follows, thread_reports, event_registrations, mail_outbox
             RESTART IDENTITY CASCADE`)
  // Feature 010's. TRUNCATE fires no row triggers, which is why the
  // append-only guards on member_designations and thread_post_media do not
  // need suspending here — they refuse DELETE, not TRUNCATE.
  await pool.query(`
    TRUNCATE thread_post_media, thread_post_mentions, member_blocks, member_mutes,
             member_activity_cursor, member_links, member_avatars, member_designations, organisation_profiles
             RESTART IDENTITY CASCADE`)
  // Feature 013's. member_id is ON DELETE RESTRICT, same reason as above —
  // gwc_cities is reference data, not per-test, so it is left alone.
  await pool.query('TRUNCATE member_profiling RESTART IDENTITY CASCADE')
  // Feature 050's. member_cities and member_city_changes point at members with ON
  // DELETE RESTRICT and refuse DELETE by trigger (a Member keeps their city; the
  // ledger is append-only), so the member delete below needs them gone first.
  // TRUNCATE fires no row trigger, which is the only way a test may empty them.
  // `cities` is reference data and is never truncated.
  await pool.query('TRUNCATE member_city_changes, member_cities')
  // A merchant organisation's standing per city, and who is assigned which. Left behind by one suite they
  // would fill the next one's staff queue; `cities` itself is reference data and is never truncated.
  await pool.query('TRUNCATE offer_cities, organisation_user_cities, organisation_cities')
  // Feature 018's. referrals point at members, and links, reversals and rates
  // at admin_users, all ON DELETE RESTRICT — so they go before the deletes
  // below, through the one helper that knows to restore the initial rate.
  await resetReferrals(pool)
  // admin_users guards the last active superadmin (§11). A suite that made one
  // *is* the last one in a clean test database, so tearing it down trips the
  // trigger. Suspend it for the teardown only — the rule stays armed for every
  // assertion, which is where it has to hold.
  await pool.query(`ALTER TABLE admin_users DISABLE TRIGGER admin_users_superadmin_guard`)
  await pool.query('DELETE FROM admin_users WHERE email LIKE $1', ['%@test.invalid'])
  await pool.query(`ALTER TABLE admin_users ENABLE TRIGGER admin_users_superadmin_guard`)
  // members refuses DELETE by design (§12.4), so test members are disabled
  // rather than removed — which is itself a useful reminder of the rule.
  await pool.query(`ALTER TABLE members DISABLE TRIGGER members_refuse_delete`)
  await pool.query('DELETE FROM members WHERE email LIKE $1', ['%@test.invalid'])
  await pool.query(`ALTER TABLE members ENABLE TRIGGER members_refuse_delete`)
}

export type CreateMemberOptions = {
  email?: string
  password?: string
  status?: string
  emailConfirmed?: boolean
  mobile?: string | null
  mobileVerified?: boolean
  passwordResetRequired?: boolean
  /** Pass a precomputed hash to skip argon2, or null to leave it unset. */
  passwordHash?: string | null
  permissions?: Record<string, boolean>
  /** Threads authoring requires one (feature 010); null leaves it unchosen. */
  handle?: string | null
  displayName?: string
  /**
   * The Member's city (feature 050). Every member route answers 403 `city-required`
   * until one exists, so a test member has one by default; pass `null` to be the
   * Member who has not chosen yet (the gate, the picker and the first-selection
   * tests). Never loosen the gate to keep a fixture working.
   */
  city?: string | null
  /**
   * When the city was chosen, for a test that swaps. A choice made now uses this
   * UTC month's one change, so a test that changes city passes a date in an
   * earlier month, and the ledger row the trigger writes carries it too.
   */
  cityChosenAt?: Date
}

/** The city a test member lives in unless the test says otherwise. */
export const DEFAULT_TEST_CITY = 'dubai-ae'

/**
 * Give a member their city the way the product does, through `member_cities`, so
 * the ledger trigger writes the first-selection entry. Idempotent per member:
 * a second call with another city is a swap and obeys the database's rules.
 */
export async function giveMemberCity(
  pool: Pick<Pool, 'query'>, memberId: string, cityId: string = DEFAULT_TEST_CITY, chosenAt?: Date,
) {
  await pool.query(
    `INSERT INTO member_cities (member_id, city_id, chosen_at)
     VALUES ($1, $2, COALESCE($3::timestamptz, now()))
     ON CONFLICT (member_id) DO UPDATE SET city_id = EXCLUDED.city_id`,
    [memberId, cityId, chosenAt ?? null],
  )
}

export async function createMember(pool: Pool, {
  email = `member-${randomUUID()}@test.invalid`,
  password = PASSWORD,
  status = 'active',
  emailConfirmed = true,
  mobile = null,
  mobileVerified = false,
  passwordResetRequired = false,
  passwordHash,
  permissions = {},
  displayName = 'Test Member',
  handle = null,
  city = DEFAULT_TEST_CITY,
  cityChosenAt,
}: CreateMemberOptions = {}) {
  const hash = passwordHash !== undefined ? passwordHash : await hashPassword(password)
  const { rows } = await pool.query(
    `INSERT INTO members (email, password_hash, password_reset_required, status,
                          email_confirmed_at, mobile, mobile_verified_at, permissions, display_name, handle)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, email`,
    [
      email, hash, passwordResetRequired, status,
      emailConfirmed ? new Date() : null,
      mobile, mobileVerified ? new Date() : null,
      JSON.stringify(permissions), displayName, handle,
    ],
  )
  if (city !== null) await giveMemberCity(pool, String(rows[0].id), city, cityChosenAt)
  return { ...rows[0], password }
}

export async function createAdmin(pool: Pool, {
  email = `admin-${randomUUID()}@test.invalid`,
  password = PASSWORD,
  isAdmin = true,
  isSuperadmin = false,
  isActive = true,
  displayName = 'Test Admin',
  grants = {},
} = {}) {
  const hash = await hashPassword(password)
  const { rows } = await pool.query(
    `INSERT INTO admin_users (email, password_hash, is_admin, is_superadmin, is_active, display_name)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email`,
    [email, hash, isAdmin, isSuperadmin, isActive, displayName],
  )
  const admin = rows[0]!
  // Object.entries widens the key to string; the grants map is keyed by Module.
  for (const [module, flags] of Object.entries(grants) as [Module, true | Partial<Record<Flag, boolean>>][]) {
    await grant(pool, admin.id, module, flags)
  }
  return { ...admin, password }
}

/** Grant a set of flags on one module. `true` means all five. */
export async function grant(
  pool: Pool,
  adminId: string,
  module: Module,
  flags: true | Partial<Record<Flag, boolean>>,
) {
  const set: Partial<Record<Flag, boolean>> =
    flags === true ? Object.fromEntries(FLAGS.map((f) => [f, true])) : flags
  await pool.query(
    `INSERT INTO admin_permissions (admin_user_id, module, can_read, can_write, can_edit, can_delete, can_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (admin_user_id, module) DO UPDATE
       SET can_read = EXCLUDED.can_read, can_write = EXCLUDED.can_write,
           can_edit = EXCLUDED.can_edit, can_delete = EXCLUDED.can_delete,
           can_status = EXCLUDED.can_status, updated_at = now()`,
    [adminId, module, !!set.read, !!set.write, !!set.edit, !!set.delete, !!set.status],
  )
}

export const ALL_MODULES = MODULES

/** Sign in through the real endpoint and return whatever the client would hold. */
export async function signIn(
  app: GwcApp,
  email: string,
  password: string = PASSWORD,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const response = await app.inject({
    method: 'POST', url: '/auth/sign-in', payload: { email, password, ...extra }, headers,
  })
  return { statusCode: response.statusCode, body: response.json(), cookies: response.cookies, response }
}

/** A bearer header for a freshly-minted token on a real session. */
export async function bearerFor(
  app: GwcApp,
  { accountId, accountKind }: { accountId: string; accountKind: string },
) {
  // One active session per account (FR-004) is enforced by a partial unique
  // index, so minting a second bearer for the same account has to supersede the
  // first — exactly as a real second sign-in would. Without this a suite that
  // calls bearerFor twice fails on the constraint rather than on its assertion.
  await app.pg.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'superseded'
      WHERE account_id = $1 AND account_kind = $2 AND revoked_at IS NULL`,
    [accountId, accountKind],
  )
  const { rows } = await app.pg.query(
    `INSERT INTO sessions (account_id, account_kind) VALUES ($1, $2) RETURNING id`,
    [accountId, accountKind],
  )
  const { token } = app.mintAccessToken({ accountId, sessionId: rows[0].id, audience: accountKind })
  return { authorization: `Bearer ${token}`, sessionId: rows[0].id }
}
