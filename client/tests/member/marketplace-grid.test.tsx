import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { screen, within, cleanup } from '@testing-library/react'
import type { MediaItem } from '@gwc/contracts/media'
import { ConsoleRoutes } from '../../src/console/routes'
import { OFFER_GRID } from '../../src/offers/frame'
import { t } from '../../src/i18n/de'
import { renderConsole, mockCapabilityFetch, memberSnapshot } from '../helpers/console'
import type { RouteHandler } from '../helpers/console'

/**
 * Feature 051, US3: the Marketplace browse list is the offers' grid.
 *
 * Same columns and breakpoints from ONE definition (`OFFER_GRID`), a full-width 16:9 picture at the top
 * of each card, and the listing's title and picture as links with "Send request" outside both. jsdom has
 * no layout, so what is asserted is the structure that produces the layout: the class tokens, the frame,
 * and where the links and the button sit. That the browser then draws one, two and three columns is
 * Tailwind's job and is checked by eye (tasks T033).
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

const photo = (n: number): MediaItem => ({
  assetId: `00000000-0000-4000-8000-0000000000${n}1`, kind: 'image', alt: `Foto ${n}`, width: 1600, height: 900, durationMs: null,
  variants: [{ variant: 'small', format: 'webp', width: 480, height: 270, url: `/media/p${n}/small.webp` }],
  posterUrl: null,
})
const listing = (n: number, title: string, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`, title, body: `Beschreibung ${n}`, mode: 'offer',
  category: 'general', state: 'active', createdAt: '2026-09-23T10:00:00.000Z',
  owner: { id: '00000000-0000-4000-8000-0000000000ff', displayName: 'Judith Schmidt' },
  contact: { method: 'platform_message', available: true }, media: [photo(n)], ...over,
})
const TITLES = ['Sofa', 'Fahrrad', 'Lampe'] as const
const three = () => TITLES.map((title, i) => listing(i + 1, title))

const openMarketplace = (listings: RouteHandler) => {
  mockCapabilityFetch(memberSnapshot(), {
    extraRoutes: {
      '/marketplace/categories': json({ categories: [], vehicleFeatures: [] }),
      '/marketplace/terms': json({ version: 'v1', acceptedVersion: 'v1' }),
      '/marketplace/listings': listings,
    },
  })
  return renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied' })
}
const listOf = (title: string) => screen.getByText(title).closest('ul') as HTMLUListElement
const cardOf = (title: string) => screen.getByText(title).closest('li') as HTMLLIElement

describe('the marketplace list as the offers’ grid', () => {
  it('carries every class of the shared grid', async () => {
    openMarketplace(json({ items: three(), nextCursor: null }))
    await screen.findByText('Sofa')
    const tokens = OFFER_GRID.split(' ')
    expect(tokens.length).toBeGreaterThan(3) // a definition emptied of its classes would pass the loop below
    for (const token of tokens) expect(listOf('Sofa').classList.contains(token)).toBe(true)
    // Counter: it is no longer the single column it was.
    expect(listOf('Sofa').classList.contains('flex-col')).toBe(false)
    expect(listOf('Sofa').querySelectorAll(':scope > li')).toHaveLength(3)
  })

  it('shares that definition with the Offers list, so the sharing is tested and not assumed', async () => {
    const offerCard = {
      id: '00000000-0000-4000-8000-0000000000a1', title: 'Zwei Kaffee', benefit: { kind: 'percentage', value: 20 }, currency: 'EUR',
      validUntil: '2026-12-31T00:00:00.000Z', categoryId: '00000000-0000-4000-8000-00000000c001', soldOut: false, thumbnail: photo(1),
      cities: [{ id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' }], merchant: { displayName: 'Café Test', slug: 'cafe-test', logo: null },
    }
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/member/offers/categories': json({ items: [] }),
        '/member/offers': json({ items: [offerCard], nextCursor: null }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/angebote' })
    await screen.findByText('Zwei Kaffee')
    for (const token of OFFER_GRID.split(' ')) expect(listOf('Zwei Kaffee').classList.contains(token)).toBe(true)
  })

  it('starts every card with the full-width 16:9 picture, not the 266 px row picture', async () => {
    openMarketplace(json({ items: three(), nextCursor: null }))
    await screen.findByText('Sofa')
    for (const title of TITLES) {
      const card = cardOf(title)
      expect(card.querySelector('[data-aspect="16/9"]')).not.toBeNull()
      expect(card.innerHTML).not.toContain('max-w-[266px]')
      // First in the card: the picture's link comes before the title.
      const frame = card.querySelector('[data-aspect="16/9"]')!
      const titleLink = within(card).getByRole('link', { name: title })
      expect(frame.compareDocumentPosition(titleLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('has one link per listing in the accessibility tree, though the picture links there too', async () => {
    openMarketplace(json({ items: three(), nextCursor: null }))
    await screen.findByText('Sofa')
    for (const [i, title] of TITLES.entries()) {
      const card = cardOf(title)
      const href = `/konsole/mitglied/marktplatz/${listing(i + 1, title).id}`
      // Reachable by a screen reader and by Tab exactly once...
      expect(within(card).getAllByRole('link', { name: title })).toHaveLength(1)
      // ...though the picture is a link to the same place, hidden from both.
      const anchors = [...card.querySelectorAll(`a[href="${href}"]`)]
      expect(anchors).toHaveLength(2)
      const hidden = anchors.filter((a) => a.getAttribute('aria-hidden') === 'true')
      expect(hidden).toHaveLength(1)
      expect(hidden[0]!.getAttribute('tabindex')).toBe('-1')
      expect(hidden[0]!.querySelector('[data-aspect="16/9"]')).not.toBeNull()
    }
  })

  it('keeps "Send request" outside every link, and shows it only where it may be sent', async () => {
    openMarketplace(json({
      items: [listing(1, 'Sofa'), listing(2, 'Fahrrad', { contact: { method: 'platform_message', available: false } })],
      nextCursor: null,
    }))
    await screen.findByText('Sofa')

    const send = within(cardOf('Sofa')).getByRole('button', { name: t.memberRequests.send })
    // A button inside an anchor is invalid and would navigate on press.
    expect(send.closest('a')).toBeNull()

    // Counter-assertion: a card that cannot be answered has no button, and says why.
    expect(within(cardOf('Fahrrad')).queryByRole('button', { name: t.memberRequests.send })).toBeNull()
    expect(within(cardOf('Fahrrad')).getByText(t.memberMarketplace.contactUnavailable)).toBeInTheDocument()
  })

  it('still shows the empty message when nothing was found', async () => {
    openMarketplace(json({ items: [], nextCursor: null }))
    expect(await screen.findByText(t.memberMarketplace.empty)).toBeInTheDocument()
    expect(document.querySelector('li [data-aspect="16/9"]')).toBeNull()
  })

  it('still shows the loader, and no list and no empty message, while the listings are on their way', async () => {
    openMarketplace(() => new Promise(() => {})) // never answers
    expect((await screen.findAllByRole('status')).length).toBeGreaterThan(0)
    expect(screen.queryByText(t.memberMarketplace.empty)).toBeNull()
    expect(document.querySelector('li [data-aspect="16/9"]')).toBeNull()
  })
})
