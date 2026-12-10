import { useCallback, useEffect, useState } from 'react'
import type { MemberCity } from '@gwc/contracts/cities'

import { get, ApiError } from '../lib/api'

/**
 * The signed-in Member's own city, and what they may do about it (feature 050).
 *
 * `GET /member/city` answers the facts — `canChange`, `reason`, `nextWindowOn`,
 * `openRecords` — and this hook only carries them to a screen. It never works out whether a
 * swap is allowed or when the next one opens: the server is the one place that rule lives,
 * and a client that could compute it would one day disagree (Constitution I).
 *
 * `loading` is true until the answer to the current read arrives, so a screen shows its
 * loader and never a "no city" state for a Member whose answer is simply on its way.
 */
export type MemberCityState = {
  memberCity: MemberCity | null
  loading: boolean
  /** The read failed; the error went to the console. */
  failed: boolean
  /** Reads the facts again, e.g. after a swap or a refusal that says they changed. */
  refresh: () => void
}

export function useMemberCity(): MemberCityState {
  const [read, setRead] = useState(0)
  // Each answer carries the read it answers; see useCityCatalogue for why "loading" is derived.
  const [answer, setAnswer] = useState<{ read: number; memberCity: MemberCity | null; failed: boolean } | null>(null)

  useEffect(() => {
    let current = true
    ;(get('/member/city') as Promise<MemberCity>).then(
      (memberCity) => { if (current) setAnswer({ read, memberCity, failed: false }) },
      (error: unknown) => {
        console.error('useMemberCity.refresh', error instanceof ApiError ? error.problem : error)
        if (current) setAnswer({ read, memberCity: null, failed: true })
      },
    )
    return () => { current = false }
  }, [read])

  const refresh = useCallback(() => setRead((n) => n + 1), [])
  const settled = answer !== null && answer.read === read
  return {
    memberCity: settled ? answer.memberCity : null,
    loading: !settled,
    failed: settled && answer.failed,
    refresh,
  }
}
