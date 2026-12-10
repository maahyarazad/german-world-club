import { useMemo } from 'react'
import type { ReactNode } from 'react'

import { OwnCityContext } from './own-city'
import { useMemberCity } from './useMemberCity'

/**
 * Reads the Member's own city once for the whole member area and passes it down (feature 050).
 * The hooks and the context live in `own-city.ts`: a file that exports a component and anything
 * else breaks fast refresh, so the provider is alone here.
 */
export function OwnCityProvider({ children }: { children: ReactNode }) {
  const { memberCity, refresh } = useMemberCity()
  const city = memberCity?.city ?? null
  const value = useMemo(() => ({ city, refresh }), [city, refresh])
  return <OwnCityContext.Provider value={value}>{children}</OwnCityContext.Provider>
}
