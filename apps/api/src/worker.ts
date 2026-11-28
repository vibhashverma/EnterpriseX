import type { Pool } from 'pg';
import { createPool } from './db/pool';
import { dispatchOutbox, notifyConsumer } from './outbox/dispatcher';
import { Handler, notificationHandler, reapStaleJobs, runJobs } from './outbox/queue';
import { resumeStale } from './workflows/engine';
import { p2pWorkflow } from './workflows/p2p';
import { VendorApi, createMockVendorApi } from './modules/integrations/vendorApi';

/** Sends an approved PO to the (mock) vendor API with a hard timeout; the job queue retries with backoff, the idempotency key prevents duplicates. */
export const vendorSendHandler = (pool: Pool, api: VendorApi, timeoutMs = 5000): Handler => async (payload) => {
  const po = (await pool.query('SELECT p.id, p.number, p.version FROM procurement.purchase_orders p WHERE p.id=$1', [payload.poId])).rows[0];
  if (!po) return;                                                                      // nothing to do: terminal, not an error
  const lines = (await pool.query('SELECT i.sku, l.qty::text, l.unit_price::text AS "unitPrice" FROM procurement.po_lines l JOIN inventory.items i ON i.id=l.item_id WHERE l.po_id=$1 ORDER BY l.line_no', [po.id])).rows;
  const key = `po-${po.id}-v${po.version}`;
  const res = await Promise.race([api.sendPurchaseOrder(key, { number: po.number, lines }), new Promise<never>((_r, rej) => setTimeout(() => rej(new Error('vendor API timeout')), timeoutMs))]);
  await pool.query("INSERT INTO platform.integration_logs (integration,direction,status,external_id,detail) VALUES ('vendor-api-mock','out','sent',$1,$2) ON CONFLICT DO NOTHING", [key, { vendorRef: res.vendorRef, mock: true }]);
};

export async function workerTick(pool: Pool, api: VendorApi = createMockVendorApi()) {
  const events = await dispatchOutbox(pool, { notify: notifyConsumer });
  const jobs = await runJobs(pool, { notification: notificationHandler(pool), vendor_po_send: vendorSendHandler(pool, api) });
  const reaped = await reapStaleJobs(pool);
  const resumed = await resumeStale(pool, { purchase_to_pay: p2pWorkflow(pool, { async send() { /* bank export is a labelled MOCK */ } }) }, 120);
  return { events, jobs, reaped, resumed: Object.keys(resumed).length };
}

if (process.argv[1]?.endsWith('worker.ts')) {
  const pool = createPool(); let stop = false;
  const loop = (async () => {
    while (!stop) {
      try { const r = await workerTick(pool); if (r.events || r.jobs.done || r.jobs.dead || r.resumed) console.log(JSON.stringify({ level: 'info', msg: 'worker tick', ...r })); }
      catch (e) { console.error(JSON.stringify({ level: 'error', msg: 'worker tick failed', error: (e as Error).message })); }
      await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  // Graceful shutdown: finish the current tick (in-flight postings commit or roll back), then close the pool.
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, async () => { stop = true; await loop; await pool.end(); process.exit(0); });
}
