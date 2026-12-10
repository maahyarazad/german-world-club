import { useCallback, useEffect, useState } from 'react'
import type { City, CityCatalogue } from '@gwc/contracts/cities'

import { get, ApiError } from './api'

/**
 * The city catalogue, fetched once per page session (feature 050).
 *
 * It changes only by migration, is the same 250 rows for every caller, and is needed by
 * the first-choice screen, the swap dialog, the merchant request and the offer editor, so
 * one in-memory copy per path serves all of them. It is a promise in a map rather than a
 * value so two components asking at once share one request. A failure is dropped from the
 * map: caching a refusal would make "Try again" ask nothing.
 *
 * Never persisted: a copy in storage would outlive the migration that changes it, and the
 * contract says the catalogue is not shipped or kept past the session.
 */
export type CatalogueAudience = 'member' | 'merchant' | 'staff'

const PATHS: Record<CatalogueAudience, string> = {
  member: '/member/city-catalogue',
  merchant: '/merchant/city-catalogue',
  staff: '/admin/city-catalogue',
}

const loaded = new Map<string, Promise<readonly City[]>>()

export function loadCityCatalogue(audience: CatalogueAudience = 'member'): Promise<readonly City[]> {
  const path = PATHS[audience]
  const cached = loaded.get(path)
  if (cached) return cached
  const request = (get(path) as Promise<CityCatalogue>).then(
    (body) => body.cities,
    (error: unknown) => {
      loaded.delete(path)
      throw error
    },
  )
  loaded.set(path, request)
  return request
}

/** Forget the cached lists. Tests use it; the app never needs to (a reload does it). */
export function resetCityCatalogue(): void {
  loaded.clear()
}

export type CatalogueState = {
  cities: readonly City[]
  /** True until the first answer, success or failure: the screen shows the loader, never an empty list. */
  loading: boolean
  /** The load failed; the screen offers `reload`. The error itself goes to the console. */
  failed: boolean
  reload: () => void
}

export function useCityCatalogue(audience: CatalogueAudience = 'member'): CatalogueState {
  const [attempt, setAttempt] = useState(0)
  // The answer remembers which request it belongs to, so "loading" is derived (this request has
  // no answer yet) rather than set from inside the effect, and an answer to a request that was
  // since replaced by a retry can never be shown as the current one.
  const key = `${audience}:${attempt}`
  const [answer, setAnswer] = useState<{ key: string; cities: readonly City[]; failed: boolean } | null>(null)

  useEffect(() => {
    let current = true
    loadCityCatalogue(audience).then(
      (cities) => { if (current) setAnswer({ key, cities, failed: false }) },
      (error: unknown) => {
        console.error('useCityCatalogue.load', error instanceof ApiError ? error.problem : error)
        if (current) setAnswer({ key, cities: [], failed: true })
      },
    )
    return () => { current = false }
  }, [audience, key])

  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  const settled = answer !== null && answer.key === key
  return { cities: settled ? answer.cities : [], loading: !settled, failed: settled && answer.failed, reload }
}
