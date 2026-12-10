import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type { Principal, SignInResponse } from '@gwc/contracts/auth';
import type { OnboardingStatus } from '@gwc/contracts/onboarding';
import type { ProfilingStatus } from '@gwc/contracts/profiling';

import { PROBLEMS } from '@gwc/contracts/errors';

import { ApiError, configureAuth } from '@/api/client';
import { authApi, citiesApi, onboardingApi, profilingApi, pushApi } from '@/api/endpoints';

import {
  clearPushDeviceId, clearPushToken, clearSession, deviceId, loadPushDeviceId, loadSession, saveSession, type StoredSession,
} from './storage';
import { deviceLabel } from './device-label';

/**
 * Who is using the app, and therefore which part of it they may see.
 *
 * The root layout turns `status` into protected route groups. This is a UX
 * decision and nothing more: the server re-checks every request, so a screen
 * shown by mistake would simply get a 403. What this *does* guarantee is that
 * an applicant is never shown a tab whose every request would be refused.
 */
export type SessionState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'applicant'; principal: Principal; onboarding: OnboardingStatus }
  /**
   * Onboarding Phase 2 (013): approved, but the mandatory profiling
   * questionnaire is not finished. Its own status, not folded into
   * `applicant` — the server's own gate uses a different escape hatch
   * (`profiling: true`, not `onboarding: true`) for exactly this reason.
   */
  | { status: 'profiling'; principal: Principal; profiling: ProfilingStatus }
  /**
   * Feature 050: approved and profiled, but the Member has no city yet. Its own status
   * for the same reason as `profiling`: the server's gate lets only the city routes
   * through (`city: true`), so the member area would be refused on every request.
   */
  | { status: 'city'; principal: Principal }
  | { status: 'member'; principal: Principal }
  | { status: 'organisation'; principal: Principal };

type TokenPair = { accessToken: string; refreshToken: string; principal: Principal };

/**
 * What the sign-in screen routes on: the server's outcome, plus one the app
 * adds itself. `staff_account` is not a server shape — the server signs staff
 * in happily; it is this app that has nowhere to put them.
 */
export type SignInResult = SignInResponse | { outcome: 'staff_account' };

