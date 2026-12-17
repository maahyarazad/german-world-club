import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createPublicKey, verify } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, parseSetCookie } from '../../lib/client.ts'
import { PASSWORD_HASH, scratchDatabaseProblem, scratchPool } from '../../lib/db.ts'
import { BASE_URL, isPrivateHost, serverUrl } from '../../lib/servers.ts'
import { ACCESS_CLAIMS, ACCESS_TOKEN_TTL_SECONDS, TEST_PUBLIC_KEY, buildClaims, decodeJwt, mintAccessToken, signJwt, ulid } from '../../lib/tokens.ts'

/** The harness is itself a test oracle, so it is tested: a helper that is wrong makes every suite built on it wrong in the same way on both servers. */

describe('servers', () => {
  it('accepts this machine and private networks', () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.5']) expect(isPrivateHost(host), host).toBe(true)
  })

  it('refuses everything else, including look-alikes', () => {
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '127.0.0.1.example.com', 'german-emirates-club.com']) expect(isPrivateHost(host), host).toBe(false)
  })

  it('names the variable when the URL is not usable, and strips a trailing slash', () => {
    expect(serverUrl('X', 'http://127.0.0.1:5000/')).toBe('http://127.0.0.1:5000')
    expect(serverUrl('X', undefined)).toBeUndefined()
    expect(serverUrl('X', '  ')).toBeUndefined()
    expect(() => serverUrl('BASE_URL', 'not a url')).toThrow(/BASE_URL/)
    expect(() => serverUrl('BASE_URL', 'ftp://127.0.0.1')).toThrow(/http/)
  })

  it('refuses a remote server unless told, in words that say why', () => {
    const before = process.env.PARITY_ALLOW_REMOTE
    try {
      delete process.env.PARITY_ALLOW_REMOTE
      expect(() => serverUrl('BASE_URL', 'https://api.example.com')).toThrow(/scratch server only/)
      process.env.PARITY_ALLOW_REMOTE = '1'
      expect(serverUrl('BASE_URL', 'https://api.example.com')).toBe('https://api.example.com')
    } finally {
      if (before === undefined) delete process.env.PARITY_ALLOW_REMOTE
      else process.env.PARITY_ALLOW_REMOTE = before
    }
  })
})

describe('BASE_URL under Vitest', () => {
  it('reaches a test as the address given on the command line, not as Vite\'s "/"', () => {
    // process.env.BASE_URL is "/" in here whatever was given; the harness must not depend on it.
    expect(process.env.BASE_URL).toBe('/')
    const given = process.env.PARITY_BASE_URL
    // Counter-assertion: with a real BASE_URL on the command line the worker sees it as PARITY_BASE_URL, and servers.ts uses it.
    if (given !== undefined) expect(BASE_URL).toBe(given.replace(/\/+$/, ''))
    else expect(BASE_URL).toBeUndefined() // nothing was given, so "/" was NOT taken for a server
  })
})

describe('the scratch-database guard', () => {
  const url = (name: string) => `postgres://u:p@127.0.0.1:5432/${name}`

  it('accepts a name that contains test or scratch, in any case', () => {
    for (const name of ['gwc_test', 'gwc_scratch_model', 'TEST', 'my-Scratch-db', 'gwc_test_2']) expect(scratchDatabaseProblem(url(name)), name).toBeNull()
  })

  it('refuses every other name, and a missing or broken URL', () => {
    for (const name of ['gwc', 'postgres', 'german_world_club', 'tes', 'scrat', 'production']) expect(scratchDatabaseProblem(url(name)), name).not.toBeNull()
    expect(scratchDatabaseProblem('')).toMatch(/not set/)
    // `undefined` means "read DATABASE_URL", so the variable is controlled here: whatever the shell running this has set must not matter.
    const before = process.env.DATABASE_URL
    try {
      delete process.env.DATABASE_URL
      expect(scratchDatabaseProblem(undefined)).toMatch(/not set/)
    } finally {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    }
    expect(scratchDatabaseProblem('not a url')).toMatch(/not a URL/)
  })

  it('does not open a pool for a database that is not a scratch one', () => {
    const before = process.env.DATABASE_URL
    try {
      process.env.DATABASE_URL = url('gwc_production')
      expect(() => scratchPool()).toThrow(/Refusing to open the database/)
    } finally {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    }
  })

  it('keeps the precomputed hash in the argon2id form and parameters Node writes', () => {
    expect(PASSWORD_HASH).toMatch(/^\$argon2id\$v=19\$m=19456,p=1,t=2\$/)
  })
})

