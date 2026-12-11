import type { MeResponse, SignInRequest, SignInResponse, TokenPairResponse, ResendOtpResponse } from '@gwc/contracts/auth';
import type {
  PasswordResetCodeRequest, PasswordResetCodeAccepted, PasswordResetCodeConfirm,
} from '@gwc/contracts/password-reset';
import type {
  EmailCodeSent, OnboardingStatus, RegisterRequest, RegisterResponse, VerifyMobileResponse, ChangeContactRequest } from '@gwc/contracts/onboarding';
import type { ProfilingStatus, ProfilingPatchRequest, CitySlot, CitiesResponse } from '@gwc/contracts/profiling';
import type {
  MemberProfile, OrganisationProfile, OrganisationPublicProfile, ProfileLink, PublicMemberProfile,
  UpdateOrganisationProfileRequest, UpdateProfileRequest,
} from '@gwc/contracts/profile';
import type { MemberDevicesResponse } from '@gwc/contracts/devices';
import type { ChangeCityRequest, CityCatalogue, MemberCity, OrganisationCity, RequestCitiesResult, TeamMember } from '@gwc/contracts/cities';
import type {
  EventDetail, EventList, EventRegistration, RegisterForEventRequest,
} from '@gwc/contracts/events';
import type {
  ActivityPage, AuthorList, CreatePostRequest, Feed, FeedScope, FollowState, PostList, ProfileTab,
  ThreadPost, ThreadView,
} from '@gwc/contracts/threads';
import type { Device, DeviceList, DevicePatch, DeviceRegistration, Preferences } from '@gwc/contracts/push';
import type {
  BrowseCategory, CreateOfferRequest, MemberOffer, MerchantOffer, OfferCategory, OfferListItem, UpdateOfferRequest,
} from '@gwc/contracts/offers';
import type { CreateStoreRequest, Store, StoreProfile, UpdateStoreRequest } from '@gwc/contracts/stores';
import type { Redemption, RedemptionReport } from '@gwc/contracts/redemptions';
import type {
  CategoriesResponse, CreateListingRequest, Listing, ListingPage, ListingQuery, OwnListing, OwnListingSummary,
  TermsResponse, UpdateListingRequest,
} from '@gwc/contracts/marketplace';

import type { ReferralPage, ReferralSummary, XpEntryPage } from '@gwc/contracts/referrals';

import type { ConversationView, InboxPage, InquireResponse, Message } from '@gwc/contracts/messaging';

import { api } from './client';

/**
 * Every endpoint the app calls, typed from `@gwc/contracts`.
 *
 * No shape is declared here. A field the server renames is a type error in
 * this file and in every screen that reads it — which is the whole reason the
 * contracts package exists (CLAUDE.md).
 */

const q = (params: Record<string, string | undefined | null>) => {
  const entries = Object.entries(params).filter(([, v]) => v != null && v !== '') as [string, string][];
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
};

export const authApi = {
  signIn: (body: SignInRequest) => api<SignInResponse>('/auth/sign-in', { method: 'POST', body, anonymous: true }),
  verifyOtp: (body: { challengeId: string; code: string; deviceId: string; deviceLabel?: string }) =>
    api<TokenPairResponse>('/auth/verify-otp', { method: 'POST', body, anonymous: true }),
  resendOtp: (challengeId: string) =>
    api<ResendOtpResponse>('/auth/otp/resend', { method: 'POST', body: { challengeId }, anonymous: true }),
  /**
   * Forgot password (feature 043): ask for a code texted to the number on record.
   * The answer is the same for every identifier, including one that matches nobody,
   * so the app must treat it as "a code may be on its way" and never as "found".
   * `anonymous`: there is no session to attach, and there must not be one.
   */
  requestPasswordResetCode: (body: PasswordResetCodeRequest) =>
    api<PasswordResetCodeAccepted>('/auth/password-reset/code', { method: 'POST', body, anonymous: true }),
  /** The code and the new password in one request; success ends every session and signs nobody in. */
  confirmPasswordResetCode: (body: PasswordResetCodeConfirm) =>
    api<{ reset: true }>('/auth/password-reset/code/confirm', { method: 'POST', body, anonymous: true }),
  signOut: () => api<void>('/auth/sign-out', { method: 'POST' }),
  /** Only to revoke a staff session the app just refused; see session.tsx. */
  staffSignOut: () => api<void>('/auth/staff/sign-out', { method: 'POST' }),
  /**
   * Capabilities, computed by the server per request. Used to decide what to
   * *display* (the Marketplace "New listing" button) — never what is allowed:
   * the server re-checks every operation.
   */
  me: () => api<MeResponse>('/auth/me'),
};

