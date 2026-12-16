import { useState } from 'react'
import { Link } from 'react-router'
import { PROBLEMS } from '@gwc/contracts/errors'
import type {
  ChangeCityRequest, City, CityConfirmationStaleExtensions, CityOpenRecordsExtensions, MemberCity,
} from '@gwc/contracts/cities'

import { put, ApiError } from '../../lib/api'
import { useCityCatalogue } from '../../lib/cities'
import { useAction } from '../../lib/useAction'
import { useReveal } from '../../lib/useReveal'
import { fill, formatDate } from '../../lib/format'
import { useLocale, useTranslations } from '../../i18n/index'
import { useMemberCity } from '../useMemberCity'
import { useRefreshOwnCity } from '../own-city'
import CityPicker from '../../components/CityPicker'
import Card from '../../components/ui/Card'
import Button from '../../components/ui/Button'
import PageLoader from '../../components/ui/PageLoader'
import { FormMessage } from '../../components/ui/Field'

/**
 * The Member's city on their profile, and the way to change it (feature 050, US3).
 *
 * Everything it says about whether a change is open comes from `GET /member/city`: `canChange`,
 * `reason`, `nextWindowOn`. It works none of that out, because the rule lives in one place and a
 * client that could compute it would one day disagree with the server. The confirmation names the
 * current city, the new one and the exact date, and the request echoes back the two facts the
 * Member was shown (`confirm`), so a screen left open across the first of the month, or a city
 * changed on another device meanwhile, is refused as stale instead of silently applied.
 *
 * A failure is logged like everywhere else. What survives in state changes behaviour: `failed`
 * keeps the confirmation open for a retry, and a stale refusal replaces the facts with the ones it
 * carries (no second request: the Member decides again with the new facts in front of them).
 */

type Notice = { tone: 'success' | 'info'; text: string }

const label = (c: { name: string; countryName: string }) => `${c.name}, ${c.countryName}`

/** A `YYYY-MM-DD` the server stated, shown as that calendar day (never shifted by the viewer's time zone). */
function onDate(iso: string, locale: Parameters<typeof formatDate>[1]) {
  const [y, m, d] = iso.split('-').map(Number)
  return formatDate(new Date(y!, m! - 1, d!, 12), locale)
}

