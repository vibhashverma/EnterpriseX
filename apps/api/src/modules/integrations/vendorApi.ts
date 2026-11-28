import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../db/pool';

/** Vendor API adapter. The only implementation shipped is a MOCK: it never calls a real supplier. */
export interface VendorApi {
  readonly mocked: boolean;
  catalog(vendorCode: string): Promise<{ sku: string; price: string; leadDays: number }[]>;
  sendPurchaseOrder(idempotencyKey: string, po: { number: string; lines: { sku: string; qty: string; unitPrice: string }[] }): Promise<{ vendorRef: string }>;
}

export function createMockVendorApi(opts: { failTimes?: number; latencyMs?: number } = {}): VendorApi & { calls: string[] } {
  let failures = opts.failTimes ?? 0; const seen = new Map<string, { vendorRef: string }>(); const calls: string[] = [];
  return {
    mocked: true, calls,
    async catalog() { return [{ sku: 'WID-001', price: '10.2000', leadDays: 3 }, { sku: 'GAD-001', price: '24.5000', leadDays: 5 }]; },
    async sendPurchaseOrder(key, po) {
      calls.push(key);
      if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
      if (failures-- > 0) throw new Error('mock vendor timeout');
      // idempotent on the vendor side too: the same key never creates a second order
      if (!seen.has(key)) seen.set(key, { vendorRef: `MOCK-${po.number}` });
      return seen.get(key)!;
    },
  };
}

export const SIGNATURE_TOLERANCE_SECONDS = 300;
export const sign = (secret: string, timestamp: string, rawBody: string) => 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

/** Verify an inbound webhook: HMAC over "<timestamp>.<raw body>", constant-time compare, bounded replay window. */
export function verifyWebhook(secret: string, headers: { signature?: string; timestamp?: string }, rawBody: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  const ts = Number(headers.timestamp);
  if (!headers.signature || !headers.timestamp || !Number.isFinite(ts)) throw new AppError(401, 'BAD_SIGNATURE', 'Missing signature headers');
  if (Math.abs(nowSeconds - ts) > SIGNATURE_TOLERANCE_SECONDS) throw new AppError(401, 'STALE_SIGNATURE', 'Webhook timestamp outside the allowed window');
  const want = Buffer.from(sign(secret, headers.timestamp, rawBody)); const got = Buffer.from(headers.signature);
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new AppError(401, 'BAD_SIGNATURE', 'Invalid signature');
}
