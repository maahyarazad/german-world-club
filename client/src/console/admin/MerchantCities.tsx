import { useCallback, useEffect, useState } from 'react'
import { Navigate } from 'react-router'
import { PROBLEMS } from '@gwc/contracts/errors'
import type { BlockingOffer, CityAuthorisation, CityDecision, CityRequestRow } from '@gwc/contracts/cities'
import { CITY_AUTHORISATIONS } from '@gwc/contracts/cities'
import { get, put, del, ApiError } from '../../lib/api'
import { useCapabilities } from '../../lib/capabilities'
import { useAction } from '../../lib/useAction'
import { useReveal } from '../../lib/useReveal'
import { fill, formatDate } from '../../lib/format'
import { useLocale, useTranslations } from '../../i18n/index'
import RequireGrant from '../RequireGrant'
import PageHeader from '../../components/ui/PageHeader'
import PageLoader from '../../components/ui/PageLoader'
import Card from '../../components/ui/Card'
import Button from '../../components/ui/Button'
import StatusPill from '../../components/ui/StatusPill'
import type { StatusTone } from '../../components/ui/StatusPill'
import { FormMessage } from '../../components/ui/Field'

const TONE: Record<CityAuthorisation, StatusTone> = { authorised: 'success', pending: 'pending', declined: 'danger' }

type Page = { items: CityRequestRow[]; nextCursor: string | null }
type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; items: CityRequestRow[]; nextCursor: string | null }

/**
 * Staff decisions on merchant city requests (feature 050, US5). A Super Admin's: the route declares
 * `merchant_offers` and the server's handler narrows it, and this page sends anyone else back to the
 * console's home without asking for the queue, so a plain staff member never sees an unauthorised
 * list flash by. Hiding is not the protection (the server refuses both calls); it is only courtesy.
 *
 * Authorise and Decline carry no reason, because the spec asks for none. A request another Super
 * Admin decided first answers `city-request-decided`: the page says what it became and drops the row,
 * rather than leaving a button that can only fail.
 */
export function MerchantCities() {
  const { snapshot } = useCapabilities()
  // The capabilities are read before this renders (the console shell waits for them), so a missing
  // flag here is a real "not a super admin", not "not loaded yet".
  if (snapshot && snapshot.isSuperadmin !== true) return <Navigate to="/konsole/admin" replace />
  return (
    <RequireGrant module="merchant_offers" flag="read">
      <Queue />
    </RequireGrant>
  )
}

