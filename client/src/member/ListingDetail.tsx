import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Listing } from '@gwc/contracts/marketplace'
import { get, ApiError } from '../lib/api'
import { formatDate } from '../lib/format'
import CityBadge from '../components/CityBadge'
import { useLocale, useTranslations } from '../i18n/index'
import { useCapabilities } from '../lib/capabilities'
import PageHeader from '../components/ui/PageHeader'
import PageLoader from '../components/ui/PageLoader'
import Card from '../components/ui/Card'
import Callout from '../components/ui/Callout'
import StatusPill from '../components/ui/StatusPill'
import OfferGallery from '../offers/OfferGallery'
import ListingRequest from './ListingRequest'
import { mediaOf } from './listing-media'

/**
 * One marketplace listing on its own page (feature 047), laid out like an offer's.
 *
 * Its photos are the offers carousel: `OfferGallery` draws the slides, one item
 * shows no controls, and no photo shows the club's fallback picture in the same
 * frame, so a listing without photos looks like an offer without photos. An
 * unknown id, a hidden listing and one that is not yours to see all answer 404
 * and all read "not available", so the page never confirms a listing exists.
 *
 * Failures go to the console; the one thing shown is the "not available" state,
 * because the person cannot proceed without knowing the page is not coming.
 */
const MODE_TONE = { offer: 'success', request: 'info' } as const

export function ListingDetail() {
  const t = useTranslations()
  const { locale } = useLocale()
  const { id = '' } = useParams()
  const { snapshot } = useCapabilities()
  // `undefined` is loading; `null` is "not available".
  const [listing, setListing] = useState<Listing | null | undefined>(undefined)

  useEffect(() => {
    const controller = new AbortController()
    setListing(undefined)
    get(`/marketplace/listings/${id}`, { signal: controller.signal })
      .then((body) => setListing(body as Listing))
      .catch((err) => {
        if (controller.signal.aborted) return
        console.error('ListingDetail.load', err instanceof ApiError ? err.problem : err)
        setListing(null)
      })
    return () => controller.abort()
  }, [id])

  if (listing === undefined) return <PageLoader />
  if (listing === null) {
    return (
      <div className="flex flex-col gap-4">
        <Callout variant="neutral" title={t.memberMarketplace.listingUnavailable}>{null}</Callout>
        <Link to="/konsole/mitglied" className="text-[13px] text-navy">← {t.memberMarketplace.backToMarketplace}</Link>
      </div>
    )
  }

  const details = Object.entries((listing as { details?: Record<string, unknown> }).details ?? {})
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
  const category = t.memberMarketplace.categories[listing.category] ?? listing.category

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <PageHeader
        title={listing.title}
        subtitle={`${category} · ${formatDate(listing.createdAt, locale)}${listing.owner?.displayName ? ` · ${listing.owner.displayName}` : ''}`}
        actions={<Link to="/konsole/mitglied" className="text-[13px] text-navy">← {t.memberMarketplace.backToMarketplace}</Link>}
      />

      <OfferGallery media={mediaOf(listing)} />

      <Card>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <StatusPill tone={MODE_TONE[listing.mode] ?? 'neutral'}>
            {t.memberMarketplace.modes[listing.mode] ?? listing.mode}
          </StatusPill>
          {/* The city it was published in (feature 050); none for a draft that was never published. */}
          {listing.city && <CityBadge cities={[listing.city]} />}
        </div>
        <p className="whitespace-pre-line text-[14px] text-text">{listing.body}</p>
        {details.length > 0 && (
          <dl className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {details.map(([key, value]) => (
              <div key={key}>
                <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-text-muted">{key}</dt>
                <dd className="text-[13px] text-text">{String(value)}</dd>
              </div>
            ))}
          </dl>
        )}
        {!listing.contact?.available && (
          <p className="mt-3 text-[11px] text-text-muted">{t.memberMarketplace.contactUnavailable}</p>
        )}
      </Card>

      {/* The way to answer a listing (feature 020). */}
      <ListingRequest listing={listing} memberId={snapshot?.kind === 'member' ? String(snapshot.id) : undefined} />
    </div>
  )
}

export default ListingDetail
