/**
 * Prints a fresh Ed25519 key pair as `JWT_PRIVATE_KEY=...` / `JWT_PUBLIC_KEY=...` lines (newlines written as `\n`, which both servers'
 * `.env` loaders read), for a scratch server that should not use the public test pair.
 *
 *   node tools/make-test-keys.ts > /tmp/keys.env
 *
 * Writes nothing itself and reads nothing: the output is the only effect. Never put a key made here in a real deployment's
 * environment: a key that has been through a terminal and a shell history is a test key.
 */
import { generateKeyPairSync } from 'node:crypto'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const oneLine = (pem: string): string => pem.trim().replace(/\n/g, '\\n')
process.stdout.write(`JWT_PRIVATE_KEY=${oneLine(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string)}\n`)
process.stdout.write(`JWT_PUBLIC_KEY=${oneLine(publicKey.export({ type: 'spki', format: 'pem' }) as string)}\n`)
