import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * Feature 051, User Stories 9 and 10: how a video sits in its box in the app. The app has no test runner,
 * so the rules are read from its source, as `expo-looping-video.test.ts` does. The arithmetic itself
 * (`aspectOf`, `videoFitOf`, `boxWithin`) is tested where it lives, in `@gwc/contracts/media`; what is checked
 * here is that the app USES those and does not write its own, and that the Threads flag reaches the Threads
 * callers and nobody else. Seeing a portrait clip on a phone is the manual task T093.
 */
const SRC = join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src')
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}
const FILES = sourceFiles(SRC).map((path) => ({ file: relative(SRC, path), source: readFileSync(path, 'utf8') }))

/** The JSX opening of every `<MediaCarousel …>` in a file, whatever order its props are in. */
const carouselTags = (source: string) => source.match(/<MediaCarousel\b[^>]*>/g) ?? []
const hasOwnRatio = (tag: string) => /\bownRatio\b/.test(tag)

describe('the app’s media carousel: which callers keep a video’s own shape (User Story 9)', () => {
  // The walk is what the rest stands on: one that found nothing would pass every assertion below.
  it('finds the carousel and its four callers (counter: it is not an empty set)', () => {
    const callers = FILES.filter((f) => carouselTags(f.source).length > 0).map((f) => f.file).sort()
    expect(callers).toEqual(['components/club-offers.tsx', 'components/listing-detail.tsx', 'components/post-card.tsx', 'components/quote-embed.tsx'])
  })

  it('passes ownRatio from the two Threads callers', () => {
    for (const file of ['post-card.tsx', 'quote-embed.tsx']) {
      const tags = carouselTags(read('components', file))
      expect(tags, file).toHaveLength(1)
      expect(hasOwnRatio(tags[0]!), file).toBe(true)
    }
  })

  it('does not pass it from the listing detail or the store gallery (counter: the flag is not a default)', () => {
    for (const file of ['listing-detail.tsx', 'club-offers.tsx']) {
      const tags = carouselTags(read('components', file))
      expect(tags.length, file).toBeGreaterThan(0)
      for (const tag of tags) expect(hasOwnRatio(tag), `${file}: ${tag}`).toBe(false)
    }
    // Counter: the matcher says yes when the flag is there.
    expect(hasOwnRatio('<MediaCarousel media={m} ownRatio />')).toBe(true)
    expect(hasOwnRatio('<MediaCarousel media={m} />')).toBe(false)
  })

  it('declares ownRatio on the carousel and defaults it to false', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).toMatch(/ownRatio\?:\s*boolean/)
    expect(source).toMatch(/ownRatio\s*=\s*false/)
  })

  it('takes the shape from the contract and writes no ratio of its own', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).toMatch(/import \{[^}]*\baspectOf\b[^}]*\} from '@gwc\/contracts\/media'/)
    expect(source).toMatch(/import \{[^}]*\bboxWithin\b[^}]*\} from '@gwc\/contracts\/media'/)
    // The old single-item line: `item.height / item.width` was the stored frame, which a rotated phone clip gets wrong.
    // Comments are stripped first: the file explains that very line, and the explanation is not the rule.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/item\.height\s*\/\s*item\.width/)
    expect(code).not.toMatch(/item\.width\s*\/\s*item\.height/)
    // Counter: the pattern does see the rule it forbids.
    expect(/item\.height\s*\/\s*item\.width/.test('full * (item.height / item.width)')).toBe(true)
  })

  it('names its two caps instead of writing 560 and 480 in the middle of an expression', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).toMatch(/const MEDIA_MAX_WIDTH = 560;/)
    expect(source).toMatch(/const SINGLE_MEDIA_MAX_HEIGHT = 480;/)
    expect(source).not.toMatch(/Math\.min\([^)]*,\s*(560|480)\)/)
  })

  it('has MediaSlide pass a fit to LoopingVideo, defaulting to the contract’s rule, and keep a photo `cover`', () => {
    const source = read('components', 'media-carousel.tsx')
    // User Story 10: absent, a video's fit is `videoFitOf(item)`; Threads passes `contain` for every video (User Story 9).
    expect(source).toMatch(/<LoopingVideo\b[^>]*\bfit=\{fit \?\? videoFitOf\(item\)\}/)
    expect(source).toMatch(/fit\?:\s*VideoFit/)
    expect(source).not.toMatch(/fit = 'cover'/)
    // The photo's Image is unchanged, whatever `fit` says.
    expect(source).toContain('contentFit="cover"')
    expect(source).not.toMatch(/contentFit=\{fit\}/)
  })

  it('makes the strip’s videos `contain` only with ownRatio, and the single item always shows its shape through the box', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).toMatch(/fit=\{ownRatio \? 'contain' : undefined\}/)
    expect(source).toMatch(/<MediaSlide item=\{item\} width=\{own\.width\} height=\{own\.height\} fit="contain" interactive \/>/)
  })

  it('gives the slide a themed background so the bars of a letterboxed video are the card’s colour', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).toMatch(/useThemedStyles\(makeStyles\)/)
    expect(source).toMatch(/bgBackgroundElement: \{ backgroundColor: theme\.backgroundElement \}/)
    // The style rule of the app: no inline style object in JSX.
    expect(source).not.toMatch(/style=\{\{/)
  })
})

