/**
 * Where the platform API lives: VITE_API_URL at build time (default http://localhost:8787, the API or its Docker
 * container on this machine). A hosted copy of the site can be pointed at another backend with `?api=<url>`, which
 * is remembered in this browser; `?api=` (empty) forgets it.
 */
function pickApiUrl(): string {
  const fallback = import.meta.env.VITE_API_URL ?? 'http://localhost:8787';
  try {
    const q = new URLSearchParams(window.location.search).get('api');
    if (q === '') localStorage.removeItem('hatchery.api');
    else if (q && /^https?:\/\/[^\s]+$/.test(q)) localStorage.setItem('hatchery.api', q.replace(/\/+$/, ''));
    return localStorage.getItem('hatchery.api') ?? fallback;
  } catch {
    return fallback; // storage blocked: use the built-in address
  }
}
export const API_URL: string = pickApiUrl();

/** An answer from the API that was not 2xx, with the server's `{ error }` text when it sent one. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** JSON request to the platform API. Throws ApiError on a non-2xx answer, TypeError when the API is unreachable. */
export async function api<T>(path: string, init: { method?: string; token?: string | null; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  const r = await fetch(`${API_URL}${path}`, {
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
