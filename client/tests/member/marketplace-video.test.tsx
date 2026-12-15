import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { screen, cleanup } from '@testing-library/react'
import type { MediaItem } from '@gwc/contracts/media'
import { ConsoleRoutes } from '../../src/console/routes'
import { FIT_CLASS } from '../../src/offers/frame'
import { renderConsole, mockCapabilityFetch, memberSnapshot } from '../helpers/console'
import type { RouteHandler } from '../helpers/console'

/**
 * Feature 051, US2: a marketplace listing whose first media is a video plays it, on its card in the
 * browse list and on its own page, muted and looping, with no ▶ and no controls.
 *
 * The photo listing is the counter-assertion everywhere: a card that played every listing as a video,
 * or none, would pass half of this. The `media` of a listing on the wire is the media pipeline's
 * `MediaItem[]`, not the `ListingMedia` the shared `Listing` type declares, so the fixtures are built
 * as `MediaItem`s and cast where they are sent (as `marketplace-search.test.tsx` does).
 */

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => {
  cleanup() // unmount while the spies are in place; see tests/components/looping-video.test.tsx
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const json = (body: unknown): RouteHandler => () => ({ body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

const clip: MediaItem = {
  assetId: '00000000-0000-4000-8000-0000000000c1', kind: 'video', alt: 'Ein Clip vom Sofa', width: 1280, height: 720, durationMs: 4000,
  variants: [{ variant: 'video', format: 'webm', width: 1280, height: 720, url: '/media/vid/video.webm' }],
  posterUrl: '/media/vid/poster.webp',
}
const photo: MediaItem = {
  assetId: '00000000-0000-4000-8000-0000000000a1', kind: 'image', alt: 'Ein Foto vom Tisch', width: 1600, height: 900, durationMs: null,
  variants: [{ variant: 'small', format: 'webp', width: 480, height: 270, url: '/media/img/small.webp' }],
  posterUrl: null,
}

const listing = (n: number, title: string, media: MediaItem[]) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`, title, body: `Beschreibung ${n}`, mode: 'offer',
  category: 'general', state: 'active', createdAt: '2026-09-23T10:00:00.000Z',
  owner: { id: '00000000-0000-4000-8000-0000000000ff', displayName: 'Judith Schmidt' },
  contact: { method: 'platform_message', available: true }, media,
})

const open = (routes: Record<string, RouteHandler>, route: string) => {
  mockCapabilityFetch(memberSnapshot(), {
    extraRoutes: {
      '/marketplace/categories': json({ categories: [], vehicleFeatures: [] }),
      '/marketplace/terms': json({ version: 'v1', acceptedVersion: 'v1' }),
      ...routes,
    },
  })
  return renderConsole(<ConsoleRoutes />, { route })
}

describe('marketplace video, on the web', () => {
  it('plays on the card of a listing whose first media is a video: muted, looping, no controls, no ▶', async () => {
    const { container } = open({
      '/marketplace/listings': json({ items: [listing(1, 'Sofa mit Clip', [clip])], nextCursor: null }),
    }, '/konsole/mitglied')
    const card = (await screen.findByText('Sofa mit Clip')).closest('li')!
    const video = card.querySelector('video')!
    expect(video).not.toBeNull()
    expect(video.getAttribute('src')).toBe('/media/vid/video.webm')
    expect(video.getAttribute('poster')).toBe('/media/vid/poster.webp')
    expect(video.loop).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('controls')).toBeNull()
    expect(card.textContent).not.toContain('▶')
    expect(card.querySelector('[data-aspect="16/9"]')).not.toBeNull()
    expect(container.querySelector('li img')).toBeNull()
  })

  it('leaves a photo listing a photo, next to the video one (counter-assertion)', async () => {
    open({
      '/marketplace/listings': json({
        items: [listing(1, 'Sofa mit Clip', [clip]), listing(2, 'Tisch mit Foto', [photo])], nextCursor: null,
      }),
    }, '/konsole/mitglied')
    await screen.findByText('Sofa mit Clip')

    const photoCard = screen.getByText('Tisch mit Foto').closest('li')!
    expect(photoCard.querySelector('img')!.getAttribute('src')).toBe('/media/img/small.webp')
    expect(photoCard.querySelector('video')).toBeNull()

    const videoCard = screen.getByText('Sofa mit Clip').closest('li')!
    expect(videoCard.querySelector('video')).not.toBeNull()
  })

  it('plays on the listing’s own page too', async () => {
    const sofa = listing(1, 'Sofa mit Clip', [clip, photo])
    const { container } = open({
      '/marketplace/listings': json({ items: [sofa], nextCursor: null }),
      [`/marketplace/listings/${sofa.id}`]: json({ ...sofa, details: {} }),
    }, `/konsole/mitglied/marktplatz/${sofa.id}`)
    await screen.findByText('Beschreibung 1')

    const video = container.querySelector('video')!
    expect(video).not.toBeNull()
    expect(video.getAttribute('src')).toBe('/media/vid/video.webm')
    expect(video.loop).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.getAttribute('controls')).toBeNull()
    expect(container.textContent).not.toContain('▶')
    expect(screen.queryByRole('button', { name: /play|abspielen/i })).toBeNull()
    // The photo slide beside it is still just a picture.
    expect(container.querySelectorAll('video')).toHaveLength(1)
    expect(container.querySelector('img[src="/media/img/small.webp"]')).not.toBeNull()
  })

  it('shows a portrait video whole on its card and a landscape one filling it (feature 051, US10)', async () => {
    // The phone case: the stored frame is landscape, the delivered files are portrait.
    const tall: MediaItem = {
      ...clip, assetId: '00000000-0000-4000-8000-0000000000c2', alt: 'Ein Hochformat-Clip', width: 640, height: 360,
      variants: [{ variant: 'video', format: 'webm', width: 360, height: 640, url: '/media/tall/video.webm' }],
      posterUrl: '/media/tall/poster.webp',
    }
    open({
      '/marketplace/listings': json({
        items: [listing(1, 'Sofa mit Clip', [clip]), listing(2, 'Lampe im Hochformat', [tall])], nextCursor: null,
      }),
    }, '/konsole/mitglied')
    await screen.findByText('Sofa mit Clip')
    const wide = screen.getByText('Sofa mit Clip').closest('li')!.querySelector('video')!
    const portrait = screen.getByText('Lampe im Hochformat').closest('li')!.querySelector('video')!
    expect(portrait.className).toBe(FIT_CLASS.contain)
    expect(wide.className).toBe(FIT_CLASS.cover)
    expect(portrait.className).not.toBe(wide.className)
  })

  it('shows the offers’ fallback picture for a listing with no media, as before', async () => {
    open({
      '/marketplace/listings': json({ items: [listing(1, 'Sofa ohne Bild', [])], nextCursor: null }),
    }, '/konsole/mitglied')
    const card = (await screen.findByText('Sofa ohne Bild')).closest('li')!
    expect(card.querySelector('img')!.getAttribute('src')).toContain('offer-fallback')
    expect(card.querySelector('video')).toBeNull()
  })
})