/** The member's own signed-in devices (feature 026). */
export const devicesApi = {
  list: () => api<MemberDevicesResponse>('/member/devices'),
  end: (id: string) => api<void>(`/member/devices/${id}`, { method: 'DELETE' }),
};

/**
 * The Member's city (feature 050). The catalogue is the same 250 rows for everyone and
 * changes only by migration; `mine` carries the facts a screen renders (`canChange`,
 * `reason`, `nextWindowOn`, `openRecords`) and the app never works those out itself.
 */
export type CatalogueAudience = 'member' | 'merchant';
export const citiesApi = {
  /** The same 250 rows behind each audience's own mount: a merchant's token is refused on `/member`. */
  catalogue: (audience: CatalogueAudience = 'member') =>
    api<CityCatalogue>(audience === 'merchant' ? '/merchant/city-catalogue' : '/member/city-catalogue'),
  mine: () => api<MemberCity>('/member/city'),
  /** A first choice sends `confirm.fromCityId: null`; a swap sends the city it was shown. */
  change: (body: ChangeCityRequest) => api<MemberCity>('/member/city', { method: 'PUT', body }),
};

export const onboardingApi = {
  register: (body: RegisterRequest) =>
    api<RegisterResponse>('/onboarding/register', { method: 'POST', body, anonymous: true }),
  /** Step 3: correct the email or number; answers with a new challenge (server onboarding/application/contact.ts). */
  changeContact: (body: ChangeContactRequest) =>
    api<RegisterResponse>('/onboarding/contact', { method: 'POST', body, anonymous: true }),
  verifyMobile: (body: { challengeId: string; code: string; deviceId: string }) =>
    api<VerifyMobileResponse>('/onboarding/verify-mobile', { method: 'POST', body, anonymous: true }),
  status: () => api<OnboardingStatus>('/onboarding/status'),
  sendEmailCode: () => api<EmailCodeSent>('/onboarding/email/send', { method: 'POST' }),
  /** Step 4: correct the address while unconfirmed; answers with the new code's challenge. */
  changeEmail: (email: string) => api<EmailCodeSent>('/onboarding/email', { method: 'PUT', body: { email } }),
  verifyEmail: (body: { challengeId: string; code: string }) =>
    api<OnboardingStatus>('/onboarding/email/verify', { method: 'POST', body }),
};

export const profilingApi = {
  status: () => api<ProfilingStatus>('/profiling/status'),
  gwcCities: () => api<CitySlot[]>('/profiling/gwc-cities'),
  /** The InterNations list plus the club's designated cities; `listed: false` means type the city. */
  cities: (country: string) => api<CitiesResponse>(`/profiling/cities?country=${country}`),
  /** Saves answers; never completes profiling (research R10). */
  save: (body: ProfilingPatchRequest) => api<ProfilingStatus>('/profiling', { method: 'PATCH', body }),
  /** The only call that completes profiling. */
  complete: () => api<ProfilingStatus>('/profiling/submit', { method: 'POST' }),
};

export const profileApi = {
  me: () => api<MemberProfile>('/profile/me'),
  update: (body: UpdateProfileRequest) => api<MemberProfile>('/profile/me', { method: 'PATCH', body }),
  member: (id: string) => api<PublicMemberProfile>(`/profile/members/${id}`),
  byHandle: (handle: string) => api<PublicMemberProfile>(`/profile/handles/${encodeURIComponent(handle)}`),
  handleAvailable: (handle: string) =>
    api<{ available: boolean }>(`/profile/handles/${encodeURIComponent(handle)}/available`),
  setHandle: (handle: string) => api<MemberProfile>('/profile/me/handle', { method: 'PUT', body: { handle } }),
  setAvatar: (assetId: string | null) => api<MemberProfile>('/profile/me/avatar', { method: 'PUT', body: { assetId } }),
  setLinks: (links: ProfileLink[]) => api<MemberProfile>('/profile/me/links', { method: 'PUT', body: { links } }),
  organisation: (kind: 'merchant' | 'partner') => api<OrganisationProfile>(`/profile/${kind}`),
  updateOrganisation: (kind: 'merchant' | 'partner', body: UpdateOrganisationProfileRequest) =>
    api<OrganisationProfile>(`/profile/${kind}/public`, { method: 'PATCH', body }),
  organisationPublic: (slug: string) => api<OrganisationPublicProfile>(`/profile/organisations/${encodeURIComponent(slug)}`),
};