describe('tokens', () => {
  const ids = { accountId: '11111111-1111-4111-8111-111111111111', sessionId: '22222222-2222-4222-8222-222222222222' }

  it('carries exactly the seven claims and nothing else', () => {
    const { claims, header } = decodeJwt(mintAccessToken({ ...ids, audience: 'member' }))

    expect(Object.keys(claims).sort()).toEqual([...ACCESS_CLAIMS].sort())
    expect(header).toEqual({ alg: 'EdDSA', typ: 'JWT' })
    expect(claims).toMatchObject({ sub: ids.accountId, sid: ids.sessionId, aud: 'member', typ: 'access' })
    expect((claims.exp as number) - (claims.iat as number)).toBe(ACCESS_TOKEN_TTL_SECONDS)
  })

  it('is signed by the key the servers verify with, and by no other', () => {
    const token = mintAccessToken({ ...ids, audience: 'admin' })
    const [h, p, s] = token.split('.') as [string, string, string]
    const check = (input: string, signature: string) => verify(null, Buffer.from(input), createPublicKey(TEST_PUBLIC_KEY), Buffer.from(signature, 'base64url'))

    expect(check(`${h}.${p}`, s)).toBe(true)
    // Counter-assertion: the same check fails for a changed payload, so `true` above is the signature and not a check that accepts anything.
    expect(check(`${h}.${Buffer.from('{"sub":"x"}').toString('base64url')}`, s)).toBe(false)
  })

  it('lets a test sign a defective set of claims on purpose', () => {
    const { claims } = decodeJwt(signJwt({ sub: 'x', extra: 1 }))
    expect(claims).toEqual({ sub: 'x', extra: 1 })
  })

  it('expires when asked to, in the past', () => {
    const claims = buildClaims({ ...ids, audience: 'member', now: Date.now() - 2 * 86_400_000 })
    expect(claims.exp * 1000).toBeLessThan(Date.now())
  })

  it('refuses a key that is not Ed25519', () => {
    const rsa = '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----'
    expect(() => signJwt({}, { privateKeyPem: rsa })).toThrow()
  })

  it('makes a ULID: 26 Crockford characters, sortable by time, and unique', () => {
    const a = ulid(1_700_000_000_000)
    const b = ulid(1_700_000_001_000)
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(a < b).toBe(true)
    expect(ulid(1_700_000_000_000)).not.toBe(a)
  })
})

describe('the client against a stub server', () => {
  const seen: { method: string; url: string; cookie?: string; csrf?: string; authorization?: string }[] = []
  let server: ReturnType<typeof createServer>
  let base = ''

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', cookie: req.headers.cookie, csrf: req.headers['x-csrf-token'] as string | undefined, authorization: req.headers.authorization })
    if (req.url === '/auth/csrf') {
      res.setHeader('set-cookie', 'gwc_csrf=secret; Path=/; HttpOnly')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ csrfToken: 'token-1' }))
    } else if (req.url === '/login') {
      res.setHeader('set-cookie', ['gwc_at=access; Path=/; HttpOnly', 'gwc_rt=refresh%20x; Path=/auth/refresh; HttpOnly'])
      res.end('{}')
    } else if (req.url === '/logout') {
      res.setHeader('set-cookie', ['gwc_at=; Path=/; Max-Age=0', 'gwc_rt=gone; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT'])
      res.end('')
    } else if (req.url === '/redirect') {
      res.statusCode = 302
      res.setHeader('location', '/elsewhere')
      res.end()
    } else {
      res.setHeader('content-type', 'text/plain')
      res.end('plain text')
    }
  }

  beforeAll(async () => {
    server = createServer(handle)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('keeps cookies, sends them back, and forgets a cookie the server deletes', async () => {
    const client = new Client(base)
    await client.get('/login')
    expect(client.cookie('gwc_at')).toBe('access')
    expect(client.cookie('gwc_rt')).toBe('refresh x') // percent-decoded on the way in, encoded on the way out
    await client.get('/anything')
    expect(seen.at(-1)?.cookie).toContain('gwc_at=access')
    expect(seen.at(-1)?.cookie).toContain('gwc_rt=refresh%20x')

    await client.get('/logout')
    expect(client.cookie('gwc_at')).toBeUndefined() // Max-Age=0
    expect(client.cookie('gwc_rt')).toBeUndefined() // an Expires in the past
  })

  it('adds the CSRF token to a cookie-borne unsafe request, once, and never to a safe one', async () => {
    const client = new Client(base)
    await client.get('/login')
    seen.length = 0

    await client.post('/thing', { a: 1 })
    await client.post('/thing', { a: 2 })
    await client.get('/thing')

    const posts = seen.filter((s) => s.method === 'POST')
    expect(posts.map((p) => p.csrf)).toEqual(['token-1', 'token-1'])
    expect(seen.filter((s) => s.url === '/auth/csrf')).toHaveLength(1) // fetched once, reused
    expect(seen.find((s) => s.method === 'GET' && s.url === '/thing')?.csrf).toBeUndefined()
  })

  it('sends no CSRF token without a cookie, with a bearer token, or when a test asks for none, and sends a wrong one when asked', async () => {
    const anonymous = new Client(base)
    await anonymous.post('/thing', {})
    expect(seen.at(-1)?.csrf).toBeUndefined()

    const signedIn = new Client(base)
    await signedIn.get('/login')
    await signedIn.post('/thing', {}, { bearer: 'abc' })
    expect(seen.at(-1)).toMatchObject({ authorization: 'Bearer abc', csrf: undefined })

    await signedIn.post('/thing', {}, { csrf: 'none' })
    expect(seen.at(-1)?.csrf).toBeUndefined()

    await signedIn.post('/thing', {}, { csrf: { token: 'wrong' } })
    expect(seen.at(-1)?.csrf).toBe('wrong')
  })

  it('does not follow a redirect, and answers text that is not JSON without failing', async () => {
    const client = new Client(base)
    const redirect = await client.get('/redirect')
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe('/elsewhere')

    const text = await client.get('/plain')
    expect(text.text).toBe('plain text')
    expect(text.json).toBeUndefined()
  })

  it('forks a second tab that shares the cookies and not their later changes', async () => {
    const one = new Client(base)
    await one.get('/login')
    const two = one.fork()
    await one.get('/logout')

    expect(two.cookie('gwc_at')).toBe('access')
    expect(one.cookie('gwc_at')).toBeUndefined()
  })
})

