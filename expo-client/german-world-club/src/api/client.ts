import { PROBLEMS } from '@gwc/contracts/errors';
import type { ProblemResponse } from '@gwc/contracts/errors';

import { API_URL } from '@/config';

/**
 * The one HTTP client. Every screen goes through `api()`; none calls `fetch`.
 *
 * It does four things and nothing else: attach the bearer token, rotate it
 * once when the server says it has expired, turn every non-2xx answer into
 * an `ApiError` carrying the RFC 9457 problem, and `console.log` each
 * request's method, path, status, timing and the server's request id. Headers
 * and bodies are never logged: they carry the tokens. A failure is logged with
 * `console.error` by the screen that catches it, under its own name. Screens branch on
 * `error.problem.type`, never on `detail` — the same rule the console follows,
 * and the reason the server never localises its errors.
 */

/**
 * The request path with the typed text of a search hidden, for the console log (feature 042).
 *
 * Release builds log too, and a search can be a name, an email address or a phone number, so the
 * value of `q` is masked wherever a path is printed. Every other parameter is kept. Exact name
 * only (`q`, not `query` or `qq`). The same rule as the server's request log.
 */
export function redactQuery(path: string): string {
  const at = path.indexOf('?');
  if (at < 0) return path;
  return `${path.slice(0, at)}?${path.slice(at + 1).replace(/(^|&)q=[^&]*/g, '$1q=[redacted]')}`;
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: ProblemResponse | null;

  constructor(status: number, problem: ProblemResponse | null) {
    super(problem?.detail ?? problem?.title ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.problem = problem;
  }

  get type() {
    return this.problem?.type ?? null;
  }
}

type Tokens = { accessToken: string; refreshToken: string };

/**
 * The session module owns the tokens; this module only borrows them. Wired
 * once at startup through `configureAuth`, so the client never imports the
 * session (which imports the client) and there is one owner of the truth.
 */
let auth: {
  current: () => Tokens | null;
  rotated: (tokens: Tokens) => Promise<void>;
  lost: () => Promise<void>;
  /**
   * Any request answered `city-required` (feature 050): the Member has no city, whatever the
   * session believed. The session moves to its `city` state and the root layout swaps the
   * member area for the city step. Optional so a test or an older wiring need not supply it.
   */
  cityRequired?: () => void;
} | null = null;

export function configureAuth(hooks: NonNullable<typeof auth>) {
  auth = hooks;
}

/**
 * One refresh at a time. Refresh tokens are single-use and a replay revokes
 * the whole session (server/src/modules/auth/sessions.ts), so two screens
 * refreshing in parallel would sign the member out. Everybody waits on the
 * same attempt instead.
 */
let refreshing: Promise<boolean> | null = null;

async function refresh(): Promise<boolean> {
  const tokens = auth?.current();
  if (!tokens) return false;
  refreshing ??= (async () => {
    const started = Date.now();
    try {
      const response = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
      // Status and id only: the body carries the rotated tokens.
      console.log('api POST /auth/refresh', response.status, `${Date.now() - started}ms`, response.headers.get('x-request-id'));
      if (!response.ok) {
        await auth?.lost();
        return false;
      }
      const body = await response.json();
      await auth?.rotated({ accessToken: body.accessToken, refreshToken: body.refreshToken });
      return true;
    } catch (err) {
      // A network failure is not a revoked session: keep the tokens and let
      // the caller's request fail as a network error.
      console.error('api.refresh', err);
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Public endpoints (register, verify-mobile, sign-in) send no bearer. */
  anonymous?: boolean;
};

export async function api<T>(path: string, { method = 'GET', body, anonymous = false }: Options = {}): Promise<T> {
  // FormData goes as-is (feature 010's media uploads): fetch writes the
  // multipart content-type itself, boundary included, and a hand-set one
  // would lack it.
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const send = () => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined && !multipart) headers['content-type'] = 'application/json';
    const tokens = anonymous ? null : auth?.current();
    if (tokens) headers.authorization = `Bearer ${tokens.accessToken}`;
    console.log(`API_URL: ${API_URL}`);
    console.log(`path: ${redactQuery(path)}`);
    return fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : multipart ? (body as FormData) : JSON.stringify(body),
    });
  };

  const started = Date.now();
  // A fetch that throws never reached the server: there is no status or
  // request id to log here, and the caller's catch logs the error itself.
  let response = await send();

  // 401 means the credential itself — expired or revoked. 403 is the server
  // saying no to a valid one (pending approval, locked…), which a refresh
  // cannot change, so it is never retried.
  if (response.status === 401 && !anonymous && auth?.current()) {
    if (await refresh()) response = await send();
  }

  // One line per request; the id is the key the console's Fehlerprotokoll
  // looks a 500 up by. Never headers or bodies.
  console.log(`api ${method} ${redactQuery(path)}`, response.status, `${Date.now() - started}ms`, response.headers.get('x-request-id'));
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const parsed = text ? safeJson(text) : null;
  if (!response.ok) {
    const problem = (parsed as ProblemResponse | null) ?? null;
    // Reported before the caller's own catch runs, so the screen that made the request is
    // already being replaced by the city step when it logs its failure.
    if (response.status === PROBLEMS.CITY_REQUIRED.status && problem?.type === PROBLEMS.CITY_REQUIRED.type) {
      auth?.cityRequired?.();
    }
    throw new ApiError(response.status, problem);
  }
  return parsed as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Where an upload has got to (feature 035, research R10).
 *
 * `uploading` is the share of the body the server has received, or null when the
 * size is not computable; `processing` follows once the whole body has gone and
 * lasts until the server answers. The same two phases the web console shows.
 */
export type UploadProgress =
  | { phase: 'uploading'; fraction: number | null }
  | { phase: 'processing' };

/**
 * A multipart POST that reports its progress.
 *
 * On `XMLHttpRequest` because React Native's `fetch` reports no upload progress,
 * and the alternative — a native file-upload module — would need a new EAS build
 * for something the JavaScript runtime already has. Everything else is `api()`'s
 * rules: the bearer, one refresh and one retry on 401, refusals as `ApiError`,
 * and one log line per request with the method, path, status, timing and the
 * server's request id — never headers or bodies, which carry tokens.
 */
export async function uploadWithProgress<T>(
  path: string,
  form: FormData,
  { onProgress, signal }: { onProgress?: (progress: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<T> {
  const send = () =>
    new Promise<{ status: number; text: string; requestId: string | null }>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('aborted'));
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_URL}${path}`);
      xhr.setRequestHeader('accept', 'application/json');
      const tokens = auth?.current();
      if (tokens) xhr.setRequestHeader('authorization', `Bearer ${tokens.accessToken}`);
      // No content-type of our own: the runtime writes the multipart header, boundary included.
      xhr.upload.onprogress = (event) => {
        onProgress?.({ phase: 'uploading', fraction: event.lengthComputable && event.total > 0 ? event.loaded / event.total : null });
      };
      xhr.upload.onload = () => onProgress?.({ phase: 'processing' });
      const onAbort = () => xhr.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => signal?.removeEventListener('abort', onAbort);
      xhr.onload = () => {
        done();
        resolve({ status: xhr.status, text: xhr.responseText, requestId: xhr.getResponseHeader('x-request-id') });
      };
      xhr.onerror = () => { done(); reject(new Error('Network request failed')); };
      xhr.onabort = () => { done(); reject(new Error('aborted')); };
      xhr.send(form);
    });

  const started = Date.now();
  let response = await send();
  if (response.status === 401 && auth?.current()) {
    if (await refresh()) response = await send();
  }
  console.log(`api POST ${redactQuery(path)}`, response.status, `${Date.now() - started}ms`, response.requestId);
  const parsed = response.text ? safeJson(response.text) : null;
  if (response.status < 200 || response.status >= 300) {
    throw new ApiError(response.status, (parsed as ProblemResponse | null) ?? null);
  }
  return parsed as T;
}
