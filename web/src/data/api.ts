const BUILT_IN = (import.meta.env.VITE_API_URL ?? 'http://localhost:8787').replace(/\/+$/, '');

/**
 * The platform API this build was made for: VITE_API_URL at build time (default http://localhost:8787, the API or its
 * Docker container on this machine). Sign-in, signup and every request that carries the session token go here and
 * only here, whatever the page's URL says.
 */
export const AUTH_API_URL: string = BUILT_IN;

/**
 * Where public tree reads go (`/api/u/<username>/...`, `/api/users/<username>`): the built-in API, or another backend
 * picked with `?api=<url>` (remembered in this browser; `?api=` empty forgets it). It never receives the session
 * token or the sign-in flow.
 */
function pickReadApiUrl(): string {
  try {
    const q = new URLSearchParams(window.location.search).get('api');
    if (q === '') localStorage.removeItem('hatchery.api');
    else if (q && /^https?:\/\/[^\s]+$/.test(q)) localStorage.setItem('hatchery.api', q.replace(/\/+$/, ''));
    return localStorage.getItem('hatchery.api') ?? BUILT_IN;
  } catch {
    return BUILT_IN; // storage blocked: use the built-in address
  }
}
/** Public reads only (see pickReadApiUrl). */
export const API_URL: string = pickReadApiUrl();

/**
 * Headers for a public read: the session token goes along only when reads go to the built-in API (so the owner of a
 * private tree still sees it), never to a `?api=` override.
 */
export function readHeaders(token?: string | null): Record<string, string> {
  return token && API_URL === AUTH_API_URL ? { authorization: `Bearer ${token}` } : {};
}

/** An answer from the API that was not 2xx, with the server's `{ error }` text when it sent one. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * JSON request to the built-in platform API (AUTH_API_URL, never the `?api=` override): sign-in, signup, `/api/me`
 * and the signup progress. Throws ApiError on a non-2xx answer, TypeError when the API is unreachable.
 */
export async function api<T>(path: string, init: { method?: string; token?: string | null; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const r = await fetch(`${AUTH_API_URL}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(init.timeoutMs ?? 20000),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new ApiError(r.status, typeof j.error === 'string' && j.error ? j.error : `the API answered ${r.status}`);
  return j;
}

/** Human text for anything `api()` threw. */
export function apiErrorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'the Hatchery API took too long to answer';
  return 'the Hatchery API is not reachable';
}
