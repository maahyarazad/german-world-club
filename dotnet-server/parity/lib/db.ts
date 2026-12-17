/**
 * The scratch database, and the ports of `server/tests/helpers/auth.ts` that a black-box suite needs: `createMember`, `createAdmin`,
 * `grant` and `signIn`.
 *
 * THE GUARD. Everything here inserts and deletes rows, so it refuses any database whose name does not contain `test` or `scratch`
 * (case-insensitive): the same rule, in the same words, as `DbFixture` on the .NET side and `Needs.HasScratchDatabase`. A suite
 * connects through `scratchPool()` only, and that is the only place a `pg.Pool` is created, so the guard cannot be walked around by
 * a suite that builds its own.
 */
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { requireBase } from './servers.ts'

export const PASSWORD = 'correct-horse-battery'

/**
 * argon2id of {@link PASSWORD} at Node's own parameters (19456 KiB, 2 passes, 1 lane; `server/src/modules/auth/passwords.ts`), made by that
 * module's library, so a member created here signs in against either server without this project needing the native `argon2` package.
 */
export const PASSWORD_HASH = '$argon2id$v=19$m=19456,p=1,t=2$vojMGqjF2nsnmlwFmQ5Y0g$ZOfUM0A5hY6RUPo6poUHi9oETmHUyhkEy4625WdKVaA'

/** The city a test member lives in unless a test says otherwise (every member route answers 403 `city-required` without one). */
export const DEFAULT_TEST_CITY = 'dubai-ae'

export const FLAGS = ['read', 'write', 'edit', 'delete', 'status'] as const
export type Flag = (typeof FLAGS)[number]

// ---------------------------------------------------------------------------------------------------------------------------------
// The guard

/** The reason `DATABASE_URL` cannot be used, or `null` when it names a scratch database. */
export function scratchDatabaseProblem(url: string | undefined = process.env.DATABASE_URL): string | null {
  if (url === undefined || url.trim() === '') return 'DATABASE_URL is not set'
  let name: string
  try { name = decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) } catch { return 'DATABASE_URL is not a URL' }
  if (/test|scratch/i.test(name)) return null
  return "DATABASE_URL is not set to a database whose name contains 'test' or 'scratch'"
}

export const hasScratchDatabase = (): boolean => scratchDatabaseProblem() === null

let pool: pg.Pool | undefined

/** The one pool, created after the guard has passed. Throws (never connects) when the database is not a scratch one. */
export function scratchPool(): pg.Pool {
  const problem = scratchDatabaseProblem()
  if (problem !== null) throw new Error(`Refusing to open the database: ${problem}. A parity suite inserts and deletes rows, so it only runs against a scratch database.`)
  pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 })
  return pool
}

