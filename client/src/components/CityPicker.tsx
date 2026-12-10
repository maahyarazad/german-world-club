import { useId, useMemo, useState } from 'react'
import { groupCitiesByRegion, matchesCity } from '@gwc/contracts/cities'
import type { City } from '@gwc/contracts/cities'

import { useTranslations } from '../i18n/index'

/**
 * The club's city list, searchable and grouped by region (feature 050).
 *
 * One component for every place a city is chosen: a Member's first choice and later swap
 * (single), a Merchant requesting a city, and an offer's cities (multi). It is a list of
 * native radios or checkboxes inside one `fieldset` per region rather than a custom
 * listbox, so keyboard use, focus and screen-reader grouping are the browser's own and
 * nothing here needs a script-driven roving focus.
 *
 * It decides nothing. A city it is told is `disabledIds` is shown, with its place in the
 * list, and cannot be chosen: the screen says why (a swap to your current city is refused
 * by the server too, and a city already requested is a 409). Search matches the city or
 * its country, case-insensitive, with accents NOT folded — the same rule as the club's
 * other text searches, so `sao` finds nothing and `são` finds São Paulo.
 */
type Shared = {
  cities: readonly City[]
  /** Shown but not selectable. */
  disabledIds?: ReadonlySet<string>
  /** A short word after a city's name (for example "no longer authorised"); part of the control's accessible name. */
  notes?: ReadonlyMap<string, string>
  /** Extra classes on the root element. */
  className?: string
}

export type CityPickerProps =
  | (Shared & { mode?: 'single'; value: string | null; onChange: (city: City) => void })
  | (Shared & { mode: 'multi'; value: readonly string[]; onChange: (ids: string[]) => void })

export function CityPicker(props: CityPickerProps) {
  const { cities, disabledIds, notes, className = '' } = props
  const t = useTranslations()
  const copy = t.city
  const groupName = useId()
  const [query, setQuery] = useState('')

  const groups = useMemo(
    () => groupCitiesByRegion(cities.filter((city) => matchesCity(city, query))),
    [cities, query],
  )

  const multi = props.mode === 'multi'
  const isChosen = (id: string) => (props.mode === 'multi' ? props.value.includes(id) : props.value === id)

  const choose = (city: City) => {
    if (props.mode === 'multi') {
      props.onChange(props.value.includes(city.id) ? props.value.filter((id) => id !== city.id) : [...props.value, city.id])
    } else {
      props.onChange(city)
    }
  }

  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      {/* Outside the list, so typing never remounts it (the offers-search rule). */}
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={copy.search}
        placeholder={copy.search}
        autoComplete="off"
        className="w-full rounded-card border border-hairline bg-surface px-3 py-2.5 text-[13px] text-text
          focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy"
      />

      <div
        role={multi ? 'group' : 'radiogroup'}
        aria-label={copy.picker}
        className="max-h-80 overflow-y-auto rounded-card border border-hairline bg-surface"
      >
        {groups.length === 0 ? (
          <p role="status" className="px-3 py-4 text-[13px] text-text-muted">{copy.noMatches}</p>
        ) : (
          groups.map(({ region, cities: inRegion }) => (
            <fieldset key={region} className="border-b border-hairline p-1 last:border-b-0">
              <legend className="px-2 pt-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
                {copy.region[region]}
              </legend>
              {inRegion.map((city) => {
                const disabled = disabledIds?.has(city.id) === true
                return (
                  <label
                    key={city.id}
                    className={`flex items-center gap-3 rounded-card px-2 py-2 text-[13px] text-text
                      has-[:checked]:bg-tint-info
                      ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-ground'}`}
                  >
                    <input
                      type={multi ? 'checkbox' : 'radio'}
                      name={groupName}
                      value={city.id}
                      checked={isChosen(city.id)}
                      disabled={disabled}
                      // A disabled control cannot be clicked in a browser, but a synthetic event
                      // (and some assistive technology) can still reach the handler: the component's
                      // own promise is that a disabled city is never chosen.
                      onChange={() => { if (!disabled) choose(city) }}
                      className="size-4 accent-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy"
                    />
                    <span>
                      <span className="font-medium">{city.name}</span>
                      <span className="text-text-muted">{`, ${city.countryName}`}</span>
                      {notes?.has(city.id) && <span className="text-text-muted">{` · ${notes.get(city.id)}`}</span>}
                    </span>
                  </label>
                )
              })}
            </fieldset>
          ))
        )}
      </div>
    </div>
  )
}

export default CityPicker
