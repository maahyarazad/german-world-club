import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { PROBLEMS } from '@gwc/contracts/errors'
import type { BlockingOffer, OrganisationCity, TeamMember } from '@gwc/contracts/cities'
import { ApiError } from '../lib/api'
import { useCityCatalogue } from '../lib/cities'
import { useAction } from '../lib/useAction'
import { useReveal } from '../lib/useReveal'
import { fill, formatDate } from '../lib/format'
import { useCapabilities } from '../lib/capabilities'
import { useLocale, useTranslations } from '../i18n/index'
import CityPicker from '../components/CityPicker'
import PageHeader from '../components/ui/PageHeader'
import PageLoader from '../components/ui/PageLoader'
import Card from '../components/ui/Card'
import Button from '../components/ui/Button'
import StatusPill from '../components/ui/StatusPill'
import type { StatusTone } from '../components/ui/StatusPill'
import { FormMessage } from '../components/ui/Field'
import { merchantApi } from './api'

const TONE: Record<OrganisationCity['status'], StatusTone> = { authorised: 'success', pending: 'pending', declined: 'danger' }
const label = (c: { name: string; countryName: string }) => `${c.name}, ${c.countryName}`
/** Pending first, as the server orders them, would bury the usable ones: authorised, waiting, declined. */
const byStatus: Record<OrganisationCity['status'], number> = { authorised: 0, pending: 1, declined: 2 }

type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; cities: OrganisationCity[] }

/**
 * A merchant organisation's cities (feature 050, US5): where its offers may run, and the standing of each
 * request. The Owner asks for one or more cities at once and sees the answers here; a Manager or Staff account sees only the
 * cities assigned to them and has no way to ask.
 *
 * What is allowed is the server's to say. The page shows the rows it is sent, offers "Request again"
 * only on a declined row, and sends only city ids: the organisation comes from the session. A failure
 * is logged like everywhere else; what stays in state is only what changes behaviour (`failed` keeps
 * the request panel open for another try, `Load` decides between the loader, the list and Try again).
 */
