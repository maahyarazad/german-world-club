import { forbidden } from '../../authz/require-permission.ts'

/**
 * A refusal that carries facts a client can act on without parsing `detail`
 * (RFC 9457 extension members, feature 050). The error handler copies only
 * `extensions`, and only keys that are not standard members, so nothing else on the
 * error can reach a response by accident. The values are the raiser's to vouch for:
 * ids, dates and the Member's own listings, never another person's data.
 */
export function cityProblem(
  problem: Parameters<typeof forbidden>[0],
  detail: string,
  extensions?: Record<string, unknown>,
) {
  const error = forbidden(problem, detail)
  if (extensions) Object.assign(error, { extensions })
  return error
}