// Uploads are not here: every one goes through `useMediaUpload` (feature 037), which
// reports progress — a member at /media, a merchant or partner at /media/{kind}, the
// same pipeline and one route per audience. `alt` goes before the file there.

/**
 * A merchant's own store and offers (feature 035). "Mine" paths: the organisation
 * comes from the session on the server, so nothing here can name another's.
 */
export const merchantApi = {
  store: () => api<Store>('/merchant/store'),
  createStore: (body: CreateStoreRequest) => api<Store>('/merchant/store', { method: 'POST', body }),
  updateStore: (body: UpdateStoreRequest) => api<Store>('/merchant/store', { method: 'PATCH', body }),
  setCover: (assetId: string | null) => api<Store>('/merchant/store/cover', { method: 'PUT', body: { assetId } }),
  setStoreMedia: (assetIds: string[]) => api<Store>('/merchant/store/media', { method: 'PUT', body: { assetIds } }),
  offers: () => api<{ items: MerchantOffer[] }>('/merchant/offers'),
  createOffer: (body: CreateOfferRequest) => api<MerchantOffer>('/merchant/offers', { method: 'POST', body }),
  updateOffer: (id: string, body: UpdateOfferRequest) => api<MerchantOffer>(`/merchant/offers/${id}`, { method: 'PATCH', body }),
  setOfferMedia: (id: string, assetIds: string[]) => api<MerchantOffer>(`/merchant/offers/${id}/media`, { method: 'PUT', body: { assetIds } }),
  publish: (id: string) => api<MerchantOffer>(`/merchant/offers/${id}/publish`, { method: 'POST' }),
  withdraw: (id: string) => api<MerchantOffer>(`/merchant/offers/${id}/withdraw`, { method: 'POST' }),
  categories: () => api<{ items: OfferCategory[] }>('/merchant/categories'),
  /** The organisation's standing per city (feature 050): an Owner sees every status, anyone else only their assigned, authorised cities. */
  cities: () => api<{ cities: OrganisationCity[] }>('/merchant/cities'),
  /** Owner only. A first request answers 201, a declined one asked again 200; the body is the same. */
  requestCity: (cityId: string) => api<OrganisationCity>('/merchant/cities', { method: 'POST', body: { cityId } }),
  /**
   * Owner only: several cities in one action. 201 when anything was requested, 200 when every city was already on its
   * way. A city already pending or authorised is reported in `skipped` and left alone, so it never fails the others.
   */
  requestCities: (cityIds: string[]) =>
    api<RequestCitiesResult>('/merchant/cities/requests', { method: 'POST', body: { cityIds } }),
  /**
   * Owner only: cancels a pending request, clears a declined one, or removes an authorised city. 409
   * `city-has-active-offers` names the offers that still run there.
   */
  removeCity: (cityId: string) => api<void>(`/merchant/cities/${cityId}`, { method: 'DELETE' }),
  /** Owner only: the organisation's accounts and the cities each holds. */
  team: () => api<{ team: TeamMember[] }>('/merchant/team'),
  /** Owner only. The whole set, not a change: the same list again changes nothing. */
  assignCities: (userId: string, cityIds: string[]) =>
    api<TeamMember>(`/merchant/team/${userId}/cities`, { method: 'PUT', body: { cityIds } }),
  report: (query = '') => api<RedemptionReport>(`/merchant/reports/redemptions${query}`),
  /** Free a file nothing uses. Best effort: a file still in use is refused (409), which is the right answer. */
  deleteFile: (assetId: string) => api<void>(`/media/merchant/${assetId}`, { method: 'DELETE' }),
};

/**
 * Browsing and redeeming merchant offers (feature 035): the same calls for every
 * kind of account, behind the mount that account's audience can reach. The app
 * is used by members and by merchant and partner users; staff have no app.
 */
