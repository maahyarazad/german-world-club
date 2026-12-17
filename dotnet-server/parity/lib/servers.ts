/**
 * Which server a suite talks to.
 *
 * `BASE_URL` is the server UNDER TEST: the same suite runs once against Node and once against dotnet-server, and the two runs are
 * compared afterwards (`npm run shapes`). `NODE_URL` and `DOTNET_URL` are for the tools and suites that need BOTH at once (the golden
 * header recorder takes `NODE_URL`; a side-by-side comparison takes both).
 *
 * A parity suite signs members in, creates rows and sends malformed requests. Pointed at a real deployment that is an attack on it, so
 * a target that is not on this machine or a private network is REFUSED unless `PARITY_ALLOW_REMOTE=1` says otherwise, on purpose.
 */

export type Label = 'node' | 'dotnet'

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4 === null) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** Normalises a server URL (no trailing slash) and refuses a remote one. Returns `undefined` for an unset variable. */
export function serverUrl(name: string, value: string | undefined = process.env[name]): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${name} is not a URL: ${JSON.stringify(value)}`) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${name} must be an http(s) URL`)
  if (!isPrivateHost(url.hostname) && process.env.PARITY_ALLOW_REMOTE !== '1') {
    throw new Error(
      `${name} points at ${url.hostname}, which is not this machine or a private network. A parity run creates accounts and sends malformed ` +
      'requests: it is for a scratch server only. Set PARITY_ALLOW_REMOTE=1 only if you are certain this one is meant to take it.',
    )
  }
  return url.origin + url.pathname.replace(/\/+$/, '')
}

/**
 * `PARITY_BASE_URL` first, then `BASE_URL`. Inside Vitest `BASE_URL` is Vite's "/" whatever the command line said (vitest.config.ts hands the
 * real one over as `PARITY_BASE_URL`), so `BASE_URL` is read only when it is an absolute http(s) URL: a tool run with plain `node` gets it
 * as documented, and a test worker never mistakes "/" for a server.
 */
function baseUrlFromEnvironment(): string | undefined {
  const explicit = process.env.PARITY_BASE_URL
  if (explicit !== undefined && explicit.trim() !== '') return serverUrl('PARITY_BASE_URL', explicit)
  const plain = process.env.BASE_URL
  return plain !== undefined && /^https?:\/\//i.test(plain) ? serverUrl('BASE_URL', plain) : undefined
}

export const BASE_URL: string | undefined = baseUrlFromEnvironment()
export const NODE_URL: string | undefined = serverUrl('NODE_URL')
export const DOTNET_URL: string | undefined = serverUrl('DOTNET_URL')

/** Which server `BASE_URL` is; recorded shapes go to `.shapes/<label>.json`. */
export const LABEL: Label | undefined = ((): Label | undefined => {
  const value = process.env.PARITY_LABEL
  if (value === undefined || value === '') return undefined
  if (value !== 'node' && value !== 'dotnet') throw new Error(`PARITY_LABEL must be "node" or "dotnet", not ${JSON.stringify(value)}`)
  return value
})()

/** The url a suite sends to. Throws, naming the variable, rather than letting `fetch('undefined/...')` fail obscurely. */
export function requireBase(): string {
  if (BASE_URL === undefined) throw new Error('BASE_URL is not set (give it as BASE_URL=http://127.0.0.1:<port> on the command line): start a server (Node with NODE_ENV=test on a scratch database, or dotnet-server) and set BASE_URL=http://127.0.0.1:<port>')
  return BASE_URL
}