function Queue() {
  const t = useTranslations()
  const { locale } = useLocale()
  const copy = t.adminCityRequests
  const [status, setStatus] = useState<CityAuthorisation>('pending')
  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [moreFailed, setMoreFailed] = useState(false)
  const [message, setMessage] = useState<{ tone: 'danger' | 'success'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // The row whose "are you sure" is open (US7): removal ends the organisation's assignments, so it asks first.
  const [confirming, setConfirming] = useState<string | null>(null)
  // A success is brought into view (feature 041); a refusal is not, so it is keyed on success alone.
  const messageRef = useReveal<HTMLDivElement>(message?.tone === 'success' ? message : null)

  // A promise chain, not async/await: every setState is in a callback, so the effect below sets none itself.
  const read = useCallback((which: CityAuthorisation, cursor?: string) => {
    const query = new URLSearchParams({ status: which, ...(cursor ? { cursor } : {}) })
    ;(get(`/admin/merchant-cities?${query.toString()}`) as Promise<Page>).then(
      (page) => {
        setMoreFailed(false)
        setLoad((current) => ({
          phase: 'ready',
          items: cursor && current.phase === 'ready' ? [...current.items, ...page.items] : page.items,
          nextCursor: page.nextCursor,
        }))
      },
      (error: unknown) => {
        console.error('MerchantCities.load', error instanceof ApiError ? error.problem : error)
        if (cursor) setMoreFailed(true)
        else setLoad({ phase: 'failed' })
      },
    )
  }, [])
  useEffect(() => { read(status) }, [read, status])

  const [decide] = useAction(
    'MerchantCities.decide',
    async (row: CityRequestRow, decision: CityDecision) => {
      setMessage(null)
      setBusy(`${row.organisationId}/${row.city.id}`)
      try {
        await put(`/admin/merchant-cities/${row.organisationId}/${row.city.id}/decision`, { decision })
        setLoad((current) => current.phase === 'ready'
          ? { ...current, items: current.items.filter((r) => r !== row) } : current)
      } catch (error) {
        console.error('MerchantCities.decide', error instanceof ApiError ? error.problem : error)
        if (error instanceof ApiError && error.problem?.type === PROBLEMS.CITY_REQUEST_DECIDED.type) {
          const current = (error.problem as unknown as { currentStatus?: CityAuthorisation }).currentStatus
          setMessage({ tone: 'danger', text: current ? fill(copy.alreadyDecided, { status: copy.statuses[current] }) : copy.decideFailed })
          setLoad((now) => now.phase === 'ready' ? { ...now, items: now.items.filter((r) => r !== row) } : now)
        } else {
          setMessage({ tone: 'danger', text: copy.decideFailed })
        }
      } finally {
        setBusy(null)
      }
    },
  )

  const [remove] = useAction(
    'MerchantCities.remove',
    async (row: CityRequestRow) => {
      setMessage(null)
      setBusy(`${row.organisationId}/${row.city.id}`)
      const where = { city: `${row.city.name}, ${row.city.countryName}`, organisation: row.organisationName }
      try {
        await del(`/admin/merchant-cities/${row.organisationId}/${row.city.id}`)
        setLoad((current) => current.phase === 'ready' ? { ...current, items: current.items.filter((r) => r !== row) } : current)
        setConfirming(null)
        setMessage({ tone: 'success', text: fill(copy.removed, where) })
      } catch (error) {
        console.error('MerchantCities.remove', error instanceof ApiError ? error.problem : error)
        setConfirming(null)
        const type = error instanceof ApiError ? error.problem?.type : undefined
        if (type === PROBLEMS.CITY_HAS_ACTIVE_OFFERS.type) {
          const offers = (error as ApiError).problem as unknown as { offers?: BlockingOffer[] }
          setMessage({ tone: 'danger', text: fill(copy.removeBlocked, { ...where, offers: (offers.offers ?? []).map((o) => o.title).join(', ') }) })
        } else if (type === PROBLEMS.NOT_FOUND.type) {
          // Already gone, or no longer authorised: the list is stale, so read it again.
          read(status)
        } else {
          setMessage({ tone: 'danger', text: copy.removeFailed })
        }
      } finally {
        setBusy(null)
      }
    },
  )

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={copy.title} subtitle={copy.subtitle} />
      {message && <FormMessage ref={message.tone === 'success' ? messageRef : undefined} tone={message.tone}>{message.text}</FormMessage>}

      <label className="flex max-w-xs flex-col gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">
        {copy.status}
        <select
          value={status}
          onChange={(e) => { setLoad({ phase: 'loading' }); setMessage(null); setConfirming(null); setStatus(e.target.value as CityAuthorisation) }}
          className="rounded-card border border-hairline bg-surface px-3 py-2.5 text-[13px] font-normal normal-case tracking-normal text-text"
        >
          {CITY_AUTHORISATIONS.map((s) => <option key={s} value={s}>{copy.filter[s]}</option>)}
        </select>
      </label>

      {load.phase === 'loading' ? (
        <PageLoader />
      ) : load.phase === 'failed' ? (
        <FormMessage tone="danger" actions={<Button variant="secondary" onClick={() => { setLoad({ phase: 'loading' }); read(status) }}>{copy.retry}</Button>}>
          {copy.loadFailed}
        </FormMessage>
      ) : load.items.length === 0 ? (
        <Card><p className="text-[14px] text-text-muted">{status === 'pending' ? copy.empty : copy.emptyFiltered}</p></Card>
      ) : (
        <Card>
          <table className="w-full text-left text-[13px]">
            <thead className="text-[11px] uppercase tracking-[0.06em] text-text-muted">
              <tr>
                <th className="py-2 pr-3 font-semibold">{copy.organisation}</th>
                <th className="py-2 pr-3 font-semibold">{copy.city}</th>
                <th className="py-2 pr-3 font-semibold">{copy.requested}</th>
                <th className="py-2 pr-3 font-semibold">{copy.status}</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {load.items.map((row) => {
                const key = `${row.organisationId}/${row.city.id}`
                return (
                  <tr key={key} className="border-t border-hairline">
                    {/* The public name only: legal name, fee tier and people are not part of this list. */}
                    <td className="py-2 pr-3">{row.organisationName}</td>
                    <td className="py-2 pr-3">{`${row.city.name}, ${row.city.countryName}`}</td>
                    <td className="py-2 pr-3">{formatDate(row.requestedAt, locale)}</td>
                    <td className="py-2 pr-3"><StatusPill tone={TONE[row.status]}>{copy.statuses[row.status]}</StatusPill></td>
                    <td className="py-2 text-right">
                      {row.status === 'pending' && (
                        <div className="flex justify-end gap-2">
                          <Button loading={busy === key} disabled={busy !== null} onClick={() => void decide(row, 'authorised')}>{copy.authorise}</Button>
                          <Button variant="secondary" disabled={busy !== null} onClick={() => void decide(row, 'declined')}>{copy.decline}</Button>
                        </div>
                      )}
                      {row.status === 'authorised' && confirming !== key && (
                        <Button variant="secondary" disabled={busy !== null} onClick={() => { setMessage(null); setConfirming(key) }}>{copy.remove}</Button>
                      )}
                      {row.status === 'authorised' && confirming === key && (
                        <div className="flex flex-col items-end gap-2">
                          <p className="max-w-xs text-left text-[12px] text-text">
                            {fill(copy.removeConfirm, { city: `${row.city.name}, ${row.city.countryName}`, organisation: row.organisationName })}
                          </p>
                          <div className="flex gap-2">
                            {/* No red button in this console: a destructive action is a secondary button behind a question. */}
                            <Button variant="secondary" loading={busy === key} disabled={busy !== null} onClick={() => void remove(row)}>{copy.removeConfirmYes}</Button>
                            <Button variant="quiet" disabled={busy !== null} onClick={() => setConfirming(null)}>{copy.removeKeep}</Button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {load.nextCursor && (
            <div className="mt-3 flex items-center gap-3">
              <Button variant="secondary" onClick={() => read(status, load.nextCursor ?? undefined)}>{copy.loadMore}</Button>
              {moreFailed && <span className="text-[12px] text-text-muted">{copy.loadFailed}</span>}
            </div>
          )}
        </Card>
      )}
    </div>
  )
}

export default MerchantCities
