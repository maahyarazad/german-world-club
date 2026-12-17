/**
 * The requests whose response headers are recorded from the Node server (`tools/record-golden-headers.ts`) and compared with
 * dotnet-server's (`tests/headers-golden.test.ts`). GET only and no credentials, so neither a recording nor a comparison changes anything
 * on a server and neither needs a session.
 *
 * What the header set depends on is the surface's POSTURE (indexed or not, public or gated) and the response's kind, not the route class
 * as such. So there is one probe per route class that has a route a stranger can reach, and for the classes that only answer a stranger
 * with a refusal the probe IS that refusal: a gated route's 401 carries exactly the headers its 200 does (`private, no-store`, noindex).
 * The classes with no probe are the ones with no GET at all (`otp-send`, `email-send`, `media-upload`, `rag`, `checkout`: POSTs, which a
 * recording must not send) and `admin-report`/`admin-write`, whose only routes answer an unauthenticated GET like `admin-read`'s.
 */

export type Probe = {
  /** The file name under `golden/headers/`, and what a failure names. */
  name: string
  /** The route class the route declares (`server/src/config/budgets.ts`), or `none` for an answer no route produced. */
  routeClass: string
  path: string
  /** Sent as the `Accept` header when set. */
  accept?: string
  /** Why this one is in the list. */
  why: string
}

export const PROBES: readonly Probe[] = [
  { name: 'public-page', routeClass: 'public-page', path: '/', why: 'an indexed landing page: the shell with nonces stamped on it' },
  { name: 'public-page-listing-counts', routeClass: 'public-page', path: '/marktplatz', why: 'a second public page, to show the set is the posture\'s and not the page\'s' },
  { name: 'public-text', routeClass: 'public-page', path: '/robots.txt', why: 'a public non-HTML answer' },
  { name: 'sitemap', routeClass: 'sitemap', path: '/sitemap.xml', why: 'XML, public, its own class' },
  { name: 'auth', routeClass: 'auth', path: '/auth/csrf', why: 'a public JSON route that sets a cookie' },
  { name: 'health', routeClass: 'health', path: '/health/live', why: 'the liveness probe: public JSON that is not indexed' },
  { name: 'member-read', routeClass: 'member-read', path: '/member/events', why: 'a member route, refused without a session' },
  { name: 'marketplace', routeClass: 'marketplace', path: '/marketplace/listings', why: 'the marketplace class, refused without a session' },
  { name: 'threads', routeClass: 'threads', path: '/threads/feed', why: 'the threads class, refused without a session' },
  { name: 'admin-read', routeClass: 'admin-read', path: '/admin/admins', why: 'a staff route, refused without a session' },
  { name: 'not-found-json', routeClass: 'none', path: '/no/such/path', why: 'the 404 problem a client sees' },
  { name: 'not-found-html', routeClass: 'none', path: '/no/such/path', accept: 'text/html', why: 'the 404 page a browser sees' },
] as const
