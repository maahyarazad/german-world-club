import { useCityCatalogue } from '../lib/cities'
import type { CatalogueAudience } from '../lib/cities'
import { useTranslations } from '../i18n/index'

/**
 * A "City" filter for lists that staff, merchant and partner accounts read (feature 050).
 *
 * Those accounts have no city of their own and are never limited to one, so a list that mixes
 * cities lets them narrow to one. A Member never sees this control: their lists are their own
 * city's, and there is nothing to choose. The catalogue is the shared in-memory copy
 * (`useCityCatalogue`); while it loads or if it fails the select simply offers "All cities", which
 * is the unfiltered list, so a failed catalogue never blocks the page it sits on.
 */
export function CityFilter({ audience, value, onChange, className = '' }: {
  audience: CatalogueAudience
  value: string
  onChange: (cityId: string) => void
  className?: string
}) {
  const t = useTranslations()
  const { cities } = useCityCatalogue(audience)
  return (
    <label className={`flex flex-col gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted ${className}`}>
      {t.city.filter.label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-card border border-hairline bg-surface px-3 py-2.5 text-[13px] font-normal normal-case tracking-normal text-text"
      >
        <option value="">{t.city.filter.all}</option>
        {cities.map((c) => <option key={c.id} value={c.id}>{`${c.name}, ${c.countryName}`}</option>)}
      </select>
    </label>
  )
}

export default CityFilter