describe('a portrait video is whole on the marketplace and offers surfaces (User Story 10)', () => {
  it('has OfferPicture take its fit from the contract and give it to the video AND to its still', () => {
    const source = read('components', 'offer-picture.tsx')
    expect(source).toMatch(/import \{[^}]*\bvideoFitOf\b[^}]*\} from '@gwc\/contracts\/media'/)
    expect(source).toMatch(/<LoopingVideo\b[^>]*\bfit=\{fit\}/s)
    expect(source).toMatch(/contentFit=\{fit\}/)
    // The club's own fallback is the one picture that is always `cover`: it is the still's other branch, `own` null.
    expect(source).toMatch(/const fit = own \? videoFitOf\(own\) : 'cover'/)
    expect(source).not.toMatch(/contentFit="(cover|contain)"/)
  })

  it('has the carousel import the same rule for its default', () => {
    expect(read('components', 'media-carousel.tsx')).toMatch(/import \{[^}]*\bvideoFitOf\b[^}]*\} from '@gwc\/contracts\/media'/)
  })

  it('writes no contentFit for a video in the gallery, the listing detail or the store gallery', () => {
    // They get it from MediaSlide's default; a `contentFit` of their own would be a second place that decides.
    for (const file of ['offer-gallery.tsx', 'listing-detail.tsx']) {
      expect(read('components', file), file).not.toMatch(/contentFit/)
    }
    // club-offers has ONE: the store's cover, an image (`store.cover`), and never a video.
    const offers = read('components', 'club-offers.tsx')
    expect([...offers.matchAll(/contentFit=/g)]).toHaveLength(1)
    expect(offers).toMatch(/<Image source=\{\{ uri: imageUrl\(store\.cover, 1200\) \}\}[^>]*contentFit="cover"/s)
  })

  // THE RULE EXISTS ONCE. A second `height > width` is how the app and the web come to disagree about which video is
  // portrait (and how a phone clip, stored landscape and delivered portrait, ends up cropped on one and whole on the other).
  describe('the portrait rule has one definition', () => {
    const CLIENT_SRC = join(process.cwd(), 'src')
    // Code only: header comments explain the rule by name (`videoFitOf`, "height > width"), and an explanation is not a copy of it.
    const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '')
    const WEB = sourceFiles(CLIENT_SRC).map((path) => ({ file: `client/src/${relative(CLIENT_SRC, path)}`, source: code(readFileSync(path, 'utf8')) }))
    const APP = FILES.map((f) => ({ file: `app/src/${f.file}`, source: code(f.source) }))
    const ALL = [...WEB, ...APP]
    /** `isPortraitVideo`, or a comparison of a media item's height with its width, in either order. */
    const OWN_RULE = /\bisPortraitVideo\b|\.height\s*>=?\s*[\w.]*\bwidth\b|\.width\s*<=?\s*[\w.]*\bheight\b|\bheight\s*>\s*width\b/

    it('is defined in the contract and nowhere in either client (counter: the scan sees the contract)', () => {
      const contract = readFileSync(join(process.cwd(), '..', 'packages', 'contracts', 'src', 'media.ts'), 'utf8')
      expect(contract).toMatch(/export function isPortraitVideo\b/)
      expect(ALL.length).toBeGreaterThan(200)
      expect(ALL.filter((f) => OWN_RULE.test(f.source)).map((f) => f.file)).toEqual([])
      // Counter: the pattern recognises each way of writing it.
      for (const written of ['isPortraitVideo(item)', 'item.height > item.width', 'v.height >= v.width', 'a.width < b.height', 'height > width']) {
        expect(OWN_RULE.test(written), written).toBe(true)
      }
    })

    it('has `videoFitOf` as the only thing either client asks (the web through fitClassOf)', () => {
      const askers = ALL.filter((f) => /\bvideoFitOf\b/.test(f.source)).map((f) => f.file).sort()
      expect(askers).toEqual([
        'app/src/components/media-carousel.tsx',
        'app/src/components/offer-picture.tsx',
        'client/src/offers/frame.ts',
      ])
    })
  })

  it('still draws a VideoView in exactly one app file, LoopingVideo', () => {
    expect(FILES.filter((f) => /<VideoView\b/.test(f.source)).map((f) => f.file)).toEqual([join('components', 'looping-video.tsx')])
  })
})
