import { useCallback, useEffect, useState } from 'react';

import type { City } from '@gwc/contracts/cities';

import { ApiError } from '@/api/client';
import { citiesApi } from '@/api/endpoints';
import type { CatalogueAudience } from '@/api/endpoints';

/**
 * The 250 cities, fetched once per app run (feature 050). The same rows for every Member, changed
 * only by migration, and wanted by the first-choice screen and the swap flow, so one in-memory
 * promise serves both. A failure is dropped so "Try again" actually asks. Never persisted: a stored
 * copy would outlive the migration that changes it, and the catalogue is not bundled with the app.
 */
const loaded: Partial<Record<CatalogueAudience, Promise<readonly City[]>>> = {};

function load(audience: CatalogueAudience): Promise<readonly City[]> {
  loaded[audience] ??= citiesApi.catalogue(audience).then(
    (body) => body.cities,
    (error: unknown) => {
      delete loaded[audience];
      throw error;
    },
  );
  return loaded[audience]!;
}

/** A Member reads it from `/member`, a merchant from `/merchant`: the rows are identical, the mounts are not. */
export function useCityCatalogue(audience: CatalogueAudience = 'member') {
  const [attempt, setAttempt] = useState(0);
  // The answer names its attempt, so "loading" is derived and a stale answer is never current.
  const [answer, setAnswer] = useState<{ attempt: number; cities: readonly City[]; failed: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    load(audience).then(
      (cities) => { if (current) setAnswer({ attempt, cities, failed: false }); },
      (error: unknown) => {
        console.error('useCityCatalogue.load', error instanceof ApiError ? error.problem : error);
        if (current) setAnswer({ attempt, cities: [], failed: true });
      },
    );
    return () => { current = false; };
  }, [attempt, audience]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const settled = answer !== null && answer.attempt === attempt;
  return {
    cities: settled ? answer.cities : [],
    loading: !settled,
    failed: settled && answer.failed,
    reload,
  };
}
