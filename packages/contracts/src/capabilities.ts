import { z } from 'zod'
import { FLAGS, MODULES } from './permissions.ts'
import type { Flag, Module } from './permissions.ts'

/**
 * The capability snapshot: what a client may *display*.
 *
 * Imported by the server (to serialize `GET /auth/session`) and by the console
 * (to derive its navigation), so a module renamed in one place is a type error
 * in the other rather than an empty sidebar in production — Constitution
 * Principle I.
 *
 * This is NOT an authorization decision and must never be used as one. The
 * server re-checks every operation against live state; a client that trusted
 * this object would be the only barrier to an action, which is precisely the
 * defect Principle I exists to prevent. See
 * specs/003-web-console/contracts/capability-api.md.
 */

/** One module's five flags. */
export const moduleGrantSchema = z.object(
  Object.fromEntries(FLAGS.map((flag) => [flag, z.boolean()])),
)

/**
 * Only modules where at least one flag is true.
 *
 * Absence is denial — the same rule the permission tables use — so shipping
 * nineteen all-false objects would be noise that says exactly nothing, and
 * would invite a client to render a sidebar entry for every module in
 * existence.
 */
export const grantedModulesSchema = z.partialRecord(z.enum(MODULES), moduleGrantSchema)

/**
 * Modules that have a working server surface *today*.
 *
 * The permission matrix declares nineteen modules; the API serves a handful of
 * them. Without this list the console would have to hard-code which ones work,
 * and that list would drift from the server the moment a module landed. With
 * it, a module the principal holds a grant on but that has no endpoint renders
 * as "noch nicht verfügbar" — visible and honest rather than a dead link
 * (SC-001).
 */
export const availableModulesSchema = z.array(z.enum(MODULES))

const staffSession = z.object({
  kind: z.literal('staff'),
  id: z.string().uuid(),
  displayName: z.string().nullable(),
  isSuperadmin: z.boolean(),
  modules: grantedModulesSchema,
  available: availableModulesSchema,
})

/**
 * An organisation principal — a club merchant or a corporate club partner.
 *
 * They hold no module matrix. Their reach is their own organisation and their
 * role within it, which is why `organisationId` is on the snapshot: every
 * query they make is scoped to it, enforced against the loaded target inside
 * the transaction because a route-level audience cannot express "yours".
 */
const organisationSession = z.object({
  kind: z.enum(['merchant', 'partner']),
  id: z.string().uuid(),
  displayName: z.string().nullable(),
  organisationId: z.string().uuid(),
  organisationName: z.string(),
  organisationStatus: z.enum(['pending', 'active', 'suspended', 'ended']),
  role: z.enum(['owner', 'manager', 'staff']),
  available: availableModulesSchema,
})

export const sessionResponseSchema = z.discriminatedUnion('kind', [
  staffSession,
  organisationSession,
])

/** Principal kinds the console routes on. `member` comes from `/auth/me`. */
export const CONSOLE_KINDS = Object.freeze(['member', 'staff', 'merchant', 'partner'] as const)

/** Principal kinds the console routes on, as a union. */
export type ConsoleKind = (typeof CONSOLE_KINDS)[number]

/**
 * Where each principal kind lands after sign-in.
 *
 * Held here rather than in the client so the server and the console agree on
 * one answer. The server still never *tells* the client which URL to visit —
 * it answers with the principal kind and the client maps it — so a tampered
 * response cannot redirect a staff member anywhere.
 */
export const HOME_FOR_KIND = Object.freeze({
  // Threads, not the area's index (which is the marketplace): a member lands on
  // the club's conversation (feature 047).
  member: '/konsole/mitglied/threads',
  staff: '/konsole/admin',
  // The club offers list ("Offers" in the sidebar), not "Manage Offers"
  // (`angebote`) and not the organisation home.
  merchant: '/konsole/merchant/angebote-entdecken',
  partner: '/konsole/partner',
})

/**
 * A session snapshot as the helpers below read it.
 *
 * Deliberately wider than `SessionResponse`: these three run against whatever
 * the client currently holds, which may be null before sign-in resolves or a
 * non-staff principal with no module matrix at all. Typing the parameter as
 * `SessionResponse` would be a claim the call sites cannot honour.
 */
export type GrantSnapshot =
  | { kind: string; modules?: Partial<Record<Module, Partial<Record<Flag, boolean>>>>; available?: readonly Module[] }
  | null
  | undefined

/** True when the snapshot grants `flag` on `module`. Absence is denial. */
export function hasGrant(snapshot: GrantSnapshot, module: Module, flag: Flag): boolean {
  if (!snapshot || snapshot.kind !== 'staff') return false
  return snapshot.modules?.[module]?.[flag] === true
}

/** True when the principal holds any flag at all on `module`. */
export function hasAnyGrant(snapshot: GrantSnapshot, module: Module): boolean {
  if (!snapshot || snapshot.kind !== 'staff') return false
  const grant = snapshot.modules?.[module]
  return grant ? FLAGS.some((flag) => grant[flag] === true) : false
}

/** True when the server can actually serve `module` yet (SC-001). */
export function isAvailable(snapshot: GrantSnapshot, module: Module): boolean {
  return Array.isArray(snapshot?.available) && snapshot.available.includes(module)
}

// ---------------------------------------------------------------------------
// Types (feature 007). Derived from the schemas above so there is still exactly
// one definition per shape while both exist. T086 removes the schemas and these
// become the definition.
// ---------------------------------------------------------------------------

export type ModuleGrant = z.infer<typeof moduleGrantSchema>
export type GrantedModules = z.infer<typeof grantedModulesSchema>
export type AvailableModules = z.infer<typeof availableModulesSchema>
export type SessionResponse = z.infer<typeof sessionResponseSchema>
