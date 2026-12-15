import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/**
 * Feature 051 (User Stories 8 and 10): which video library plays where, kept true by reading the source.
 *
 *  - The Threads player is Video.js v10 and nothing else on the web imports it. It is loaded by a press, so a
 *    second importer that is not lazy would put its 87 kB gzip in the page every member downloads.
 *  - hls.js is gone from the web (the request: "revert the hls"), and so is the file that used it.
 *  - The ambient video of the offers and the Marketplace is the plain `<video>` of `LoopingVideo`: muted, looping,
 *    no controls. A library on it would bring a skin, a context menu and a stylesheet to a card.
 *  - The policy never allowed `blob:` for media, which only hls.js's Media Source URL needed.
 *
 * It cannot see the pages running: the manual tasks T087 and T093 do.
 */
const CLIENT = join(process.cwd())
const SRC = join(CLIENT, 'src')
const read = (path: string) => readFileSync(path, 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|js|jsx)$/.test(name) ? [path] : []
  })
}
const FILES = sourceFiles(SRC).map((path) => ({ file: relative(SRC, path).split(sep).join('/'), source: read(path) }))
const importing = (pattern: RegExp) => FILES.filter((f) => pattern.test(f.source)).map((f) => f.file)

/**
 * `import … from 'x'`, `import 'x'`, `import('x')` and `require('x')` alike: a dynamic one is still an importer.
 * A stylesheet (`x/anything.css`) is not code and is matched separately: `konsole.tsx` imports the skin's CSS, on purpose.
 */
const importOf = (spec: string) =>
  new RegExp(String.raw`(?:from\s+|import\s*\(?\s*|require\s*\(\s*)['"]${spec}(?:['"]|/(?![^'"]*\.css['"]))`)
const importsCss = (spec: string) =>
  new RegExp(String.raw`import\s+['"]${spec}/[^'"]*\.css['"]`)

describe('which player plays where, on the web', () => {
  // The scan itself is what the rest stands on: one that found nothing would pass every assertion below.
  it('walks the console’s real source (counter: it is not an empty set)', () => {
    expect(FILES.length).toBeGreaterThan(100)
    const names = FILES.map((f) => f.file)
    for (const known of ['components/ui/LoopingVideo.tsx', 'member/threads/MediaGrid.tsx', 'member/threads/ThreadVideo.tsx', 'offers/OfferPicture.tsx']) {
      expect(names, known).toContain(known)
    }
  })

  it('has exactly one importer of @videojs/react, and it is ThreadVideo (a set, so finding nothing fails)', () => {
    expect(importing(importOf('@videojs/react'))).toEqual(['member/threads/ThreadVideo.tsx'])
  })

  it('imports no part of Video.js code anywhere else, the legacy `video.js` shim included', () => {
    const others = FILES.filter((f) => f.file !== 'member/threads/ThreadVideo.tsx' && importOf('@videojs/[a-z-]+').test(f.source))
    expect(others.map((f) => f.file)).toEqual([])
    expect(importing(importOf('video.js'))).toEqual([])
  })

  it('ships the skin’s stylesheet from the entry, never from the lazily loaded player (a lazy chunk’s CSS has no nonce)', () => {
    // The set of files importing any @videojs stylesheet is exactly the entry: if ThreadVideo imported it, the
    // policy would refuse it AND Vite would reject the import, so the player would never mount (plan D28, T072).
    expect(importing(importsCss('@videojs/react'))).toEqual(['konsole.tsx'])
    expect(importing(/import\s+['"]\.\/styles\/video-player\.css['"]/)).toEqual(['konsole.tsx'])
  })

  it('has no importer of hls.js, and the component that used it is gone', () => {
    expect(importing(importOf('hls.js'))).toEqual([])
    expect(existsSync(join(SRC, 'components/ui/StreamedVideo.tsx'))).toBe(false)
    // Counter: the pattern does see a real import, in the one file it must.
    expect(importing(importOf('@videojs/react')).length).toBe(1)
  })

  it('keeps the ambient video of offers and the Marketplace free of any player library and of Threads’ player', () => {
    const generic = [
      'components/ui/LoopingVideo.tsx',
      'offers/OfferPicture.tsx',
      'offers/OfferGallery.tsx',
      'offers/Offers.tsx',
      'member/Marketplace.tsx',
      'member/MyListings.tsx',
    ]
    for (const file of generic) {
      const found = FILES.find((f) => f.file === file)
      expect(found, `${file} exists`).toBeDefined()
      const source = found!.source
      expect(source, file).not.toMatch(/@videojs\/|['"]video\.js['"]|hls\.js/)
      expect(source, file).not.toMatch(/['"][^'"]*\/ThreadVideo['"]/)
      // `smallestUrl` is a plain function of an item and may be shared; the Threads grid, which holds the player, may not.
      expect(source, file).not.toMatch(/import\s+\{[^}]*\bMediaGrid\b[^}]*\}/)
    }
  })

  it('draws LoopingVideo as a plain <video> that is muted, loops and has no controls (the generic video, FR-025)', () => {
    const source = FILES.find((f) => f.file === 'components/ui/LoopingVideo.tsx')!.source
    // The JSX element, not the word in the header comment: `<video` followed by whitespace, up to the line that closes it.
    const tag = source.match(/<video\s[\s\S]*?\n\s*\/?>/)
    expect(tag, 'a native <video> element').not.toBeNull()
    expect(tag![0]).toMatch(/\bmuted\b/)
    expect(tag![0]).toMatch(/\bloop\b/)
    expect(tag![0]).not.toMatch(/\bcontrols\b/)
    // Counter: the pattern would see controls if they were there.
    expect('<video controls muted loop>').toMatch(/\bcontrols\b/)
  })

  it('declares @videojs/react as a dependency and neither hls.js nor video.js', () => {
    const pkg = JSON.parse(read(join(CLIENT, 'package.json'))) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const all = { ...pkg.dependencies, ...pkg.devDependencies }
    expect(all['@videojs/react']).toBeDefined()
    expect(all['hls.js']).toBeUndefined()
    expect(all['video.js']).toBeUndefined()
  })

  it('never lets the policy allow blob: media (the console is served as it was before hls.js)', () => {
    const policy = read(join(CLIENT, '..', 'server', 'src', 'plugins', '02-security-headers.ts'))
    expect(policy).not.toMatch(/blob:/)
    // Counter: the file read is the policy, not an empty or wrong file (it names its directives as quoted keys).
    expect(policy).toMatch(/'default-src'/)
    expect(policy).toMatch(/'object-src'/)
  })
})
