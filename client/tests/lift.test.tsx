import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { ConsoleRoutes } from '../src/console/routes'
import CitySection from '../src/member/profile/CitySection'
import Card from '../src/components/ui/Card'
import { LIFT } from '../src/components/ui/lift'
import { de, t } from '../src/i18n/de'
import { resetCityCatalogue } from '../src/lib/cities'
import { clearCsrfToken } from '../src/lib/api'
import { renderConsole, mockCapabilityFetch, memberSnapshot } from './helpers/console'
import { installScrollSpy, type ScrollSpy } from './helpers/scroll-spy'

/**
 * The lift: a light shadow at rest and a stronger one on hover, on the surfaces a member scans and opens
 * (`components/ui/lift.ts`, the values in `styles/theme.css`).
 *
 * jsdom draws nothing, so three things are asserted instead of the pixels: the two tokens are what the
 * names promise (navy, and stronger on hover), `Card` is flat unless it is asked to lift, and each surface
 * that was asked for carries the classes. The counter-cases matter as much: a Card that lifted by default
 * would pass every "is lifted" line below, so the flat ones are asserted next to them.
 */
const THEME = readFileSync(resolve(import.meta.dirname, '../src/styles/theme.css'), 'utf8')

const REST = ['shadow-lift', 'transition-shadow', 'hover:shadow-lift-hover']
const lifted = (el: Element | null) => {
  expect(el, 'the element to check exists').not.toBeNull()
  expect(el).toHaveClass(...REST)
}
const flat = (el: Element | null) => {
  expect(el, 'the element to check exists').not.toBeNull()
  expect(el).not.toHaveClass('shadow-lift')
  expect(el).not.toHaveClass('hover:shadow-lift-hover')
}
/** The `<section>` a heading belongs to: Card's own element. */
const cardOfHeading = (name: string) => screen.getByRole('heading', { name }).closest('section')

describe('the two shadows in theme.css', () => {
  const token = (name: string) => {
    const match = THEME.match(new RegExp(`--${name}:([^;]+);`))
    if (!match) throw new Error(`--${name} is not defined in theme.css`)
    return match[1]!.trim()
  }
  /** Every layer written the way theme.css writes them: `x y blur color-mix(in srgb, var(--color-navy) N%, transparent)`. */
  const layers = (value: string) =>
    [...value.matchAll(/(-?[\d.]+)(?:px)?\s+(-?[\d.]+)(?:px)?\s+([\d.]+)(?:px)?\s+color-mix\(in srgb,\s*var\(--color-navy\)\s+([\d.]+)%,\s*transparent\)/g)]
      .map((m) => ({ blur: Number(m[3]), alpha: Number(m[4]) }))
  /** How many shadows the value declares: commas at the top level only, not the ones inside `color-mix(...)`. */
  const commaLayers = (value: string) => {
    let depth = 0
    let count = 1
    for (const char of value) {
      if (char === '(') depth += 1
      else if (char === ')') depth -= 1
      else if (char === ',' && depth === 0) count += 1
    }
    return count
  }

  it('are tinted with the palette’s navy, layer by layer, and name no colour of their own', () => {
    for (const name of ['shadow-lift', 'shadow-lift-hover']) {
      const value = token(name)
      expect(layers(value).length, `${name} has layers`).toBeGreaterThanOrEqual(1)
      // Every layer matched the navy pattern: none is a hex, rgb() or a hand-picked grey.
      expect(layers(value)).toHaveLength(commaLayers(value))
      expect(value).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i)
    }
  })

  it('are stronger on hover than at rest: more navy and a wider spread', () => {
    const rest = layers(token('shadow-lift'))
    const hover = layers(token('shadow-lift-hover'))
    expect(Math.max(...hover.map((l) => l.alpha))).toBeGreaterThan(Math.max(...rest.map((l) => l.alpha)))
    expect(Math.max(...hover.map((l) => l.blur))).toBeGreaterThan(Math.max(...rest.map((l) => l.blur)))
  })

  it('are found by a parser that is not vacuous (a literal colour is not read as navy)', () => {
    expect(layers('0 1px 2px rgb(0 0 0 / 0.1)')).toEqual([])
    expect(layers('0 1px 2px color-mix(in srgb, var(--color-navy) 8%, transparent)')).toEqual([{ blur: 2, alpha: 8 }])
  })

  it('are the ones LIFT names, so renaming one side fails here and not silently on the page', () => {
    expect(LIFT.split(' ')).toEqual(expect.arrayContaining(REST))
    expect(THEME).toContain('--shadow-lift:')
    expect(THEME).toContain('--shadow-lift-hover:')
    // Reduced motion keeps the shadow, and drops only the easing.
    expect(LIFT).toContain('motion-reduce:transition-none')
  })
})

