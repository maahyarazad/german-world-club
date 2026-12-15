import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { MediaItem } from '@gwc/contracts/media'
import {
  listingMediaOf, leadMediaOf,
} from '../../../expo-client/german-world-club/src/lib/listing-media.ts'

/**
 * Feature 051, US6: each card in the app's Marketplace list starts with the listing's lead photo or
 * video, in the offers' 16:9 frame. The app has no test runner, so the screen's source is read from
 * here (as `expo-looping-video.test.ts` does) and the helper, which is pure, is imported.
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

const item = (assetId: string) => ({ assetId, kind: 'image', variants: [], posterUrl: null }) as unknown as MediaItem

describe('the Marketplace list card (app)', () => {
  const list = read('app', '(member)', 'marketplace', 'index.tsx')

  it('draws the lead media first, with the recycling key and playing a video', () => {
    expect(list).toContain("import { OfferPicture } from '@/components/offer-picture'")
    expect(list).toContain("import { leadMediaOf } from '@/lib/listing-media'")
    const picture = '<OfferPicture item={leadMediaOf(item)} recyclingKey={item.id} playVideo />'
    expect(list).toContain(picture)
    // First in the card: before the title row, which is where the mode label is drawn.
    expect(list.indexOf(picture)).toBeLessThan(list.indexOf('t.marketplace.modes[item.mode]'))
  })

  it('leaves the card its whole-card tap target (counter: the picture is inside the Card, not a second link)', () => {
    expect(list).toContain('<Card onPress={() => router.push(`/marketplace/listing/${item.id}`)}>')
    expect(list.indexOf('<Card onPress')).toBeLessThan(list.indexOf('<OfferPicture'))
  })

  it('does not cast a listing’s media anywhere but the helper', () => {
    const CAST = /\.media\s+as\s+unknown\s+as/
    // Counter: the pattern does match what it is looking for, so an empty result means something.
    expect(CAST.test('listing.media as unknown as readonly MediaItem[]')).toBe(true)
    expect(FILES.filter((f) => CAST.test(f.source)).map((f) => f.file)).toEqual([])
  })

  it('leaves My listings without a picture', () => {
    expect(FILES.map((f) => f.file)).toContain(join('app', '(member)', 'marketplace', 'mine.tsx'))
    expect(read('app', '(member)', 'marketplace', 'mine.tsx')).not.toContain('OfferPicture')
  })
})

describe('listingMediaOf / leadMediaOf', () => {
  it('reads what the server sent', () => {
    const a = item('a')
    const b = item('b')
    expect(listingMediaOf({ media: [a, b] })).toEqual([a, b])
    expect(leadMediaOf({ media: [a, b] })).toBe(a)
  })

  it('answers nothing for anything that is not a list (counter: it never returns a non-array)', () => {
    for (const media of [undefined, null, 'x', 7, {}]) {
      expect(listingMediaOf({ media })).toEqual([])
      expect(leadMediaOf({ media })).toBeNull()
    }
    expect(listingMediaOf({})).toEqual([])
    expect(leadMediaOf({ media: [] })).toBeNull()
  })
})