export type ClubOffersKind = 'member' | 'merchant' | 'partner';
const CLUB_PREFIX: Record<ClubOffersKind, string> = {
  member: '/member/offers', merchant: '/merchant/club-offers', partner: '/partner/club-offers',
};
export const clubOffersApi = (kind: ClubOffersKind) => {
  const prefix = CLUB_PREFIX[kind];
  const q = (params: Record<string, string | null | undefined>) => {
    const entries = Object.entries(params).filter(([, v]) => v) as [string, string][];
    return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
  };
  return {
    /** `search` is a text search in titles and descriptions (feature 042), sent only when it has something in it. */
    list: (categoryId?: string | null, cursor?: string | null, search?: string | null) =>
      api<{ items: OfferListItem[]; nextCursor: string | null }>(`${prefix}${q({ categoryId, cursor, q: search })}`),
    categories: () => api<{ items: BrowseCategory[] }>(`${prefix}/categories`),
    detail: (id: string) => api<MemberOffer>(`${prefix}/${id}`),
    /** The store behind an offer, by the slug on the offer's merchant block. */
    store: (slug: string) => api<StoreProfile>(`${prefix}/stores/${encodeURIComponent(slug)}`),
    /** `requestId` is made once per tap and reused on a retry: the server answers a repeat with the original. */
    redeem: (id: string, requestId: string) =>
      api<Redemption>(`${prefix}/${id}/redemptions`, { method: 'POST', body: { requestId } }),
    mine: (cursor?: string | null) =>
      api<{ items: Redemption[]; nextCursor: string | null }>(`${prefix}/redemptions${q({ cursor })}`),
  };
};

export const eventsApi = {
  list: (when: 'upcoming' | 'past', cursor?: string | null) =>
    api<EventList>(`/member/events${q({ when, cursor })}`),
  detail: (id: string) => api<EventDetail>(`/member/events/${id}`),
  register: (id: string, body: RegisterForEventRequest) =>
    api<EventRegistration>(`/member/events/${id}/registration`, { method: 'POST', body }),
  cancel: (id: string) => api<void>(`/member/events/${id}/registration`, { method: 'DELETE' }),
};

export const threadsApi = {
  feed: (scope: FeedScope, cursor?: string | null) => api<Feed>(`/threads/feed${q({ scope, cursor })}`),
  thread: (id: string, cursor?: string | null) => api<ThreadView>(`/threads/posts/${id}${q({ cursor })}`),
  memberPosts: (memberId: string, cursor?: string | null, tab: ProfileTab = 'threads') =>
    api<PostList>(`/threads/members/${memberId}/posts${q({ tab, cursor })}`),
  create: (body: CreatePostRequest) => api<ThreadPost>('/threads/posts', { method: 'POST', body }),
  quotes: (id: string, cursor?: string | null) => api<PostList>(`/threads/posts/${id}/quotes${q({ cursor })}`),
  likes: (id: string, cursor?: string | null) => api<AuthorList>(`/threads/posts/${id}/likes${q({ cursor })}`),
  followers: (memberId: string, cursor?: string | null) =>
    api<AuthorList>(`/threads/members/${memberId}/followers${q({ cursor })}`),
  following: (memberId: string, cursor?: string | null) =>
    api<AuthorList>(`/threads/members/${memberId}/following${q({ cursor })}`),
  activity: (cursor?: string | null) => api<ActivityPage>(`/threads/activity${q({ cursor })}`),
  unread: () => api<{ unread: number }>('/threads/activity/unread'),
  markSeen: (upTo: string) => api<void>('/threads/activity/seen', { method: 'POST', body: { upTo } }),
  setBlock: (memberId: string, on: boolean) =>
    api<{ blocked: boolean }>(`/threads/blocks/${memberId}`, { method: on ? 'PUT' : 'DELETE' }),
  setMute: (memberId: string, on: boolean) =>
    api<{ muted: boolean }>(`/threads/mutes/${memberId}`, { method: on ? 'PUT' : 'DELETE' }),
  blocks: () => api<AuthorList>('/threads/blocks'),
  mutes: () => api<AuthorList>('/threads/mutes'),
  remove: (id: string) => api<void>(`/threads/posts/${id}`, { method: 'DELETE' }),
  setLike: (id: string, on: boolean) => api<ThreadPost>(`/threads/posts/${id}/like`, { method: on ? 'PUT' : 'DELETE' }),
  setRepost: (id: string, on: boolean) => api<ThreadPost>(`/threads/posts/${id}/repost`, { method: on ? 'PUT' : 'DELETE' }),
  report: (id: string, reason: string) =>
    api<{ reported: true }>(`/threads/posts/${id}/report`, { method: 'POST', body: { reason } }),
  setFollow: (memberId: string, on: boolean) =>
    api<FollowState>(`/threads/follows/${memberId}`, { method: on ? 'PUT' : 'DELETE' }),
};

/**
 * Push (feature 011). The app registers Expo tokens only; which member, which
 * language and whether they are eligible at all is the server's decision.
 */
