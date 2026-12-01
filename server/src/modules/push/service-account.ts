import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/**
 * The Firebase service account FCM sends with (feature 044).
 *
 * A key file is read **only** when `FCM_SERVICE_ACCOUNT_FILE` names it. There
 * is deliberately no default path: a key sitting in `server/` would otherwise
 * turn every test run and every laptop into a sender of real pushes, which is
 * what the logging transport exists to prevent.
 *
 * Nothing here ever puts the file's contents in an error message — only its
 * path — because boot errors end up in logs.
 */
export type ServiceAccount = { projectId: string; clientEmail: string; privateKey: string }

/** `server/`, whatever the process's working directory is. */
const SERVER_ROOT = new URL('../../../', import.meta.url)

export const resolveServiceAccountPath = (path: string) =>
  isAbsolute(path) ? path : resolve(SERVER_ROOT.pathname, path)

export function readServiceAccount(path: string): ServiceAccount {
  const full = resolveServiceAccountPath(path)
  if (!existsSync(full)) throw new Error(`FCM_SERVICE_ACCOUNT_FILE: no file at ${full}`)
  let json: Record<string, unknown>
  try {
    json = JSON.parse(readFileSync(full, 'utf8'))
  } catch {
    throw new Error(`FCM_SERVICE_ACCOUNT_FILE: ${full} is not valid JSON`)
  }
  const { type, project_id: projectId, client_email: clientEmail, private_key: privateKey } = json
  if (
    type !== 'service_account' ||
    typeof projectId !== 'string' || typeof clientEmail !== 'string' || typeof privateKey !== 'string'
  ) {
    throw new Error(`FCM_SERVICE_ACCOUNT_FILE: ${full} is not a Firebase service-account key`)
  }
  return { projectId, clientEmail, privateKey }
}
