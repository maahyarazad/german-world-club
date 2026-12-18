import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { configTables } from './gen-config-tables.ts'
import { envFile } from './gen-env-file.ts'
import { constants } from './gen-constants.ts'
import { migrationsAndSms } from './gen-migrations-sms.ts'
import { permissions } from './gen-permissions.ts'
import { problems } from './gen-problems.ts'
import { surfaces } from './gen-surfaces.ts'
import { vectors } from './gen-vectors.ts'
import { authVectors } from './gen-auth-vectors.ts'
import { mail } from './gen-mail.ts'
import type { GeneratedFile, Generator } from './types.ts'

// `npm run export`        runs every generator and writes into the real folders.
// `npm run export:check`  runs every generator with its output redirected to a temp directory, then compares each
//                         produced file BYTE FOR BYTE with the committed one, and the two file lists. It does not
//                         use git: `git diff` passes for a file that is fresh but unstaged, misses one that was
//                         generated and never added, and says nothing about a stale file nobody regenerates.
//
// A generator returns its files and never writes (types.ts); only this file writes or compares, so both modes run
// the same code and the check cannot pass because a generator wrote somewhere the check did not look.

/** Every generator. A task that adds one adds it here, and the check then covers its output too. */
const GENERATORS: readonly Generator[] = [problems, permissions, constants, configTables, migrationsAndSms, surfaces, vectors, envFile, authVectors, mail]

/** The folders this script owns, relative to dotnet-server/. */
const MANAGED = ['contracts-generated', 'src/Gwc.Server/Generated']

/** Inside a managed folder but not ours: the EF model is checked by tools/Gwc.ModelTool's own `check` (T018). */
const NOT_OURS_PREFIXES = ['src/Gwc.Server/Generated/Model/']

/**
 * Committed files in a managed folder that are RECORDED by something other than a generator, so they are neither
 * produced nor stale. Adding a file here is a decision and shows up in a diff.
 */
const RECORDED = new Set([
  'contracts-generated/shapes.node.json', // copied from .shapes/node.json by `npm run shapes:baseline`; regenerating it is a human decision
  'contracts-generated/vectors/csrf.json', // recorded by spike S5b from @fastify/csrf-protection
  'contracts-generated/vectors/argon2.json', // recorded by the Argon2 library spike (S4)
])

// `--root <dir>` points the script at another copy of the managed folders. The only caller is the .NET test that proves
// `export:check` can FAIL: it tampers with a copy and never with the real tree, which parallel tests are reading.
const rootFlag = process.argv.indexOf('--root')
if (rootFlag >= 0 && !process.argv[rootFlag + 1]) throw new Error('--root needs a directory')
const dotnetRoot = rootFlag >= 0 ? resolve(process.argv[rootFlag + 1]!) : resolve(import.meta.dirname, '../..')

const posix = (p: string) => p.split(sep).join('/')
const isNotOurs = (p: string) => NOT_OURS_PREFIXES.some((x) => p.startsWith(x))
const isManaged = (p: string) => MANAGED.some((m) => p.startsWith(m + '/'))

async function collect(): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>()
  const owner = new Map<string, string>()
  for (const g of GENERATORS) {
    const files: GeneratedFile[] = await g.generate()
    for (const f of files) {
      if (f.path.includes('..') || f.path.startsWith('/') || f.path.includes('\\')) throw new Error(`${g.name}: unsafe path '${f.path}'`)
      if (!isManaged(f.path) || isNotOurs(f.path)) throw new Error(`${g.name}: '${f.path}' is outside the folders this script manages (${MANAGED.join(', ')})`)
      if (RECORDED.has(f.path)) throw new Error(`${g.name}: '${f.path}' is a recorded file, not a generated one`)
      if (owner.has(f.path)) throw new Error(`${g.name} and ${owner.get(f.path)} both produce '${f.path}'`)
      owner.set(f.path, g.name)
      out.set(f.path, f.bytes)
    }
  }
  return out
}

/** Every committed file under the managed folders that this script is responsible for. */
function listCommitted(): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else {
        const rel = posix(relative(dotnetRoot, full))
        if (!isNotOurs(rel) && !RECORDED.has(rel)) found.push(rel)
      }
    }
  }
  for (const m of MANAGED) walk(join(dotnetRoot, m))
  return found.sort()
}

function writeFiles(root: string, files: Map<string, Uint8Array>): void {
  for (const [path, bytes] of files) {
    const target = resolve(root, path)
    if (!target.startsWith(root + sep)) throw new Error(`refusing to write outside ${root}: ${path}`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
}

async function check(): Promise<number> {
  const generated = await collect()
  // Redirect: the produced bytes go to a temp directory and are read back from there, so the check compares what
  // actually lands on disk (encoding, newlines) and not an in-memory buffer.
  const temp = mkdtempSync(join(tmpdir(), 'gwc-export-check-'))
  try {
    writeFiles(temp, generated)
    const problemsFound: string[] = []
    for (const path of [...generated.keys()].sort()) {
      const committed = join(dotnetRoot, path)
      if (!existsSync(committed)) {
        problemsFound.push(`missing:  ${path} is generated but is not in the tree (run \`npm run export\` and add it)`)
        continue
      }
      if (!Buffer.from(readFileSync(committed)).equals(Buffer.from(readFileSync(join(temp, path))))) {
        problemsFound.push(`stale:    ${path} differs from what its generator produces now (run \`npm run export\`)`)
      }
    }
    for (const path of listCommitted()) {
      if (!generated.has(path)) problemsFound.push(`extra:    ${path} is committed but no generator produces it (delete it, or list it in RECORDED if something else records it)`)
    }
    if (problemsFound.length > 0) {
      console.error(`export:check FAILED: ${problemsFound.length} problem(s)\n` + problemsFound.map((p) => '  ' + p).join('\n'))
      return 1
    }
    console.log(`export:check ok: ${generated.size} generated file(s) are byte-identical to the tree, and no committed file is orphaned`)
    return 0
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

async function write(): Promise<number> {
  const generated = await collect()
  let changed = 0
  for (const [path, bytes] of generated) {
    const target = join(dotnetRoot, path)
    if (existsSync(target) && Buffer.from(readFileSync(target)).equals(Buffer.from(bytes))) continue
    changed++
  }
  writeFiles(dotnetRoot, generated)
  let removed = 0
  for (const path of listCommitted()) {
    if (!generated.has(path)) {
      rmSync(join(dotnetRoot, path))
      removed++
      console.log(`removed stale ${path}`)
    }
  }
  console.log(`export: ${generated.size} file(s) generated, ${changed} changed, ${removed} stale removed`)
  return 0
}

const mode = process.argv.includes('--check') ? 'check' : 'write'
process.exitCode = await (mode === 'check' ? check() : write())