export const pushApi = {
  devices: {
    register: (body: DeviceRegistration) => api<Device>('/push/devices', { method: 'POST', body }),
    list: () => api<DeviceList>('/push/devices'),
    patch: (id: string, body: DevicePatch) => api<Device>(`/push/devices/${id}`, { method: 'PATCH', body }),
    remove: (id: string) => api<{ id: string; deleted: true }>(`/push/devices/${id}`, { method: 'DELETE' }),
  },
  preferences: {
    get: () => api<Preferences>('/push/preferences'),
    put: (body: Preferences) => api<Preferences>('/push/preferences', { method: 'PUT', body }),
  },
};

/** The targets a notification can open (feature 011, contracts/push-payload.md). */
export const offersApi = {
  detail: (id: string) => api<MemberOffer>(`/member/offers/${id}`),
};

export const marketplaceApi = {
  listing: (id: string) => api<Listing>(`/marketplace/listings/${id}`),
  /** The compose form's fields come from here, never from a list in the app (008, Principle I). */
  categories: () => api<CategoriesResponse>('/marketplace/categories'),
  /** `q` is a text search in titles and descriptions (feature 042); it is `search` here only because `q` is the query-string helper. */
  list: ({ category, mode, cursor, q: search }: Pick<ListingQuery, 'category' | 'mode' | 'q'> & { cursor?: string | null }) =>
    api<ListingPage>(`/marketplace/listings${q({ category, mode, cursor, q: search })}`),
  terms: () => api<TermsResponse>('/marketplace/terms'),
  acceptTerms: () => api<TermsResponse>('/marketplace/terms/accept', { method: 'POST' }),
  /** Any member may post (feature 021); a job offer is refused 422 `marketplace/mode-not-allowed`. */
  create: (body: CreateListingRequest) => api<{ id: string }>('/marketplace/listings', { method: 'POST', body }),
  /** After the listing exists: marketplace media attach to a listing, unlike a thread post's (feature 010). */
  attachMedia: (listingId: string, assetId: string) =>
    api<unknown>(`/marketplace/listings/${listingId}/media`, { method: 'POST', body: { assetId } }),
  /** Your own listings in every state, each with the flags that say what to offer (feature 037). */
  mine: () => api<{ items: OwnListingSummary[] }>('/marketplace/mine'),
  /** One of your own listings in any state, in full: what the edit screen prefills from. */
  mineOne: (id: string) => api<OwnListing>(`/marketplace/mine/${id}`),
  /** Save an edit and the Publish choice in one request. `version` is the one last read; stale is 409 `conflict`. */
  update: (id: string, body: UpdateListingRequest) =>
    api<OwnListingSummary>(`/marketplace/listings/${id}`, { method: 'PATCH', body }),
  /** Remove a photo already on the listing. Does not move its version. */
  detachMedia: (listingId: string, assetId: string) =>
    api<unknown>(`/marketplace/listings/${listingId}/media/${assetId}`, { method: 'DELETE' }),
};

/**
 * Refer & earn (feature 018). `prefix` is the mount the server serves THIS
 * principal's own referrals at — `/referrals` for a member,
 * `/referrals/merchant` or `/referrals/partner` for an organisation user. There
 * is no id: whose referrals they are comes from the session, server-side.
 */
export const referralsApi = {
  summary: (prefix: string) => api<ReferralSummary>(prefix),
  replace: (prefix: string) => api<ReferralSummary>(`${prefix}/link/replace`, { method: 'POST' }),
  referrals: (prefix: string, cursor: string | null) => api<ReferralPage>(`${prefix}/referrals${q({ cursor })}`),
  xp: (prefix: string, cursor: string | null) => api<XpEntryPage>(`${prefix}/xp${q({ cursor })}`),
};

/**
 * Requests about listings and the conversations they start (feature 020). The
 * server decides who may send what; the app only avoids offering a request on
 * the member's own listing.
 */
export const messagingApi = {
  inquire: (listingId: string, body: string) =>
    api<InquireResponse>(`/marketplace/listings/${listingId}/inquire`, { method: 'POST', body: { body } }),
  inbox: (cursor: string | null) => api<InboxPage>(`/messages/conversations${q({ cursor })}`),
  /** Opening a conversation marks it read. */
  read: (id: string, cursor: string | null) => api<ConversationView>(`/messages/conversations/${id}${q({ cursor })}`),
  reply: (id: string, body: string) =>
    api<Message>(`/messages/conversations/${id}/messages`, { method: 'POST', body: { body } }),
};
