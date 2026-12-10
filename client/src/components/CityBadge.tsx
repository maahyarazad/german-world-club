import { useState } from 'react'
import type { CityRef } from '@gwc/contracts/cities'

import { fill } from '../lib/format'
import { useTranslations } from '../i18n/index'

/**
 * Where something belongs (feature 050): `Name, Country` as a small tag.
 *
 * A thread post and a listing have one city; a store offer may have many. For several the
 * first is shown with a `+N` that opens the rest in place, so a long list never takes the
 * row's height until someone asks for it. Content that pre-dates the feature has no city and
 * draws nothing: that is "unlabelled", not a loading state, and no Member ever sees such a
 * row (the server shows a Member only their own city's content).
 *
 * City names are catalogue data and are not translated, so the label is the same in both
 * languages; only the `+N more` text is an interface string.
 */
export type CityBadgeProps = {
  cities: readonly CityRef[]
  className?: string
}

const TAG = 'inline-flex items-center rounded-card bg-ground px-2 py-0.5 text-[11px] font-medium text-text-muted'

const label = (city: CityRef) => `${city.name}, ${city.countryName}`

export function CityBadge({ cities, className = '' }: CityBadgeProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)

  if (cities.length === 0) return null

  const shown = open ? cities : cities.slice(0, 1)
  const hidden = cities.length - shown.length

  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {shown.map((city) => <span key={city.id} className={TAG}>{label(city)}</span>)}
      {hidden > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(true)}
          className={`${TAG} cursor-pointer text-navy hover:bg-hairline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy`}
        >
          {fill(t.city.label.more, { n: hidden })}
        </button>
      )}
    </span>
  )
}

export default CityBadge