export function Cities() {
  const t = useTranslations()
  const { locale } = useLocale()
  const copy = t.merchantCities
  const { snapshot } = useCapabilities()
  // For what to SHOW only (no request controls for anyone else). The server refuses the request for a
  // Manager or Staff account whatever this says.
  const isOwner = snapshot?.role === 'owner'

  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [asking, setAsking] = useState(false)
  // The ids ticked in the request panel (a multi-select, like the Team section's), in the order they were ticked.
  const [chosen, setChosen] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  // Removing (US7). `confirming` is the authorised city whose "are you sure" is open; `blocked` and
  // `removeFailed` are the two answers a removal can need showing for: the offers that still hold the city
  // (the person can act on that), and a failure they can only retry.
  const [confirming, setConfirming] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<{ cityId: string; offers: BlockingOffer[] } | null>(null)
  const [removeFailed, setRemoveFailed] = useState<string | null>(null)
  // A request is sent from the bottom of the panel and answered at the top: bring the notice into view (feature 041).
  const noticeRef = useReveal<HTMLDivElement>(notice)

  // A promise chain, not async/await: every setState is in a callback, so the effect below sets none itself.
  const read = useCallback(() => {
    merchantApi.cities().then(
      (body) => setLoad({ phase: 'ready', cities: body?.cities ?? [] }),
      (error: unknown) => {
        console.error('Cities.load', error instanceof ApiError ? error.problem : error)
        setLoad({ phase: 'failed' })
      },
    )
  }, [])
  useEffect(() => { read() }, [read])

  // One city: "Request again" on a declined row. The panel's selection goes through `sendMany` below, and
  // the two stay apart on purpose: this route answers 409 for a city already on its way, which for one row is
  // the right thing to hear about; a selection of several must not fail wholesale for one stale city.
  const [send, sending] = useAction(
    'Cities.request',
    async (city: { id: string; name: string; countryName: string }) => {
      setFailed(false)
      const made = await merchantApi.requestCity(city.id)
      setLoad((current) => current.phase === 'ready'
        ? { phase: 'ready', cities: [...current.cities.filter((c) => c.city.id !== made.city.id), made] }
        : current)
      setNotice({ text: fill(copy.requested, { city: label(city) }) })
    },
    {
      onError: (error) => {
        console.error('Cities.request', error instanceof ApiError ? error.problem : error)
        // Someone (another tab, a co-owner) already asked: the list is stale, so read it again.
        if (error instanceof ApiError && error.problem?.type === PROBLEMS.CITY_ALREADY_REQUESTED.type) {
          read()
          return
        }
        setFailed(true)
      },
    },
  )

  // Several cities in one action (the panel's multi-select). A city already pending or authorised is not an
  // error: the server leaves it and says so in `skipped`, so a double click or a second tab changes nothing.
  const [sendMany, sendingMany] = useAction(
    'Cities.requestMany',
    async (cityIds: string[]) => {
      setFailed(false)
      const result = await merchantApi.requestCities(cityIds)
      setLoad((current) => current.phase === 'ready'
        ? {
            phase: 'ready',
            cities: [...current.cities.filter((c) => !result.requested.some((r) => r.city.id === c.city.id)), ...result.requested],
          }
        : current)
      // A skipped city is not in the answer, so its standing is read rather than guessed.
      if (result.skipped.length > 0) read()
      setAsking(false)
      setChosen([])
      const parts: string[] = []
      if (result.requested.length === 1) parts.push(fill(copy.requested, { city: label(result.requested[0]!.city) }))
      else if (result.requested.length > 1) {
        // "; " between them: each city is already "Name, Country", and commas would read as one long place.
        parts.push(fill(copy.requestedMany, { count: result.requested.length, cities: result.requested.map((r) => label(r.city)).join('; ') }))
      }
      if (result.skipped.length > 0) parts.push(fill(copy.requestSkipped, { count: result.skipped.length }))
      // A new object every time: `useReveal` keys on the value, so a second identical outcome is still brought into view.
      setNotice({ text: parts.join(' ') })
    },
    {
      // The selection and the panel stay as they were, so the person can try again without ticking it all over.
      onError: (error) => {
        console.error('Cities.requestMany', error instanceof ApiError ? error.problem : error)
        setFailed(true)
      },
    },
  )

  const [remove, removing] = useAction('Cities.remove', async (row: OrganisationCity) => {
    setBlocked(null)
    setRemoveFailed(null)
    try {
      await merchantApi.removeCity(row.city.id)
      setLoad((current) => current.phase === 'ready'
        ? { phase: 'ready', cities: current.cities.filter((c) => c.city.id !== row.city.id) }
        : current)
      setConfirming(null)
      setNotice({ text: fill(copy.removed, { city: label(row.city) }) })
    } catch (error) {
      console.error('Cities.remove', error instanceof ApiError ? error.problem : error)
      const type = error instanceof ApiError ? error.problem?.type : undefined
      if (type === PROBLEMS.CITY_HAS_ACTIVE_OFFERS.type) {
        const offers = (error instanceof ApiError ? (error.problem as unknown as { offers?: BlockingOffer[] } | null)?.offers : undefined) ?? []
        setBlocked({ cityId: row.city.id, offers })
        setConfirming(null)
      } else if (type === PROBLEMS.NOT_FOUND.type) {
        // Already gone (another tab, a Super Admin): the list is stale, so read it again.
        setConfirming(null)
        read()
      } else {
        setRemoveFailed(row.city.id)
      }
    }
  })

  if (load.phase === 'loading') return <PageLoader />
  if (load.phase === 'failed') {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={copy.title} />
        <FormMessage tone="danger" actions={<Button variant="secondary" onClick={() => { setLoad({ phase: 'loading' }); read() }}>{copy.retry}</Button>}>
          {copy.loadFailed}
        </FormMessage>
      </div>
    )
  }

  const rows = [...load.cities].sort((a, b) => byStatus[a.status] - byStatus[b.status] || a.city.name.localeCompare(b.city.name))
  const taken = new Set(rows.map((r) => r.city.id))

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={copy.title}
        subtitle={isOwner ? copy.intro : copy.introAssigned}
        actions={isOwner && !asking
          ? <Button onClick={() => { setNotice(null); setFailed(false); setAsking(true) }}>{copy.request}</Button>
          : undefined}
      />
      {notice && <FormMessage ref={noticeRef} tone="success">{notice.text}</FormMessage>}

      {isOwner && asking && (
        <Card title={copy.requestChoose}>
          <RequestPanel
            taken={taken}
            chosen={chosen}
            failed={failed}
            sending={sendingMany}
            onChoose={(ids) => { setFailed(false); setChosen(ids) }}
            onSend={() => { if (chosen.length > 0) void sendMany(chosen) }}
            onCancel={() => { setAsking(false); setChosen([]); setFailed(false) }}
          />
        </Card>
      )}

      {rows.length === 0 ? (
        <Card><p className="text-[14px] text-text-muted">{isOwner ? copy.empty : copy.noneAssigned}</p></Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.city.id}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h2 className="text-[16px] font-semibold text-text">{label(row.city)}</h2>
                    <p className="text-[12px] text-text-muted">
                      {fill(copy.requestedOn, { date: formatDate(row.requestedAt, locale) })}
                      {row.decidedAt ? ` · ${fill(copy.decidedOn, { date: formatDate(row.decidedAt, locale) })}` : ''}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {/* The word carries the meaning; the tint only reinforces it. */}
                      <StatusPill tone={TONE[row.status]}>{copy.status[row.status]}</StatusPill>
                      {row.status === 'authorised' && (
                        <span className="text-[12px] text-text-muted">{fill(copy.activeOffers, { count: row.activeOfferCount })}</span>
                      )}
                    </div>
                  </div>
                  {isOwner && (
                    <div className="flex flex-wrap gap-2">
                      {row.status === 'declined' && (
                        <Button variant="secondary" loading={sending} onClick={() => void send(row.city)}>{copy.requestAgain}</Button>
                      )}
                      {/* A waiting request or a declined one is cheap to take back: no question. An authorised city has
                          assignments and a history, so it asks first. */}
                      {row.status === 'pending' && (
                        <Button variant="secondary" loading={removing} onClick={() => void remove(row)}>{copy.cancelRequest}</Button>
                      )}
                      {row.status === 'declined' && (
                        <Button variant="secondary" loading={removing} onClick={() => void remove(row)}>{copy.remove}</Button>
                      )}
                      {row.status === 'authorised' && confirming !== row.city.id && (
                        <Button variant="secondary" onClick={() => { setNotice(null); setBlocked(null); setRemoveFailed(null); setConfirming(row.city.id) }}>
                          {copy.remove}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {isOwner && confirming === row.city.id && (
                  <div className="mt-4 flex flex-col gap-3 border-t border-hairline pt-4">
                    <p className="text-[14px] text-text">{fill(copy.removeConfirm, { city: label(row.city) })}</p>
                    <div className="flex flex-wrap gap-2">
                      {/* No red button in this console: a destructive action is a secondary button behind a question (FR-020). */}
                      <Button variant="secondary" loading={removing} onClick={() => void remove(row)}>{fill(copy.removeConfirmYes, { city: row.city.name })}</Button>
                      <Button variant="quiet" disabled={removing} onClick={() => setConfirming(null)}>{copy.removeKeep}</Button>
                    </div>
                  </div>
                )}
                {blocked?.cityId === row.city.id && (
                  <div className="mt-4 flex flex-col gap-2">
                    <FormMessage tone="danger">{fill(copy.removeBlocked, { city: label(row.city) })}</FormMessage>
                    <ul className="flex flex-col gap-1">
                      {blocked.offers.map((offer) => (
                        <li key={offer.id}>
                          <Link to={`/konsole/merchant/angebote/${offer.id}`} className="text-[13px] font-semibold text-navy hover:underline">{offer.title}</Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {removeFailed === row.city.id && <div className="mt-4"><FormMessage tone="danger">{copy.removeFailed}</FormMessage></div>}
              </Card>
            </li>
          ))}
        </ul>
      )}

      {isOwner && <TeamSection authorisedIds={new Set(rows.filter((r) => r.status === 'authorised').map((r) => r.city.id))} onStale={read} />}
    </div>
  )
}

type TeamLoad = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; team: TeamMember[] }

/**
 * Which cities each Manager and Staff account may author offers in (feature 050, US6). Owner only: the page
 * never renders it for anyone else, and the server refuses the calls whatever the page does.
 *
 * It lists Managers and Staff, not the Owner (who holds every authorised city and cannot be assigned any),
 * and offers only authorised cities, because the server refuses any other. `onStale` is for the one refusal
 * that means this page is out of date (a city stopped being assignable since it was read): the standings
 * and the team are both read again rather than patched by guesswork.
 */
function TeamSection({ authorisedIds, onStale }: { authorisedIds: ReadonlySet<string>; onStale: () => void }) {
  const t = useTranslations()
  const copy = t.merchantCities.team
  const [load, setLoad] = useState<TeamLoad>({ phase: 'loading' })
  const [editing, setEditing] = useState<TeamMember | null>(null)
  const [ticked, setTicked] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const noticeRef = useReveal<HTMLDivElement>(notice)

  const read = useCallback(() => {
    merchantApi.team().then(
      (body) => setLoad({ phase: 'ready', team: body?.team ?? [] }),
      (error: unknown) => {
        console.error('TeamSection.load', error instanceof ApiError ? error.problem : error)
        setLoad({ phase: 'failed' })
      },
    )
  }, [])
  useEffect(() => { read() }, [read])

  const nameOf = (m: TeamMember) => m.displayName ?? copy.unnamed

  const [save, saving] = useAction(
    'TeamSection.save',
    async () => {
      if (!editing) return
      setFailed(false)
      const saved = await merchantApi.assignCities(editing.id, ticked)
      setLoad((current) => current.phase === 'ready'
        ? { phase: 'ready', team: current.team.map((m) => (m.id === saved.id ? saved : m)) }
        : current)
      setNotice({ text: fill(copy.saved, { name: nameOf(editing) }) })
      setEditing(null)
    },
    {
      onError: (error) => {
        console.error('TeamSection.save', error instanceof ApiError ? error.problem : error)
        if (error instanceof ApiError && error.problem?.type === PROBLEMS.CITY_NOT_ASSIGNABLE.type) {
          setEditing(null)
          setLoad({ phase: 'loading' })
          read()
          onStale()
          return
        }
        setFailed(true)
      },
    },
  )

  if (load.phase === 'loading') return <PageLoader size="md" className="min-h-0 py-6" />
  if (load.phase === 'failed') {
    return (
      <FormMessage tone="danger" actions={<Button variant="secondary" onClick={() => { setLoad({ phase: 'loading' }); read() }}>{copy.retry}</Button>}>
        {copy.loadFailed}
      </FormMessage>
    )
  }

  const people = load.team.filter((m) => m.role !== 'owner')
  const canAssign = authorisedIds.size > 0

  return (
    <section className="flex flex-col gap-4" aria-labelledby="team-heading">
      <div className="flex flex-col gap-1">
        <h2 id="team-heading" className="text-[18px] font-semibold text-text">{copy.title}</h2>
        <p className="text-[14px] text-text-muted">{copy.intro}</p>
      </div>
      {notice && <FormMessage ref={noticeRef} tone="success">{notice.text}</FormMessage>}
      {!canAssign && people.length > 0 && <p className="text-[14px] text-text-muted">{copy.noneAuthorised}</p>}

      {people.length === 0 ? (
        <Card><p className="text-[14px] text-text-muted">{copy.empty}</p></Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {people.map((member) => (
            <li key={member.id}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-[16px] font-semibold text-text">{nameOf(member)}</h3>
                    <p className="text-[12px] text-text-muted">{copy.roles[member.role as 'manager' | 'staff']}</p>
                    <TeamCities ids={member.cityIds} />
                  </div>
                  {canAssign && editing?.id !== member.id && (
                    <Button variant="secondary" onClick={() => { setNotice(null); setFailed(false); setTicked(member.cityIds); setEditing(member) }}>
                      {copy.edit}
                    </Button>
                  )}
                </div>
                {editing?.id === member.id && (
                  <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
                    <h4 className="text-[14px] font-semibold text-text">{fill(copy.editTitle, { name: nameOf(member) })}</h4>
                    <AssignPanel authorisedIds={authorisedIds} ticked={ticked} onChange={setTicked} />
                    {failed && <FormMessage tone="danger">{copy.saveFailed}</FormMessage>}
                    <div className="flex flex-wrap gap-2">
                      <Button loading={saving} onClick={() => void save()}>{copy.save}</Button>
                      <Button variant="secondary" disabled={saving} onClick={() => { setEditing(null); setFailed(false) }}>{copy.cancel}</Button>
                    </div>
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** City names for ids: the catalogue is the club's one source of names, and is shared with the request panel. */
function TeamCities({ ids }: { ids: readonly string[] }) {
  const copy = useTranslations().merchantCities.team
  const catalogue = useCityCatalogue('merchant')
  if (ids.length === 0) return <p className="text-[13px] text-text-muted">{copy.noCities}</p>
  const names = new Map(catalogue.cities.map((c) => [c.id, label(c)]))
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1">
      {ids.map((id) => (
        // Until the catalogue arrives the slug stands in, which is readable and never wrong.
        <li key={id} className="text-[13px] text-text">{names.get(id) ?? id}</li>
      ))}
    </ul>
  )
}

/** Only the organisation's authorised cities, from the same catalogue the request panel uses. */
function AssignPanel({ authorisedIds, ticked, onChange }: { authorisedIds: ReadonlySet<string>; ticked: readonly string[]; onChange: (ids: string[]) => void }) {
  const t = useTranslations()
  const catalogue = useCityCatalogue('merchant')
  if (catalogue.failed) {
    return (
      <FormMessage tone="danger" actions={<Button variant="secondary" onClick={catalogue.reload}>{t.city.gate.retry}</Button>}>
        {t.city.gate.loadFailed}
      </FormMessage>
    )
  }
  if (catalogue.loading) return <PageLoader size="md" className="min-h-0 py-6" />
  return <CityPicker mode="multi" cities={catalogue.cities.filter((c) => authorisedIds.has(c.id))} value={ticked} onChange={onChange} />
}

/** The catalogue is fetched only when the Owner asks to request: most visits to this page never do. */
function RequestPanel({ taken, chosen, failed, sending, onChoose, onSend, onCancel }: {
  taken: ReadonlySet<string>
  chosen: readonly string[]
  failed: boolean
  sending: boolean
  onChoose: (ids: string[]) => void
  onSend: () => void
  onCancel: () => void
}) {
  const t = useTranslations()
  const copy = t.merchantCities
  const catalogue = useCityCatalogue('merchant')

  return (
    <div className="flex flex-col gap-3">
      {catalogue.failed ? (
        <FormMessage tone="danger" actions={<Button variant="secondary" onClick={catalogue.reload}>{t.city.gate.retry}</Button>}>
          {t.city.gate.loadFailed}
        </FormMessage>
      ) : catalogue.loading ? (
        <PageLoader size="md" className="min-h-0 py-6" />
      ) : (
        // The same multi-select the Team section uses to give a Manager cities, so both behave and look alike.
        <CityPicker mode="multi" cities={catalogue.cities} value={chosen} disabledIds={taken} onChange={onChoose} />
      )}
      {failed && <FormMessage tone="danger">{copy.requestFailed}</FormMessage>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={chosen.length === 0} loading={sending} onClick={onSend}>{copy.requestSend}</Button>
        <Button variant="secondary" disabled={sending} onClick={onCancel}>{copy.requestCancel}</Button>
        {chosen.length > 0 && (
          <span className="text-[13px] text-text-muted" aria-live="polite">{fill(copy.requestSelected, { count: chosen.length })}</span>
        )}
      </div>
    </div>
  )
}

export default Cities
