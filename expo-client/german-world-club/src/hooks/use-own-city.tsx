import { createContext, useContext, useMemo, type ReactNode } from 'react';

import type { CityRef } from '@gwc/contracts/cities';

import { useMemberCity } from '@/hooks/use-member-city';

/**
 * The Member's own city, read once for the whole member area (feature 050).
 *
 * Several screens only need to *name* it: the feed's empty state, the listing form's "Posting in …".
 * Each reading `GET /member/city` for itself would repeat the request on every screen, so the member
 * tabs read it once and pass it down. `useOwnCity()` is `null` until the answer has arrived and
 * outside the tabs; a screen then shows its plain message, never a city that might be wrong.
 *
 * Display only. Whether a swap is allowed is the city screen's business, which reads the full answer
 * through `useMemberCity` itself and, once a swap has happened, asks this provider to read again
 * (`useRefreshOwnCity`) so no screen goes on naming the city the Member has just left. While that
 * read is in flight the city is `null`, which is the honest answer.
 */
type Own = { city: CityRef | null; refresh: () => void };

const NONE: Own = { city: null, refresh: () => {} };
const OwnCityContext = createContext<Own>(NONE);

export function OwnCityProvider({ children }: { children: ReactNode }) {
  const { memberCity, refresh } = useMemberCity();
  const city = memberCity?.city ?? null;
  const value = useMemo(() => ({ city, refresh }), [city, refresh]);
  return <OwnCityContext.Provider value={value}>{children}</OwnCityContext.Provider>;
}

export const useOwnCity = (): CityRef | null => useContext(OwnCityContext).city;

/** Read the city again, after something changed it. A no-op outside the member tabs. */
export const useRefreshOwnCity = (): (() => void) => useContext(OwnCityContext).refresh;