type Ctx = {
  state: SessionState;
  deviceId: string | null;
  /** Returns the outcome so the sign-in screen can route OTP / pending cases. */
  signIn: (email: string, password: string) => Promise<SignInResult>;
  /** Store a freshly issued pair (after an OTP or mobile verification) and route. */
  adopt: (tokens: TokenPair) => Promise<void>;
  /** Re-read onboarding status from the server, e.g. after email verification. */
  refreshStatus: (known?: OnboardingStatus) => Promise<void>;
  /** Re-read profiling status, e.g. right after the questionnaire completes. */
  refreshProfiling: (known?: ProfilingStatus) => Promise<void>;
  /** Decide again whether the Member needs the city step, e.g. right after they chose one. */
  refreshCity: () => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [device, setDevice] = useState<string | null>(null);
  // Read synchronously by the API client on every request, so a ref rather
  // than state: a rotated token must be visible to the very next call.
  const stored = useRef<StoredSession | null>(null);

  const forget = useCallback(async () => {
    stored.current = null;
    await clearSession();
    // Whoever signs in next on this phone starts as a new phone: no stored
    // token and no known device id, so notifications are offered afresh. (A
    // phone with a device id but no token means "switched off" — see
    // notifications/registration.ts — so the id must go with the session, or a
    // lost session would read as the member having switched off.)
    await clearPushToken();
    await clearPushDeviceId();
    setState({ status: 'signedOut' });
  }, []);

  /** Decide where a stored session belongs. Members ask the server; nobody guesses. */
  const route = useCallback(async (
    session: StoredSession, knownOnboarding?: OnboardingStatus, knownProfiling?: ProfilingStatus,
  ) => {
    const { principal } = session;
    if (principal.kind === 'merchant' || principal.kind === 'partner') {
      setState({ status: 'organisation', principal });
      return;
    }
    if (principal.kind !== 'member') {
      // A staff credential has no place in the member app.
      await forget();
      return;
    }
    const onboarding = knownOnboarding ?? await onboardingApi.status();
    if (onboarding.step !== 'approved') {
      setState({ status: 'applicant', principal, onboarding });
      return;
    }
    // Onboarding Phase 2 (013): approval alone is not enough any more — the
    // server refuses every other member route until profiling is complete.
    const profiling = knownProfiling ?? await profilingApi.status();
    if (!profiling.completed) {
      setState({ status: 'profiling', principal, profiling });
      return;
    }
    // Feature 050: the third step. Asked of the server, never assumed from the token (the city
    // is not in it). Any failure other than an explicit "no city" lets the Member in: the
    // server's own gate answers `city-required` on the first member request if one is needed,
    // and the API client moves the session here then. That also keeps this build working
    // against a server that has no city step yet (the app ships first), where this read is a 404.
    let needsCity = false;
    try {
      needsCity = (await citiesApi.mine()).city === null;
    } catch (error) {
      console.error('SessionProvider.route', error instanceof ApiError ? error.problem : error);
      needsCity = error instanceof ApiError && error.type === PROBLEMS.CITY_REQUIRED.type;
    }
    setState(needsCity ? { status: 'city', principal } : { status: 'member', principal });
  }, [forget]);

  useEffect(() => {
    configureAuth({
      current: () => stored.current,
      rotated: async (tokens) => {
        if (!stored.current) return;
        stored.current = { ...stored.current, ...tokens };
        await saveSession(stored.current);
      },
      lost: forget,
      // Only a signed-in member can be sent to the city step by a refused request; any other
      // state (a request that was already in flight when the session ended) is left alone.
      cityRequired: () => setState((current) => (
        current.status === 'member' ? { status: 'city', principal: current.principal } : current
      )),
    });

    (async () => {
      setDevice(await deviceId());
      const session = await loadSession();
      if (!session) {
        setState({ status: 'signedOut' });
        return;
      }
      stored.current = session;
      try {
        await route(session);
      } catch (error) {
        console.error('SessionProvider.restore', error instanceof ApiError ? error.problem : error);
        // Offline at launch: keep the session and show the member area, which
        // will surface the network error itself. Only an answer from the
        // server that the session is over signs anybody out.
        if (error instanceof ApiError) await forget();
        else setState({ status: 'member', principal: session.principal });
      }
    })();
  }, [forget, route]);

  const adopt = useCallback(async (tokens: TokenPair) => {
    const session = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, principal: tokens.principal };
    stored.current = session;
    await saveSession(session);
    await route(session);
  }, [route]);

  const value = useMemo<Ctx>(() => ({
    state,
    deviceId: device,
    signIn: async (email, password) => {
      const outcome = await authApi.signIn({ email, password, deviceId: device ?? await deviceId(), deviceLabel: deviceLabel() });
      // A bearer client receives the pair in the body only on `authenticated`;
      // every other outcome is for the screen to route.
      if (outcome.outcome === 'authenticated' && outcome.accessToken && outcome.refreshToken && outcome.principal) {
        if (outcome.principal.kind === 'admin') {
          // A staff credential has no place in the member app. Adopting it
          // would only have `route()` drop it again in silence, leaving the
          // screen apparently stuck and the server session live on a phone.
          // Revoke it with its own token instead, then tell the screen why.
          stored.current = { accessToken: outcome.accessToken, refreshToken: outcome.refreshToken, principal: outcome.principal };
          try { await authApi.staffSignOut(); } catch (error) {
            console.error('SessionProvider.signIn', error instanceof ApiError ? error.problem : error);
          }
          stored.current = null;
          return { outcome: 'staff_account' };
        }
        await adopt({ accessToken: outcome.accessToken, refreshToken: outcome.refreshToken, principal: outcome.principal });
      }
      return outcome;
    },
    adopt,
    refreshStatus: async (known) => {
      if (stored.current) await route(stored.current, known);
    },
    refreshProfiling: async (known) => {
      if (stored.current) await route(stored.current, undefined, known);
    },
    refreshCity: async () => {
      if (stored.current) await route(stored.current);
    },
    signOut: async () => {
      // This phone stops receiving notifications first, while the session that
      // may delete its device still exists (feature 011, FR-005). Best effort:
      // offline, the server's sign-out deletes the device by session instead.
      const pushDevice = await loadPushDeviceId();
      if (pushDevice) {
        try { await pushApi.devices.remove(pushDevice); } catch { /* covered server-side */ }
        await clearPushDeviceId();
      }
      // Best effort: the server revokes the session; if it cannot be reached,
      // the tokens are still dropped here and the access token lapses on its own.
      try { await authApi.signOut(); } catch { /* signing out must always work */ }
      await forget();
    },
  }), [state, device, adopt, route, forget]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession() outside <SessionProvider>');
  return ctx;
}
