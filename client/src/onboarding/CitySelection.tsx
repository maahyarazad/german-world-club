import { useCallback, useState } from 'react'
import { useNavigate } from 'react-router'

import { PROBLEMS } from '@gwc/contracts/errors'
import type { City, ChangeCityRequest } from '@gwc/contracts/cities'

import { post, put, ApiError } from '../lib/api'
import { useCapabilities, homeFor } from '../lib/capabilities'
import { useCityCatalogue } from '../lib/cities'
import { useAction } from '../lib/useAction'
import { fill } from '../lib/format'
import { useTranslations } from '../i18n/index'
import { useMemberCity } from '../member/useMemberCity'
import AuthCard from '../auth/AuthCard'
import CityPicker from '../components/CityPicker'
import Button from '../components/ui/Button'
import AsyncButton from '../components/ui/AsyncButton'
import PageLoader from '../components/ui/PageLoader'
import { FormMessage } from '../components/ui/Field'

/**
 * The third step after approval and profiling (feature 050): a Member with no city is asked
 * for one, and reaches nothing else until they have chosen.
 *
 * Rendered by the console's route table for the `CITY_REQUIRED` capability status and for
 * nothing else; a typed URL into the member area lands here too, because the route guard
 * sends that status here before the area renders. The only other way out is signing out.
 *
 * What it knows comes from the server: the catalogue, and `nextWindowOn` from
 * `GET /member/city`, which the confirmation echoes back so a confirmation that no longer
 * describes reality (the month rolled over, the city was set on another device a moment
 * ago) is refused instead of silently applied. It never works out a date itself.
 *
 * A failure is logged, as everywhere. One thing survives in state, `failed`, because the
 * Member cannot proceed without knowing the save did not happen: it shows a generic line,
 * never the server's text (the server sends facts, the console sends sentences).
 */

/** Refusals that mean "you already have a city": the city was set on another device a moment ago. */
const ALREADY_PLACED: ReadonlySet<string> = new Set([
  PROBLEMS.CITY_CONFIRMATION_STALE.type,
  PROBLEMS.CITY_UNCHANGED.type,
  PROBLEMS.CITY_CHANGE_NOT_AVAILABLE.type,
])

export function CitySelection() {
  const t = useTranslations()
  const copy = t.city
  const navigate = useNavigate()
  const { refresh: refreshCapabilities, clear } = useCapabilities()
  const catalogue = useCityCatalogue('member')
  const own = useMemberCity()
  const [chosen, setChosen] = useState<City | null>(null)
  const [failed, setFailed] = useState(false)

  /** The Member has a city: take the new snapshot and go where their kind lands. */
  const enter = useCallback(async () => {
    const snapshot = await refreshCapabilities()
    if (snapshot) navigate(homeFor(snapshot.kind), { replace: true })
    else setFailed(true)
  }, [refreshCapabilities, navigate])

  const [apply, applying] = useAction(
    'CitySelection.apply',
    async () => {
      if (!chosen || !own.memberCity) return
      setFailed(false)
      const body: ChangeCityRequest = {
        cityId: chosen.id,
        confirm: { fromCityId: null, nextWindowOn: own.memberCity.nextWindowOn },
      }
      await put('/member/city', body)
      await enter()
    },
    {
      onError: (error) => {
        console.error('CitySelection.apply', error instanceof ApiError ? error.problem : error)
        if (error instanceof ApiError && ALREADY_PLACED.has(error.problem?.type)) {
          void enter()
          return
        }
        setFailed(true)
      },
    },
  )

  const signOut = async () => {
    try {
      await post('/auth/sign-out')
    } catch (error) {
      console.error('CitySelection.signOut', error instanceof ApiError ? error.problem : error)
    } finally {
      // Whatever the server said: nothing of this session stays in memory.
      clear()
      navigate('/konsole/anmelden', { replace: true })
    }
  }

  const signOutButton = <Button variant="quiet" onClick={signOut}>{copy.gate.signOut}</Button>

  if (catalogue.failed || own.failed) {
    return (
      <AuthCard title={copy.gate.title}>
        <div className="mt-4">
          <FormMessage tone="danger">{copy.gate.loadFailed}</FormMessage>
        </div>
        <div className="mt-6 flex flex-col gap-2">
          <Button onClick={() => { catalogue.reload(); own.refresh() }}>{copy.gate.retry}</Button>
          {signOutButton}
        </div>
      </AuthCard>
    )
  }

  // Never a blank list and never "choose a city" over a list that has not arrived.
  if (catalogue.loading || own.loading || !own.memberCity) {
    return (
      <AuthCard title={copy.gate.title}>
        <PageLoader size="md" className="min-h-0 py-6" />
        {/* Reachable even while the list is on its way: a slow or stuck request must not trap anyone. */}
        <div className="mt-2 flex flex-col gap-2">{signOutButton}</div>
      </AuthCard>
    )
  }

  // Set on another device while this screen was open: nothing to ask.
  if (own.memberCity.city !== null) {
    return (
      <AuthCard title={copy.gate.title}>
        <div className="mt-6 flex flex-col gap-2">
          <AsyncButton name="CitySelection.continue" onAction={enter}>{fill(copy.gate.apply, { city: own.memberCity.city.name })}</AsyncButton>
          {signOutButton}
        </div>
      </AuthCard>
    )
  }

  if (chosen) {
    const label = `${chosen.name}, ${chosen.countryName}`
    return (
      <AuthCard title={copy.gate.confirmTitle}>
        <p className="mt-2 text-[13px] text-text">{fill(copy.gate.confirmBody, { city: label })}</p>
        {/* FR-005: the first choice is the month's change, said before it is spent. */}
        <p className="mt-2 text-[13px] font-semibold text-text">{copy.firstChoice.confirm}</p>
        {failed && (
          <div className="mt-4">
            <FormMessage tone="danger">{copy.gate.saveFailed}</FormMessage>
          </div>
        )}
        <div className="mt-6 flex flex-col gap-2">
          <Button onClick={() => void apply()} loading={applying}>{fill(copy.gate.apply, { city: chosen.name })}</Button>
          <Button variant="secondary" disabled={applying} onClick={() => { setChosen(null); setFailed(false) }}>
            {copy.gate.chooseAnother}
          </Button>
          {signOutButton}
        </div>
      </AuthCard>
    )
  }

  return (
    <AuthCard title={copy.gate.title} subtitle={copy.gate.intro}>
      <div className="mt-5">
        <CityPicker cities={catalogue.cities} value={null} onChange={setChosen} />
      </div>
      <div className="mt-4 flex flex-col gap-2">{signOutButton}</div>
    </AuthCard>
  )
}

export default CitySelection
