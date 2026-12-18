/**
 * Records contracts-generated/vectors/argon2.json with the `argon2` package Node uses. Not a generator: every hash carries a random salt, so a
 * re-run differs and `export:check` could never pass. The file is listed in RECORDED (export/run-all.ts); run this by hand only to refresh it.
 *   node tools/record-argon2.ts
 */
import argon2 from '../../../node_modules/argon2/argon2.cjs'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const CASES: readonly { name: string; password: string; options: Record<string, unknown> | null; note: string }[] = [
  { name: 'club-parameters', password: 'correct horse battery staple', options: { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }, note: 'what Node writes today (m=19456,t=2,p=1)' },
  { name: 'non-ascii', password: 'pässwörd-日本語-🔑', options: { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }, note: 'UTF-8 bytes, not code units' },
  { name: 'library-defaults', password: 'hunter2', options: null, note: 'the package defaults (m=65536,t=3,p=4): a row hashed before the club chose its own' },
]

const vectors = []
for (const c of CASES) vectors.push({ name: c.name, password: c.password, hash: await (c.options ? argon2.hash(c.password, c.options) : argon2.hash(c.password)), note: c.note, valid: true })
vectors.push({ name: 'legacy-md5', password: 'anything', hash: '5f4dcc3b5aa765d61d8327deb882cf99', note: 'an unsalted MD5 from the old system: never verified, the account resets', valid: false })
vectors.push({ name: 'wrong-password', password: 'not-the-password', hash: vectors[0]!.hash, note: 'a correct hash and the wrong password', valid: false })

writeFileSync(resolve(import.meta.dirname, '../../contracts-generated/vectors/argon2.json'), JSON.stringify({ note: 'Recorded from the argon2 npm package by parity/tools/record-argon2.ts.', vectors }, null, 2) + '\n')
console.log(`recorded ${vectors.length} vectors`)