export function CitySection() {
  const t = useTranslations()
  const { locale } = useLocale()
  const copy = t.city
  const own = useMemberCity()
  const refreshOwnCity = useRefreshOwnCity()

  // The facts a refusal or a success carried, which are newer than what was read on load.
  const [newer, setNewer] = useState<MemberCity | null>(null)
  const [picking, setPicking] = useState(false)
  const [chosen, setChosen] = useState<City | null>(null)
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  // Only a success is brought into view; a refusal sits next to the button that was just pressed.
  const noticeRef = useReveal<HTMLDivElement>(notice?.tone === 'success' ? notice : null)

  const facts = newer ?? own.memberCity

  const [apply, applying] = useAction(
    'CitySection.apply',
    async () => {
      if (!chosen || !facts) return
      setFailed(false)
      const body: ChangeCityRequest = {
        cityId: chosen.id,
        confirm: { fromCityId: facts.city?.id ?? null, nextWindowOn: facts.nextWindowOn },
      }
      const next = (await put('/member/city', body)) as MemberCity
      setNewer(next)
      setPicking(false)
      setChosen(null)
      setNotice({ tone: 'success', text: fill(copy.changed, { city: label(chosen) }) })
      // The rest of the member area names the city from the shell's copy.
      refreshOwnCity()
    },
    {
      onError: (error) => {
        console.error('CitySection.apply', error instanceof ApiError ? error.problem : error)
        if (error instanceof ApiError && error.problem?.type === PROBLEMS.CITY_CONFIRMATION_STALE.type) {
          const current = (error.problem as unknown as Partial<CityConfirmationStaleExtensions>).current
          if (current) setNewer(current)
          else own.refresh()
          setPicking(false)
          setChosen(null)
          setNotice({ tone: 'info', text: copy.stale })
          return
        }
        if (error instanceof ApiError && error.problem?.type === PROBLEMS.CITY_OPEN_RECORDS.type) {
          // A listing went live after this page was read. The refusal names it, so the screen can say
          // which, and the Member is back on the blocked state with the list in front of them.
          const { openRecords } = error.problem as unknown as Partial<CityOpenRecordsExtensions>
          if (facts && openRecords) setNewer({ ...facts, canChange: false, reason: 'open-records', openRecords })
          else own.refresh()
          setPicking(false)
          setChosen(null)
          return
        }
        setFailed(true)
      },
    },
  )

  if (own.failed && !newer) {
    return (
      <Card lift title={copy.section.title}>
        <FormMessage
          tone="danger"
          actions={<Button variant="secondary" onClick={own.refresh}>{copy.gate.retry}</Button>}
        >
          {copy.section.loadFailed}
        </FormMessage>
      </Card>
    )
  }
  // Never a "no city" state for a Member whose answer is simply on its way.
  if (!facts) {
    return (
      <Card lift title={copy.section.title}>
        <PageLoader size="md" className="min-h-0 py-6" />
      </Card>
    )
  }

  const categoryName = (category: string) => (t.memberMarketplace.categories as Record<string, string>)[category] ?? category
  const current = facts.city
  const date = onDate(facts.nextWindowOn, locale)
  const blocked =
    facts.reason === 'month-used' ? fill(copy.section.blockedMonthUsed, { date })
    : facts.reason === 'open-records' ? copy.section.blockedOpenRecords
    : null

  return (
    <Card lift title={copy.section.title}>
      <div className="flex flex-col gap-4">
        {current && <p className="text-[15px] font-semibold text-text">{label(current)}</p>}

        {notice && (
          <FormMessage ref={noticeRef} tone={notice.tone}>{notice.text}</FormMessage>
        )}

        {blocked && <p className="text-[13px] text-text-muted">{blocked}</p>}

        {facts.reason === 'open-records' && facts.openRecords.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-[13px] font-semibold text-text">{copy.openRecords.heading}</h3>
            <ul aria-label={copy.openRecords.heading} className="flex flex-col gap-1 text-[13px]">
              {facts.openRecords.map((record) => (
                <li key={record.id}>
                  {/* Only id, title and category reach this screen: enough to name a listing, nothing of its body. */}
                  <Link to={`/konsole/mitglied/marktplatz/${record.id}`} className="font-semibold text-navy hover:underline">{record.title}</Link>
                  <span className="text-text-muted"> · {categoryName(record.category)}</span>
                </li>
              ))}
            </ul>
            <div>
              {/* Where they can actually close them: the Marketplace's own-listings view. */}
              <Link to="/konsole/mitglied?view=mine" className="text-[13px] font-semibold text-navy hover:underline">{copy.openRecords.manage}</Link>
            </div>
          </div>
        )}

        {!picking && (
          <div>
            <Button
              variant="secondary"
              disabled={!facts.canChange}
              onClick={() => { setNotice(null); setPicking(true) }}
            >
              {copy.section.change}
            </Button>
          </div>
        )}

        {picking && !chosen && (
          <ChoosePanel
            currentId={current?.id ?? null}
            onChoose={(city) => { setFailed(false); setChosen(city) }}
            onCancel={() => setPicking(false)}
          />
        )}

        {picking && chosen && (
          <div className="flex flex-col gap-3 rounded-card border border-hairline p-4">
            <h3 className="text-[15px] font-semibold text-text">{copy.confirm.title}</h3>
            <p className="text-[13px] text-text">
              {fill(copy.confirm.body, { from: current ? label(current) : '', to: label(chosen) })}
            </p>
            {/* FR-019: said before the change is spent, with the date, not "a month". */}
            <p className="text-[13px] font-semibold text-text">{fill(copy.confirm.warning, { date })}</p>
            {failed && <FormMessage tone="danger">{copy.changeFailed}</FormMessage>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void apply()} loading={applying}>
                {fill(copy.confirm.apply, { city: chosen.name })}
              </Button>
              <Button
                variant="secondary"
                disabled={applying}
                onClick={() => { setPicking(false); setChosen(null); setFailed(false) }}
              >
                {copy.confirm.cancel}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  )
}

/** The catalogue is fetched only when the Member asks to change: most visits to a profile never do. */
function ChoosePanel({ currentId, onChoose, onCancel }: {
  currentId: string | null
  onChoose: (city: City) => void
  onCancel: () => void
}) {
  const t = useTranslations()
  const copy = t.city
  const catalogue = useCityCatalogue('member')

  return (
    <div className="flex flex-col gap-3 rounded-card border border-hairline p-4">
      <h3 className="text-[15px] font-semibold text-text">{copy.section.chooseTitle}</h3>
      {catalogue.failed ? (
        <FormMessage
          tone="danger"
          actions={<Button variant="secondary" onClick={catalogue.reload}>{copy.gate.retry}</Button>}
        >
          {copy.gate.loadFailed}
        </FormMessage>
      ) : catalogue.loading ? (
        <PageLoader size="md" className="min-h-0 py-6" />
      ) : (
        <CityPicker
          cities={catalogue.cities}
          value={currentId}
          disabledIds={new Set(currentId ? [currentId] : [])}
          onChange={onChoose}
        />
      )}
      <div>
        <Button variant="secondary" onClick={onCancel}>{copy.confirm.cancel}</Button>
      </div>
    </div>
  )
}

export default CitySection
