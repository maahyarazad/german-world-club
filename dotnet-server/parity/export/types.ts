// A generator RETURNS its files and never writes them. Only run-all.ts writes (`npm run export`) or compares
// (`npm run export:check`), so the same code path produces the bytes in both modes and the check cannot pass
// because a generator wrote somewhere the check did not look.
export type GeneratedFile = {
  /** Path relative to dotnet-server/, with forward slashes, e.g. `contracts-generated/problems.json`. */
  readonly path: string
  readonly bytes: Uint8Array
}

export type Generator = {
  /** A short name for messages: `problems`, `permissions`, ... */
  readonly name: string
  readonly generate: () => GeneratedFile[] | Promise<GeneratedFile[]>
}
