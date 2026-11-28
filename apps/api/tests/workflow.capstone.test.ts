import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { advance, CrashSignal, resume, resumeStale, startWorkflow } from '../src/workflows/engine';
import { Exporter, P2PInput, p2pWorkflow } from '../src/workflows/p2p';
import { dispatchOutbox, notifyConsumer } from '../src/outbox/dispatcher';
import { enqueue, notificationHandler, reapStaleJobs, retryDeadJob, runJobs } from '../src/outbox/queue';
import { assertInvariants, freshDb } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>;
let exporterFail = false; const sent: string[] = [];
const exporter: Exporter = { async send(key) { if (exporterFail) throw new Error('bank gateway timeout'); if (!sent.includes(key)) sent.push(key); } };
let def: ReturnType<typeof p2pWorkflow>;

beforeAll(async () => { env = await freshDb('enterprisex_test_wf'); def = p2pWorkflow(env.pool, exporter); });
afterAll(async () => { await env?.pool.end(); });

const q = async (sql: string, p: unknown[] = []) => (await env.pool.query(sql, p)).rows;
async function newPo(qty = '10', price = '10') {
  const { s } = env;
  const n = (await q("SELECT platform.next_number($1,'PO') n", [s.org]))[0].n;
  const po = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`,
    [s.org, n, s.vendor, s.hq, s.opsHq, s.whHq, s.users.proc]))[0].id;
  const line = (await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price,tax_code_id) VALUES ($1,1,$2,$3,$4,$5) RETURNING id', [po, s.items.widget, qty, price, s.tax]))[0].id;
  return { po: po as string, line: line as string };
}
const input = (po: string, line: string, o: Partial<P2PInput> & { invPrice?: string; invNo?: string; payer?: string } = {}): P2PInput => ({
  poId: po, date: o.date ?? '2026-11-10', compensationDate: o.compensationDate ?? '2026-11-11',
  receipt: { lines: [{ poLineId: line, qty: '10' }] },
  invoice: { vendorInvoiceNo: o.invNo ?? `WF-${po.slice(0, 8)}`, lines: [{ poLineId: line, qty: '10', unitPrice: o.invPrice ?? '10' }] },
  actors: { receiver: env.s.users.wh, invoicer: env.s.users.proc, payer: o.payer ?? env.s.users.fin },
});
const start = (i: P2PInput) => startWorkflow(env.pool, def, env.s.org, i.poId, i as unknown as Record<string, unknown>, `corr-${i.poId.slice(0, 8)}`);
const counts = async (po: string) => (await q(`SELECT (SELECT count(*)::int FROM procurement.goods_receipts WHERE po_id=$1 AND status='posted') receipts,
   (SELECT count(*)::int FROM procurement.vendor_invoices WHERE po_id=$1 AND status IN ('posted','paid')) invoices,
   (SELECT count(*)::int FROM procurement.vendor_payment_allocations a JOIN procurement.vendor_invoices i ON i.id=a.invoice_id JOIN procurement.vendor_payments p ON p.id=a.payment_id WHERE i.po_id=$1 AND p.status='posted') payments`, [po]))[0];
const wfState = async (id: string) => (await q('SELECT state, last_error FROM platform.workflows WHERE id=$1', [id]))[0];
const inv = async () => expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);

describe('purchase-to-pay saga', () => {
  it('happy path: receive → invoice → pay → export, with outbox events and clean ledgers', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line));
    expect(await advance(env.pool, w.id, def)).toBe('completed');
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 1, payments: 1 });
    expect(sent).toHaveLength(1);
    const steps = (await q("SELECT step FROM platform.workflow_steps WHERE workflow_id=$1 AND outcome='done' ORDER BY id", [w.id])).map((r) => r.step);
    expect(steps).toEqual(['receive', 'invoice', 'pay', 'export_payment']);
    expect((await q("SELECT count(*)::int n FROM platform.outbox_events WHERE payload->>'workflowId'=$1", [w.id]))[0].n).toBe(5);
    await inv();
  });

  it('journal posting fails on the first stage (closed period) → nothing is left behind', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line, { date: '2026-10-10' }));
    expect(await advance(env.pool, w.id, def)).toBe('compensated');
    expect(await counts(po)).toEqual({ receipts: 0, invoices: 0, payments: 0 });
    expect((await q('SELECT received_qty::text q FROM procurement.po_lines WHERE id=$1', [line]))[0].q).toBe('0.0000');
    await inv();
  });

  it('three-way match failure after receipt → receipt is compensated with reversing documents', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line, { invPrice: '11' }));
    expect(await advance(env.pool, w.id, def)).toBe('compensated');
    expect((await wfState(w.id)).last_error).toMatch(/Three-way match/);
    expect(await counts(po)).toEqual({ receipts: 0, invoices: 0, payments: 0 });
    expect((await q("SELECT status FROM procurement.goods_receipts WHERE po_id=$1", [po]))[0].status).toBe('reversed');     // kept, not deleted
    expect((await q("SELECT count(*)::int n FROM finance.journal_entries WHERE reverses_id IS NOT NULL"))[0].n).toBeGreaterThan(0);
    expect((await q('SELECT status FROM procurement.purchase_orders WHERE id=$1', [po]))[0].status).toBe('approved');
    await inv();
  });

  it('payment failure after AP is posted (segregation of duties) → invoice and receipt are unwound', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line, { payer: env.s.users.proc }));      // proc created the PO → may not pay
    expect(await advance(env.pool, w.id, def)).toBe('compensated');
    expect((await wfState(w.id)).last_error).toMatch(/Actor lacks|Payer created/);
    expect(await counts(po)).toEqual({ receipts: 0, invoices: 0, payments: 0 });
    expect((await q("SELECT status FROM procurement.vendor_invoices WHERE po_id=$1", [po]))[0].status).toBe('reversed');
    await inv();
  });

  it('worker crash between stages: state persists, resume continues without duplicating', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line));
    await expect(advance(env.pool, w.id, def, { beforeCommit: (s) => { if (s === 'invoice') throw new CrashSignal('kill -9'); } })).rejects.toBeInstanceOf(CrashSignal);
    expect((await wfState(w.id)).state).toBe('running');
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 0, payments: 0 });                                // receipt committed, invoice step fully rolled back
    await inv();
    await q("UPDATE platform.workflows SET updated_at = now() - interval '10 minutes' WHERE id=$1", [w.id]);
    const re = await resumeStale(env.pool, { purchase_to_pay: def }, 60);
    expect(re[w.id]).toBe('completed');
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 1, payments: 1 });
    await inv();
  });

  it('crash in the middle of compensation resumes and finishes without double-reversing', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line, { invPrice: '12' }));
    await expect(advance(env.pool, w.id, def, { beforeCommit: (s, ph) => { if (ph === 'compensate') throw new CrashSignal('power loss'); } })).rejects.toBeInstanceOf(CrashSignal);
    expect((await wfState(w.id)).state).toBe('compensating');
    await q("UPDATE platform.workflows SET updated_at = now() - interval '10 minutes' WHERE id=$1", [w.id]);
    expect((await resumeStale(env.pool, { purchase_to_pay: def }, 60))[w.id]).toBe('compensated');
    expect((await q('SELECT count(*)::int n FROM procurement.goods_receipts WHERE po_id=$1 AND status=$2', [po, 'reversed']))[0].n).toBe(1);
    await inv();
  });

  it('duplicate start + concurrent workers: exactly one receipt, invoice and payment', async () => {
    const { po, line } = await newPo(); const i = input(po, line);
    const [a, b] = await Promise.all([start(i), start(i)]); expect(a.id).toBe(b.id);
    const rs = await Promise.all([advance(env.pool, a.id, def), advance(env.pool, a.id, def), advance(env.pool, a.id, def)]);
    expect(rs.every((r) => r === 'completed')).toBe(true);
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 1, payments: 1 });
    await inv();
  });

  it('bank export outage after payment: retried, then parked as stuck (money not unwound); operator resume completes once', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line));
    exporterFail = true;
    expect(await advance(env.pool, w.id, def)).toBe('stuck');
    expect((await wfState(w.id)).last_error).toMatch(/bank export unavailable/);
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 1, payments: 1 });                                  // payment stays
    exporterFail = false;
    expect(await resume(env.pool, w.id, def)).toBe('completed');
    expect(await resume(env.pool, w.id, def)).toBe('completed');                                                   // idempotent
    expect((await q("SELECT count(*)::int n FROM platform.integration_logs WHERE external_id=$1", [`wf-${w.id}-export`]))[0].n).toBe(1);
    expect(await counts(po)).toEqual({ receipts: 1, invoices: 1, payments: 1 });
    await inv();
  });

  it('compensation that cannot run is parked as stuck, visible, and recoverable', async () => {
    const { po, line } = await newPo(); const w = await start(input(po, line, { invPrice: '13', compensationDate: '2026-10-20' }));   // closed period
    expect(await advance(env.pool, w.id, def)).toBe('stuck');
    expect((await wfState(w.id)).last_error).toMatch(/closed/);
    await q("UPDATE platform.workflows SET context = jsonb_set(context,'{compensationDate}','\"2026-11-12\"') WHERE id=$1", [w.id]);   // operator fixes the date
    expect(await resume(env.pool, w.id, def)).toBe('compensated');
    expect(await counts(po)).toEqual({ receipts: 0, invoices: 0, payments: 0 });
    await inv();
  });
});

describe('outbox and job queue', () => {
  it('relays events once, dedupes notification jobs, retries failures, dead-letters and recovers', async () => {
    const before = (await q("SELECT count(*)::int n FROM platform.outbox_events WHERE dispatched_at IS NULL"))[0].n;
    expect(before).toBeGreaterThan(0);
    const n1 = await dispatchOutbox(env.pool, { notify: notifyConsumer });
    expect(n1).toBe(before); expect(await dispatchOutbox(env.pool, { notify: notifyConsumer })).toBe(0);
    // re-deliver the same events: consumer dedupe must prevent extra jobs
    const jobsBefore = (await q("SELECT count(*)::int n FROM platform.jobs WHERE queue='notification'"))[0].n;
    await q('UPDATE platform.outbox_events SET dispatched_at=NULL'); await dispatchOutbox(env.pool, { notify: notifyConsumer }, 1000);
    expect((await q("SELECT count(*)::int n FROM platform.jobs WHERE queue='notification'"))[0].n).toBe(jobsBefore);
    const r = await runJobs(env.pool, { notification: notificationHandler(env.pool) }, 100);
    expect(r.done).toBe(jobsBefore);
    expect((await q("SELECT count(*)::int n FROM platform.integration_logs WHERE integration='email-sandbox'"))[0].n).toBe(jobsBefore);

    await enqueue(env.pool, 'flaky', { x: 1 }, 'flaky-1'); await enqueue(env.pool, 'flaky', { x: 1 }, 'flaky-1');          // dedupe
    expect((await q("SELECT count(*)::int n FROM platform.jobs WHERE queue='flaky'"))[0].n).toBe(1);
    let calls = 0; const flaky = async () => { calls++; throw new Error('boom'); };
    for (let i = 0; i < 6; i++) { await runJobs(env.pool, { flaky }); await q("UPDATE platform.jobs SET run_at=now() WHERE queue='flaky' AND status='queued'"); }
    const dead = (await q("SELECT id, status, attempts FROM platform.jobs WHERE queue='flaky'"))[0];
    expect(dead.status).toBe('dead'); expect(calls).toBe(5);                                                                  // max_attempts, no blind infinite retry
    expect(await retryDeadJob(env.pool, dead.id)).toBe(1);
    let ok = 0; await runJobs(env.pool, { flaky: async () => { ok++; } }); expect(ok).toBe(1);
    await q("INSERT INTO platform.jobs (queue,payload,status,updated_at) VALUES ('x','{}','running', now() - interval '1 hour')");
    expect(await reapStaleJobs(env.pool, 300)).toBe(1);
  });
});