describe('parseSetCookie', () => {
  it('reads the name, the value and the attributes', () => {
    const c = parseSetCookie('gwc_at=abc%3D; Path=/; HttpOnly; SameSite=Lax; Max-Age=60')
    expect(c).toMatchObject({ name: 'gwc_at', value: 'abc=', deleted: false })
    expect(c.attributes.get('samesite')).toBe('Lax')
    expect(c.attributes.has('httponly')).toBe(true)
  })

  it('treats Max-Age=0 and a past Expires as a deletion', () => {
    expect(parseSetCookie('a=b; Max-Age=0').deleted).toBe(true)
    expect(parseSetCookie('a=b; Expires=Thu, 01 Jan 1970 00:00:00 GMT').deleted).toBe(true)
    expect(parseSetCookie('a=b; Expires=Fri, 01 Jan 2100 00:00:00 GMT').deleted).toBe(false)
  })
})

describe('skip', () => {
  it('names the missing requirement, and reports none when the requirements are met', async () => {
    const { whyNot } = await import('../../lib/skip.ts')
    const before = process.env.DATABASE_URL
    try {
      delete process.env.DATABASE_URL
      expect(whyNot('database')).toMatch(/DATABASE_URL is not set/)
      process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:5432/gwc_production'
      expect(whyNot('database')).toMatch(/'test' or 'scratch'/)
      process.env.DATABASE_URL = 'postgres://u:p@127.0.0.1:5432/gwc_test'
      expect(whyNot('database')).toBeNull()
      // Nothing required, nothing missing.
      expect(whyNot()).toBeNull()
    } finally {
      if (before === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = before
    }
  })
})

describe('tools/make-test-keys.ts', () => {
  const run = async () => {
    const { execFileSync } = await import('node:child_process')
    return execFileSync(process.execPath, ['tools/make-test-keys.ts'], { encoding: 'utf8', cwd: new URL('../..', import.meta.url).pathname })
  }
  const parse = (text: string) => Object.fromEntries(text.trim().split('\n').map((line) => {
    const i = line.indexOf('=')
    return [line.slice(0, i), line.slice(i + 1).replace(/\\n/g, '\n')]
  })) as { JWT_PRIVATE_KEY: string; JWT_PUBLIC_KEY: string }

  it('prints a pair that signs and verifies, one line each, and a different pair every time', async () => {
    const first = await run()
    const keys = parse(first)

    expect(first.trim().split('\n')).toHaveLength(2)
    const token = signJwt({ sub: 'x' }, { privateKeyPem: keys.JWT_PRIVATE_KEY })
    const [h, p, s] = token.split('.') as [string, string, string]
    expect(verify(null, Buffer.from(`${h}.${p}`), createPublicKey(keys.JWT_PUBLIC_KEY), Buffer.from(s, 'base64url'))).toBe(true)
    // Counter-assertion: the repository's public TEST key does not verify a token the new private key signed.
    expect(verify(null, Buffer.from(`${h}.${p}`), createPublicKey(TEST_PUBLIC_KEY), Buffer.from(s, 'base64url'))).toBe(false)

    expect(parse(await run()).JWT_PRIVATE_KEY).not.toBe(keys.JWT_PRIVATE_KEY)
  })
})