export async function closeScratchPool(): Promise<void> {
  const p = pool
  pool = undefined
  await p?.end()
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Passwords

/** Hashes with the repository's `argon2` (read-only, resolved from the repo's `node_modules`), at Node's own parameters. */
export async function hashPassword(plaintext: string): Promise<string> {
  if (plaintext === PASSWORD) return PASSWORD_HASH
  const here = dirname(fileURLToPath(import.meta.url))
  const require = createRequire(resolve(here, '../../../server/package.json'))
  let argon2: { hash(p: string, o: object): Promise<string>; argon2id: number }
  try { argon2 = require('argon2') } catch {
    throw new Error("hashPassword needs the repository's `argon2` package for any password but the default one: run `npm ci` in the repository root, or pass `passwordHash`.")
  }
  return argon2.hash(plaintext, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Rows

const TEST_EMAIL = (prefix: string): string => `${prefix}-${randomUUID()}@test.invalid`

export type CreateMemberOptions = {
  email?: string; password?: string; status?: string; emailConfirmed?: boolean; mobile?: string | null; mobileVerified?: boolean
  passwordResetRequired?: boolean; passwordHash?: string | null; permissions?: Record<string, boolean>; handle?: string | null
  displayName?: string
  /** `null` is the Member who has not chosen a city yet. Never loosen the gate to keep a fixture working. */
  city?: string | null
  cityChosenAt?: Date
}

export async function giveMemberCity(memberId: string, cityId: string = DEFAULT_TEST_CITY, chosenAt?: Date): Promise<void> {
  await scratchPool().query(
    `INSERT INTO member_cities (member_id, city_id, chosen_at)
     VALUES ($1, $2, COALESCE($3::timestamptz, now()))
     ON CONFLICT (member_id) DO UPDATE SET city_id = EXCLUDED.city_id`,
    [memberId, cityId, chosenAt ?? null],
  )
}

export async function createMember(o: CreateMemberOptions = {}): Promise<{ id: string; email: string; password: string }> {
  const password = o.password ?? PASSWORD
  const hash = o.passwordHash !== undefined ? o.passwordHash : await hashPassword(password)
  const city = o.city === undefined ? DEFAULT_TEST_CITY : o.city
  const { rows } = await scratchPool().query<{ id: string; email: string }>(
    `INSERT INTO members (email, password_hash, password_reset_required, status,
                          email_confirmed_at, mobile, mobile_verified_at, permissions, display_name, handle)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, email`,
    [
      o.email ?? TEST_EMAIL('member'), hash, o.passwordResetRequired ?? false, o.status ?? 'active',
      o.emailConfirmed === false ? null : new Date(), o.mobile ?? null, o.mobileVerified ? new Date() : null,
      JSON.stringify(o.permissions ?? {}), o.displayName ?? 'Test Member', o.handle ?? null,
    ],
  )
  const member = rows[0]!
  if (city !== null) await giveMemberCity(member.id, city, o.cityChosenAt)
  return { ...member, password }
}

export type GrantFlags = true | Partial<Record<Flag, boolean>>

export async function grant(adminId: string, module: string, flags: GrantFlags): Promise<void> {
  const set: Partial<Record<Flag, boolean>> = flags === true ? Object.fromEntries(FLAGS.map((f) => [f, true])) : flags
  await scratchPool().query(
    `INSERT INTO admin_permissions (admin_user_id, module, can_read, can_write, can_edit, can_delete, can_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (admin_user_id, module) DO UPDATE
       SET can_read = EXCLUDED.can_read, can_write = EXCLUDED.can_write,
           can_edit = EXCLUDED.can_edit, can_delete = EXCLUDED.can_delete,
           can_status = EXCLUDED.can_status, updated_at = now()`,
    [adminId, module, !!set.read, !!set.write, !!set.edit, !!set.delete, !!set.status],
  )
}

export async function createAdmin(o: {
  email?: string; password?: string; isAdmin?: boolean; isSuperadmin?: boolean; isActive?: boolean; displayName?: string; grants?: Record<string, GrantFlags>
} = {}): Promise<{ id: string; email: string; password: string }> {
  const password = o.password ?? PASSWORD
  const { rows } = await scratchPool().query<{ id: string; email: string }>(
    `INSERT INTO admin_users (email, password_hash, is_admin, is_superadmin, is_active, display_name)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email`,
    [o.email ?? TEST_EMAIL('admin'), await hashPassword(password), o.isAdmin ?? true, o.isSuperadmin ?? false, o.isActive ?? true, o.displayName ?? 'Test Admin'],
  )
  const admin = rows[0]!
  for (const [module, flags] of Object.entries(o.grants ?? {})) await grant(admin.id, module, flags)
  return { ...admin, password }
}

/**
 * Starts a session row for an account and returns its id: the thing a minted token's `sid` must name. One active session per account
 * (members: per device) is a partial unique index, so a second call supersedes the first, as a second sign-in would.
 */
export async function createSession(accountId: string, accountKind: 'member' | 'admin' | 'merchant' | 'partner'): Promise<string> {
  const db = scratchPool()
  await db.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'superseded'
      WHERE account_id = $1 AND account_kind = $2 AND revoked_at IS NULL`,
    [accountId, accountKind],
  )
  const { rows } = await db.query<{ id: string }>(`INSERT INTO sessions (account_id, account_kind) VALUES ($1, $2) RETURNING id`, [accountId, accountKind])
  return rows[0]!.id
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sign in, over HTTP

export type SignInResult = { status: number; body: unknown; setCookies: string[]; headers: Headers }

/** Signs in through the real endpoint of the server under test and returns whatever the client would hold. */
export async function signIn(email: string, password: string = PASSWORD, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<SignInResult> {
  const response = await fetch(`${requireBase()}/auth/sign-in`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ email, password, ...extra }),
  })
  const text = await response.text()
  let body: unknown = text
  try { body = text === '' ? null : JSON.parse(text) } catch { /* not JSON: the text is the body */ }
  return { status: response.status, body, setCookies: response.headers.getSetCookie(), headers: response.headers }
}
