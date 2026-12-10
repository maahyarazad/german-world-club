import { useCallback, useEffect, useState } from 'react';

import type { MemberCity } from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { citiesApi } from '@/api/endpoints';

/**
 * The signed-in Member's own city and what they may do about it (feature 050): the facts
 * `GET /member/city` answers (`canChange`, `reason`, `nextWindowOn`, `openRecords`), carried
 * to a screen. It never works out whether a swap is allowed or when the next one opens; the
 * server decides both, and a client that could compute them would one day disagree.
 *
 * `loading` is true until the answer to the current read arrives, so a screen shows its
 * loader and never a "no city" state for a Member whose answer is on its way.
 */
export function useMemberCity() {
  const [read, setRead] = useState(0);
  // Each answer remembers the read it belongs to, so "loading" is derived rather than set from
  // inside the effect, and an answer to a read that a retry replaced is never shown as current.
  const [answer, setAnswer] = useState<{ read: number; memberCity: MemberCity | null; failed: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    citiesApi.mine().then(
      (memberCity) => { if (current) setAnswer({ read, memberCity, failed: false }); },
      (error: unknown) => {
        console.error('useMemberCity.refresh', error instanceof ApiError ? error.problem : error);
        if (current) setAnswer({ read, memberCity: null, failed: true });
      },
    );
    return () => { current = false; };
  }, [read]);

  const refresh = useCallback(() => setRead((n) => n + 1), []);
  const settled = answer !== null && answer.read === read;
  return {
    memberCity: settled ? answer.memberCity : null,
    loading: !settled,
    failed: settled && answer.failed,
    refresh,
  };
}
