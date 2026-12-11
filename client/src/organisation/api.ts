import type { Store, CreateStoreRequest, UpdateStoreRequest } from '@gwc/contracts/stores'
import type {
  MerchantOffer, CreateOfferRequest, UpdateOfferRequest, OfferCategory, OfferMedia,
} from '@gwc/contracts/offers'
import type { OrganisationCity, RequestCitiesResult, TeamMember } from '@gwc/contracts/cities'
import { get, post, patch, put, del } from '../lib/api'

/**
 * A merchant's own store and offers (feature 035), typed from the shared
 * contracts so a field renamed on the server is a type error here.
 *
 * Every path is "mine": the organisation is read from the session on the
 * server, so there is no id of an organisation to send, and nothing here can be
 * pointed at someone else's store.
 */
export const merchantApi = {
  store: () => get('/merchant/store') as Promise<Store>,
  createStore: (body: CreateStoreRequest) => post('/merchant/store', body) as Promise<Store>,
  updateStore: (body: UpdateStoreRequest) => patch('/merchant/store', body) as Promise<Store>,
  setCover: (assetId: string | null) => put('/merchant/store/cover', { assetId }) as Promise<Store>,
  setStoreMedia: (assetIds: string[]) => put('/merchant/store/media', { assetIds }) as Promise<Store>,

  offers: () => get('/merchant/offers') as Promise<{ items: MerchantOffer[] }>,
  createOffer: (body: CreateOfferRequest) => post('/merchant/offers', body) as Promise<MerchantOffer>,
  updateOffer: (id: string, body: UpdateOfferRequest) => patch(`/merchant/offers/${id}`, body) as Promise<MerchantOffer>,
  setOfferMedia: (id: string, assetIds: string[]) => put(`/merchant/offers/${id}/media`, { assetIds }) as Promise<MerchantOffer>,
  /** Which existing file leads (feature 042). Moved to the front on the server; answers the new order. */
  setMainMedia: (id: string, assetId: string) => put(`/merchant/offers/${id}/main-media`, { assetId }) as Promise<OfferMedia>,
  publish: (id: string) => post(`/merchant/offers/${id}/publish`) as Promise<MerchantOffer>,
  withdraw: (id: string) => post(`/merchant/offers/${id}/withdraw`) as Promise<MerchantOffer>,
  categories: () => get('/merchant/categories') as Promise<{ items: OfferCategory[] }>,

  /**
   * The organisation's standing per city (feature 050). An Owner gets every status; a Manager or Staff
   * account only the authorised cities assigned to them, which is also exactly what the offer editor may offer.
   */
  cities: () => get('/merchant/cities') as Promise<{ cities: OrganisationCity[] }>,
  /** Owner only. 201 for a first request, 200 when a declined one went back to pending; the body is the same. */
  requestCity: (cityId: string) => post('/merchant/cities', { cityId }) as Promise<OrganisationCity>,
  /**
   * Owner only: several cities in one action (the multi-select). 201 when anything was requested, 200 when every city
   * was already on its way; the body is the same either way. A city already pending or authorised is reported in
   * `skipped` and left alone, so it never fails the others.
   */
  requestCities: (cityIds: string[]) => post('/merchant/cities/requests', { cityIds }) as Promise<RequestCitiesResult>,
  /**
   * Owner only (US7): cancels a pending request, clears a declined one, or removes an authorised city.
   * 409 `city-has-active-offers` names the offers that still run there.
   */
  removeCity: (cityId: string) => del(`/merchant/cities/${cityId}`),
  /** Owner only: the organisation's accounts and the cities each holds (US6). */
  team: () => get('/merchant/team') as Promise<{ team: TeamMember[] }>,
  /** Owner only. The whole set, not a change: sending the same list again changes nothing. */
  assignCities: (userId: string, cityIds: string[]) => put(`/merchant/team/${userId}/cities`, { cityIds }) as Promise<TeamMember>,

  /**
   * Free a file nothing uses. Best effort and quiet: a file still in use is
   * refused (409), and that is the right answer, not something to show.
   */
  deleteFile: (assetId: string) => del(`/media/merchant/${assetId}`),
}