describe('Card', () => {
  it('is flat unless it is asked to lift: the console is drawn with hairlines, not shadows', () => {
    const { container } = render(<Card title="Titel">Inhalt</Card>)
    flat(container.querySelector('section'))
  })

  it('lifts when asked, and keeps its own classes next to the lift', () => {
    const { container } = render(<Card lift className="flex h-full flex-col">Inhalt</Card>)
    const card = container.querySelector('section')
    lifted(card)
    expect(card).toHaveClass('rounded-card', 'border', 'border-hairline', 'bg-surface', 'flex', 'h-full', 'flex-col')
  })
})

describe('the surfaces that lift', () => {
  const json = (body: unknown, status = 200) => () => ({ status, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  let scroll: ScrollSpy
  beforeEach(() => {
    clearCsrfToken()
    resetCityCatalogue()
    scroll = installScrollSpy()
  })
  afterEach(() => {
    scroll.restore()
    vi.unstubAllGlobals()
  })

  it('Offers: each record in the grid', async () => {
    const record = (id: string, title: string) => ({
      id, title, benefit: { kind: 'percentage', value: 20 }, currency: 'EUR', validUntil: '2026-12-31T00:00:00.000Z',
      categoryId: '00000000-0000-4000-8000-00000000c001', soldOut: false, thumbnail: null,
      cities: [{ id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' }], merchant: { displayName: 'Café Test', slug: 'cafe-test', logo: null },
    })
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/member/offers/categories': json({ items: [] }),
        '/member/offers': json({ items: [record('00000000-0000-4000-8000-0000000000a1', 'Zwei Kaffee'), record('00000000-0000-4000-8000-0000000000a2', 'Ein Kuchen')], nextCursor: null }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/angebote' })
    lifted((await screen.findByText('Zwei Kaffee')).closest('section'))
    lifted(screen.getByText('Ein Kuchen').closest('section'))
  })

  it('Marketplace: each listing in the grid, and not the card that holds the grid', async () => {
    const listing = (n: number, title: string) => ({
      id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`, title, body: `Beschreibung ${n}`, mode: 'offer',
      category: 'general', state: 'active', createdAt: '2026-09-23T10:00:00.000Z',
      owner: { id: '00000000-0000-4000-8000-0000000000ff', displayName: 'Judith Schmidt' },
      contact: { method: 'platform_message', available: true }, media: [],
    })
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/marketplace/categories': json({ categories: [], vehicleFeatures: [] }),
        '/marketplace/terms': json({ version: 'v1', acceptedVersion: 'v1' }),
        '/marketplace/listings': json({ items: [listing(1, 'Sofa'), listing(2, 'Fahrrad')], nextCursor: null }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied' })
    const sofa = (await screen.findByText('Sofa')).closest('section')
    lifted(sofa)
    lifted(screen.getByText('Fahrrad').closest('section'))
    // Counter: the Card around the whole grid is a container, not a record, and stays flat.
    const container = cardOfHeading(t.memberMarketplace.browseTitle)
    flat(container)
    expect(container).not.toBe(sofa)
  })

  it('Messages: each conversation row, keeping the hover tint it already had', async () => {
    const ID = '00000000-0000-4000-8000-0000000000c1'
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/messages/conversations': json({
          items: [{
            id: ID, subject: { type: 'marketplace_listing', id: '00000000-0000-4000-8000-0000000000e1', title: 'Kinderfahrrad 20 Zoll' },
            counterpart: { memberId: '00000000-0000-4000-8000-0000000000bb', displayName: 'Judith Schmidt', handle: null },
            lastMessage: { senderId: '00000000-0000-4000-8000-0000000000bb', excerpt: 'Ja, noch da.', createdAt: '2026-11-12T10:05:00.000Z' },
            createdAt: '2026-11-12T10:00:00.000Z', lastMessageAt: '2026-11-12T10:05:00.000Z', unreadCount: 0,
          }],
          nextCursor: null,
        }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/nachrichten' })
    const row = (await screen.findByText('Kinderfahrrad 20 Zoll')).closest('a')
    lifted(row)
    expect(row).toHaveAttribute('href', `/konsole/mitglied/nachrichten/${ID}`)
    expect(row).toHaveClass('hover:bg-ground')
  })

  it('Refer & earn: every card on the page', async () => {
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/referrals': json({
          link: { code: '7K3MXQ2T', url: 'https://german-world-club.com/r/7K3MXQ2T', createdAt: '2026-11-01T10:00:00.000Z' },
          xpBalance: 1200, counts: { registered: 2, approved: 1, joined: 3, did_not_join: 1 },
        }),
        '/referrals/referrals': json({ items: [], nextCursor: null }),
        '/referrals/xp': json({ items: [], nextCursor: null }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/empfehlen' })
    await screen.findByRole('heading', { name: t.referrals.yourLink })
    for (const heading of [t.referrals.yourLink, t.referrals.yourReferrals, t.referrals.xpHistory]) lifted(cardOfHeading(heading))
  })

  it('Profile: the city card, while it loads as well as when it has loaded', async () => {
    const dubai = { id: 'dubai-ae', name: 'Dubai', countryName: 'United Arab Emirates' }
    const facts = { city: dubai, chosenAt: '2027-01-02T10:00:00.000Z', canChange: true, reason: null, nextWindowOn: '2027-02-01', openRecords: [] }
    let resolveFacts: (value: ReturnType<ReturnType<typeof json>>) => void = () => {}
    mockCapabilityFetch(null, {
      extraRoutes: {
        '/member/city-catalogue': json({ cities: [{ ...dubai, countryCode: 'AE', region: 'middle-east', sortOrder: 146 }] }),
        '/member/city': () => new Promise((resolve) => { resolveFacts = resolve }),
      },
    })
    renderConsole(<CitySection />, { route: '/konsole/mitglied/profil' })
    // The loading card sits in the slot the loaded one fills, so no shadow appears when the data arrives.
    lifted((await screen.findByRole('status')).closest('section'))
    resolveFacts(json(facts)())
    await screen.findByText(/Dubai, United Arab Emirates/)
    lifted(cardOfHeading(de.city.section.title))
  })

  it('Profile: each card on Edit profile', async () => {
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/profile/me': json({
          kind: 'member', id: memberSnapshot().id, displayName: 'Arian Geissler', email: 'a@test.invalid', mobile: null,
          birthday: null, gender: null, countryOfResidence: null, bio: null, city: null,
          memberSince: '2025-01-01T00:00:00.000Z', followers: 0, following: 0, handle: null,
          handleChangeableAt: null, avatar: null, links: [], isInfluencer: false,
        }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/profil/bearbeiten' })
    await screen.findByRole('button', { name: t.memberProfile.avatarChange })
    for (const heading of [t.memberProfile.avatar, t.memberProfile.handle, t.memberProfile.title, t.memberProfile.links]) lifted(cardOfHeading(heading))
  })

  it('Profile: each signed-in device on Settings', async () => {
    const device = (id: string, label: string, current: boolean) => ({
      id, kind: 'web', label, current, firstSeenAt: '2026-11-01T10:00:00.000Z', lastSeenAt: '2026-11-17T09:00:00.000Z',
    })
    mockCapabilityFetch(memberSnapshot(), {
      extraRoutes: {
        '/member/devices': json({ devices: [device('00000000-0000-4000-8000-0000000000a1', 'Chrome on macOS', true), device('00000000-0000-4000-8000-0000000000b2', 'Firefox on Linux', false)] }),
      },
    })
    renderConsole(<ConsoleRoutes />, { route: '/konsole/mitglied/profil/einstellungen' })
    lifted((await screen.findByText('Chrome on macOS')).closest('li'))
    lifted(screen.getByText('Firefox on Linux').closest('li'))
  })
})
