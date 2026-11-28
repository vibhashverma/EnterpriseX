import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, refreshSession, setAccessToken } from '@/lib/api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let calls: { url: string; auth: string | null; method: string }[];
function mockFetch(handler: (url: string, n: number) => Response) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const h = new Headers(init?.headers); calls.push({ url, auth: h.get('authorization'), method: init?.method ?? 'GET' });
    return handler(url, calls.length);
  }));
}
beforeEach(() => setAccessToken(null));
afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('sends the in-memory bearer token and parses JSON', async () => {
    setAccessToken('tok-1'); mockFetch(() => json(200, { ok: true }));
    expect(await api('/x')).toEqual({ ok: true }); expect(calls[0]).toMatchObject({ url: '/api/v1/x', auth: 'Bearer tok-1' });
  });
  it('on 401 refreshes once and retries with the new token', async () => {
    setAccessToken('expired');
    mockFetch((url) => url.endsWith('/auth/refresh') ? json(200, { accessToken: 'fresh' }) : calls.filter((c) => c.url.endsWith('/data')).length === 1 ? json(401, { error: { code: 'TOKEN_EXPIRED', message: 'Token expired' } }) : json(200, { v: 1 }));
    expect(await api('/data')).toEqual({ v: 1 });
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/data', '/api/v1/auth/refresh', '/api/v1/data']); expect(calls[2].auth).toBe('Bearer fresh');
  });
  it('concurrent 401s share ONE refresh call (rotation would otherwise log the user out)', async () => {
    setAccessToken('expired');
    mockFetch((url) => url.endsWith('/auth/refresh') ? json(200, { accessToken: 'fresh' }) : (calls.find((c) => c.url === url && c.auth === 'Bearer fresh') ? json(200, {}) : calls.filter((c) => c.url === url).length <= 1 ? json(401, { error: { code: 'X', message: 'no' } }) : json(200, {})));
    await Promise.all([api('/a'), api('/b'), api('/c')]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });
  it('maps error envelopes to ApiError with code, details and request id', async () => {
    mockFetch(() => json(409, { error: { code: 'DUPLICATE_INVOICE', message: 'dup', requestId: 'req-1' } }));
    await expect(api('/x', { body: {} })).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_INVOICE', requestId: 'req-1' });
    mockFetch(() => new Response('<html>proxy error</html>', { status: 502 }));
    const e = await api('/x').catch((x) => x); expect(e).toBeInstanceOf(ApiError); expect(e.message).toBe('Request failed (502)');   // no HTML leaked as a message
  });
  it('does not loop when refresh itself fails', async () => {
    mockFetch(() => json(401, { error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } }));
    await expect(api('/data')).rejects.toMatchObject({ status: 401 }); expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });
  it('sends Idempotency-Key and JSON bodies only when provided', async () => {
    mockFetch(() => json(201, { id: 1 })); await api('/pay', { body: { a: 1 }, idempotencyKey: 'key-123456' });
    const init = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit; const h = new Headers(init.headers);
    expect(h.get('idempotency-key')).toBe('key-123456'); expect(h.get('content-type')).toBe('application/json'); expect(init.method).toBe('POST');
  });
  it('refreshSession returns false when the cookie is gone', async () => { mockFetch(() => json(401, {})); expect(await refreshSession()).toBe(false); });
});
