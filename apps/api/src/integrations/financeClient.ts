import { AppError } from '../db/pool';

export interface FinanceClient { call<T = any>(path: string, body: unknown, requestId?: string): Promise<T> }

/**
 * Client for the FastAPI finance-service. Every endpoint it exposes is a pure calculation or read-only query,
 * so retrying network errors and 5xx is safe. Non-idempotent business writes never go through this client.
 * Timeouts bound every attempt; failures surface as a safe 502/503 (no internal URLs or bodies leaked).
 */
export function createFinanceClient(opts: { baseUrl?: string; token?: string; timeoutMs?: number; retries?: number } = {}): FinanceClient {
  const baseUrl = opts.baseUrl ?? process.env.FINANCE_SERVICE_URL ?? 'http://127.0.0.1:8100';
  const token = opts.token ?? process.env.SERVICE_TOKEN ?? 'change-me-service-to-service-token';
  const timeoutMs = opts.timeoutMs ?? 5000; const retries = opts.retries ?? 2;
  return {
    async call(path, body, requestId) {
      let last: unknown;
      for (let attempt = 0; attempt <= retries; attempt++) {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
        try {
          const r = await fetch(baseUrl + path, { method: 'POST', signal: ctl.signal,
            headers: { 'content-type': 'application/json', 'x-service-token': token, ...(requestId ? { 'x-request-id': requestId } : {}) }, body: JSON.stringify(body) });
          if (r.status >= 500 && attempt < retries) { last = new Error(`status ${r.status}`); await new Promise((res) => setTimeout(res, 100 * 2 ** attempt)); continue; }
          const ct = r.headers.get('content-type') ?? '';
          const data = ct.includes('json') ? await r.json() : await r.text();
          if (r.status === 422) throw new AppError(422, 'VALIDATION', 'Finance service rejected the input', (data as any)?.error?.details);
          if (!r.ok) throw new AppError(502, 'UPSTREAM_ERROR', 'Finance service error');
          return data as any;
        } catch (e) {
          if (e instanceof AppError) throw e;
          last = e;
          if (attempt < retries) await new Promise((res) => setTimeout(res, 100 * 2 ** attempt));
        } finally { clearTimeout(t); }
      }
      throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Finance service is unavailable', { cause: (last as Error)?.name === 'AbortError' ? 'timeout' : 'unreachable' });
    },
  };
}
