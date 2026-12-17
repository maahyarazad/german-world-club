import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The repository root, found from this file's own location (dotnet-server/parity/export). */
export const repoRoot = resolve(import.meta.dirname, '../../..')

/**
 * Loads a module of the Node server (or any other repository file) by path.
 *
 * It is a dynamic import with a computed specifier on purpose. `tsc` follows a static import into the other file
 * and reports that file's own type errors as ours; `server/src/config/breakers.ts` has an implicit `any` that the
 * server's own typecheck reports too (6 errors), and the rule here is that this feature never edits server/. A
 * computed specifier is not followed, so the harness describes the shape it needs with a local type instead, and
 * a wrong shape fails when the generator runs, not silently.
 */
export async function loadModule<T>(pathFromRepoRoot: string): Promise<T> {
  return (await import(pathToFileURL(resolve(repoRoot, pathFromRepoRoot)).href)) as T
}
