import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { CityRef } from '@gwc/contracts/cities'

import { useMemberCity } from './useMemberCity'

/**
 * The Member's own city, read once for the whole member area (feature 050).
 *
 * Several screens only need to *name* it: the feed's empty state, the composer's "Posting in …",
 * the listing form. Each reading `GET /member/city` for itself would repeat the request on every
 * screen, so the member shell reads it once and passes the city down. `useOwnCity()` returns `null`
 * until the answer has arrived, and for a screen rendered outside the shell (a test, a preview): in
 * both cases the screen shows its plain message, never a city that might be wrong.
 *
 * Display only. Whether a swap is allowed is the settings section's business, which reads the full
 * answer through `useMemberCity` itself and, once a swap has happened, asks this shell to read again
 * (`useRefreshOwnCity`) so no screen goes on naming the city the Member has just left. While that
 * read is in flight the city is `null`, which is the honest answer.
 */
type Own = { city: CityRef | null; refresh: () => void }

const NONE: Own = { city: null, refresh: () => {} }
const OwnCityContext = createContext<Own>(NONE)

export function OwnCityProvider({ children }: { children: ReactNode }) {
  const { memberCity, refresh } = useMemberCity()
  const city = memberCity?.city ?? null
  const value = useMemo(() => ({ city, refresh }), [city, refresh])
  return <OwnCityContext.Provider value={value}>{children}</OwnCityContext.Provider>
}

export const useOwnCity = (): CityRef | null => useContext(OwnCityContext).city

/** Read the city again, after something changed it. A no-op outside the member shell. */
export const useRefreshOwnCity = (): (() => void) => useContext(OwnCityContext).refresh
