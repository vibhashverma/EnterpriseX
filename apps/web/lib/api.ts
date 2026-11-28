// Typed API client. The access token lives in memory only (never localStorage); the refresh token is an httpOnly cookie.
// Money and quantities are decimal STRINGS end to end: never parse them to JS numbers for arithmetic.

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown, public requestId?: string) { super(message); }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const hasAccessToken = () => accessToken !== null;

const BASE = '/api/v1';

async function parse(res: Response) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** Single-flight refresh: concurrent 401s share one refresh call (rotation would otherwise invalidate the cookie). */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
      if (!res.ok) { accessToken = null; return false; }
      accessToken = ((await res.json()) as { accessToken: string }).accessToken;
      return true;
    } catch { return false; } finally { refreshing = null; }   // shared only while in flight; never cache a settled result
  })();
  return refreshing;
}

export interface Opts { method?: string; body?: unknown; idempotencyKey?: string; raw?: boolean; headers?: Record<string, string> }

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const attempt = () => fetch(BASE + path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'), credentials: 'include',
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}), ...opts.headers },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const used = accessToken;
  let res = await attempt();
  // If another request already renewed the token while this one was in flight, just retry with it; otherwise refresh (single-flight).
  if (res.status === 401 && !path.startsWith('/auth/') && ((accessToken !== null && accessToken !== used) || (await refreshSession()))) res = await attempt();
  if (opts.raw && res.ok) return (await res.text()) as T;
  const data = await parse(res);
  if (!res.ok) {
    const e = (data as { error?: { code: string; message: string; details?: unknown; requestId?: string } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? 'ERROR', e?.message ?? `Request failed (${res.status})`, e?.details, e?.requestId);
  }
  return data as T;
}

export const newIdempotencyKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^\w-]/g, '');

/** Human-safe message for any thrown value (never shows stack traces or raw payloads). */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'VALIDATION' && Array.isArray(e.details)) return `Please fix: ${(e.details as { path?: string; message?: string; code?: string }[]).map((d) => d.message ?? d.code).filter(Boolean).slice(0, 3).join('; ')}`;
    if (e.code === 'JOURNAL_INVALID' && Array.isArray(e.details)) return `Journal invalid: ${(e.details as { message: string }[]).map((d) => d.message).join('; ')}`;
    return e.message;
  }
  return 'Something went wrong. Please try again.';
}

/** Authenticated binary download (the bearer token cannot be sent by a plain <a href>). */
export async function downloadFile(path: string, filename: string) {
  const res = await fetch(BASE + path, { credentials: 'include', headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {} });
  if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD_FAILED', 'Could not download the file');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
