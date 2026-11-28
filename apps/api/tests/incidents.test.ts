/**
 * Assessment 15 - incident simulations.
 * Each incident: reproduce (inject the defect the way an earlier/buggy build or a manual DB fix could have produced it),
 * capture evidence, diagnose from data, repair with audited / compensating steps, then prove the current guard blocks recurrence.
 * "Injection" disables a protection inside a throw-away database to emulate the pre-fix state; nothing here weakens the real schema.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/app';
import { tx } from '../src/db/pool';
import { DEMO_PASSWORD } from '../src/db/seed';
import { runIntegrityChecks, type Check } from '../src/ops/integrity';
import { payVendor, receiveGoods, recordVendorInvoice } from '../src/modules/procurement/service';
import { reverseVendorInvoice } from '../src/modules/procurement/reversals';
import { confirmSalesOrder, invoiceOrder, receivePayment, shipOrder } from '../src/modules/sales/service';
import { revalueStock } from '../src/modules/inventory/revaluation';
import { postJournal } from '../src/modules/finance/posting';
import { advance, CrashSignal, startWorkflow } from '../src/workflows/engine';
import { p2pWorkflow } from '../src/workflows/p2p';
import { workerTick } from '../src/worker';
import { freshDb, stockUp } from './helpers';

type Env = Awaited<ReturnType<typeof freshDb>>;
const EV = join(__dirname, '../../../evidence/assessment-15-incidents'); mkdirSync(EV, { recursive: true });
const save = (id: string, body: unknown) => writeFileSync(join(EV, `${id}.json`), JSON.stringify(body, null, 2) + '\n');
const failing = (cs: Check[]) => cs.filter((c) => !c.ok).map((c) => c.id);
const slim = (cs: Check[]) => cs.map(({ id, name, ok, count, sample }) => ({ id, name, ok, count, sample }));

const sql = (env: Env) => async (text: string, p: unknown[] = []) => (await env.pool.query(text, p)).rows;
async function approvedPo(env: Env, qty: string, price: string, item = env.s.items.widget) {
  const q = sql(env); const n = (await q("SELECT platform.next_number($1,'PO') n", [env.s.org]))[0].n;
  const po = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`,
    [env.s.org, n, env.s.vendor, env.s.hq, env.s.opsHq, env.s.whHq, env.s.users.proc]))[0].id as string;
  const line = (await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,$3,$4) RETURNING id', [po, item, qty, price]))[0].id as string;
  return { po, line };
}
const receive = (env: Env, p: { po: string; line: string }, qty: string) => tx(env.pool, (c) => receiveGoods(c, env.ctx(env.s.users.wh), { poId: p.po, date: '2026-11-10', lines: [{ poLineId: p.line, qty }] }));
const invoiceVia = (c: any, env: Env, p: { po: string; line: string }, no: string, qty = '10', price = '10') => recordVendorInvoice(c, env.ctx(env.s.users.proc), { poId: p.po, vendorInvoiceNo: no, invoiceDate: '2026-11-12', lines: [{ poLineId: p.line, qty, unitPrice: price }] });

/** Realistic baseline: stock received, one full purchase-to-pay, one full order-to-cash. */
async function baseline(env: Env) {
  const q = sql(env); await stockUp(env, '100', '10');
  const p2 = await approvedPo(env, '50', '4'); await receive(env, p2, '50');
  const inv = (await tx(env.pool, (c) => invoiceVia(c, env, p2, 'BASE-INV-1', '50', '4'))) as { invoiceId: string; total: string };
  await tx(env.pool, (c) => payVendor(c, env.ctx(env.s.users.fin), { vendorId: env.s.vendor, date: '2026-11-20', allocations: [{ invoiceId: inv.invoiceId, amount: inv.total }] }));
  const n = (await q("SELECT platform.next_number($1,'SO') n", [env.s.org]))[0].n;
  const so = (await q('INSERT INTO sales.sales_orders (org_id,number,customer_id,branch_id,department_id,warehouse_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [env.s.org, n, env.s.customer, env.s.hq, env.s.salesHq, env.s.whHq, env.s.users.sales]))[0].id;
  const sl = (await q('INSERT INTO sales.so_lines (so_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,10,20) RETURNING id', [so, env.s.items.widget]))[0].id;
  await tx(env.pool, (c) => confirmSalesOrder(c, env.ctx(env.s.users.sales), so));
  await tx(env.pool, (c) => shipOrder(c, env.ctx(env.s.users.wh), { soId: so, date: '2026-11-18', lines: [{ soLineId: sl, qty: '10' }] }));
  const ci = await tx(env.pool, (c) => invoiceOrder(c, env.ctx(env.s.users.fin), { soId: so, date: '2026-11-19', lines: [{ soLineId: sl, qty: '10' }] }));
  await tx(env.pool, (c) => receivePayment(c, env.ctx(env.s.users.fin), { customerId: env.s.customer, date: '2026-11-25', allocations: [{ invoiceId: ci.invoiceId, amount: ci.total }] }));
}
async function adminApp(env: Env) {
  const app = createApp(env.pool);
  const t = (await request(app).post('/api/v1/auth/login').send({ email: 'admin@acme.test', password: DEMO_PASSWORD })).body.accessToken;
  return { app, integrity: async () => (await request(app).get('/api/v1/admin/integrity').set('Authorization', `Bearer ${t}`)).body, h: { Authorization: `Bearer ${t}` } };
}
const audit = (env: Env, action: string, entity: string, entityId: string | null, detail: object) =>
  env.pool.query('INSERT INTO platform.audit_logs (actor_id, action, entity, entity_id, detail) VALUES ($1,$2,$3,$4,$5)', [env.s.users.admin, action, entity, entityId, detail]);

describe('INC-001 ledger imbalance', () => {
  let env: Env; beforeAll(async () => { env = await freshDb('enterprisex_test_inc1'); await baseline(env); }, 120000);
  afterAll(async () => { await env?.pool.end(); });
  it('is detected, diagnosed, repaired by an audited correction, and cannot recur', async () => {
    const q = sql(env); const adm = await adminApp(env);
    expect(failing(await runIntegrityChecks(env.pool, env.s.org))).toEqual([]);                        // healthy baseline
    // REPRODUCE: a stray debit line lands on an already-posted receipt journal (an earlier build let draft-edit requests race with posting)
    const entry = (await q("SELECT id, number FROM finance.journal_entries WHERE source_type='goods_receipt' ORDER BY posted_at LIMIT 1"))[0];
    const acct = (await q("SELECT id FROM finance.accounts WHERE code='5200'"))[0].id;
    await q('ALTER TABLE finance.journal_lines DISABLE TRIGGER journal_line_guard');
    const stray = (await q('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,3,$2,37.5,0) RETURNING id', [entry.id, acct]))[0].id;
    await q('ALTER TABLE finance.journal_lines ENABLE TRIGGER journal_line_guard');
    // DETECT
    const bad = await runIntegrityChecks(env.pool, env.s.org);
    expect(failing(bad)).toEqual(['I1', 'I2']);
    expect(bad.find((c) => c.id === 'I1')!.sample[0]).toMatchObject({ number: entry.number, debit: expect.stringMatching(/^\d+\.\d{4}$/) });
    const api = await adm.integrity(); expect(api.healthy).toBe(false); expect(api.failing).toBe(2);
    // DIAGNOSE from data: which entry, which line is out of pattern, and that no audited service action wrote it
    const lines = await q('SELECT id, line_no, account_id, debit::text, credit::text FROM finance.journal_lines WHERE entry_id=$1 ORDER BY id', [entry.id]);
    const audits = await q("SELECT action FROM platform.audit_logs WHERE entity_id::text = $1 OR (detail->>'journal')::text = $1", [entry.id]);
    expect(lines).toHaveLength(3); expect(lines[2].id).toBe(stray); expect(lines.slice(0, 2).reduce((s, l) => s + Number(l.debit), 0)).toBe(Number(lines[0].credit) + Number(lines[1].credit));
    expect(audits.map((a) => a.action)).not.toContain('journal.line_added');                              // out-of-band write: no service action explains it
    // REPAIR: finance-approved, audited removal of the stray line (history is not rewritten otherwise)
    await tx(env.pool, async (c) => {
      await c.query('ALTER TABLE finance.journal_lines DISABLE TRIGGER journal_line_guard'); await c.query('DELETE FROM finance.journal_lines WHERE id=$1', [stray]); await c.query('ALTER TABLE finance.journal_lines ENABLE TRIGGER journal_line_guard');
      await c.query("INSERT INTO platform.audit_logs (actor_id, action, entity, entity_id, detail) VALUES ($1,'incident.repair','journal_entry',$2,$3)", [env.s.users.admin, entry.id, { incident: 'INC-001', removedLine: stray, approvedBy: 'finance officer', reason: 'stray debit 37.50 not backed by any document' }]);
    });
    const after = await runIntegrityChecks(env.pool, env.s.org); expect(failing(after)).toEqual([]); expect((await adm.integrity()).healthy).toBe(true);
    // PREVENT: posted entries and their lines are immutable; unbalanced entries cannot be posted
    await expect(q('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,9,$2,1,0)', [entry.id, acct])).rejects.toThrow(/immutable/);
    await expect(q('UPDATE finance.journal_lines SET debit=debit+1 WHERE entry_id=$1 AND line_no=1', [entry.id])).rejects.toThrow(/immutable/);
    const draft = (await q("INSERT INTO finance.journal_entries (org_id,entry_date,description) VALUES ($1,'2026-11-20','unbalanced attempt') RETURNING id", [env.s.org]))[0].id;
    await q('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,1,$2,10,0),($1,2,$2,0,9)', [draft, acct]);
    await expect(q("UPDATE finance.journal_entries SET status='posted' WHERE id=$1", [draft])).rejects.toThrow(/unbalanced/);
    save('INC-001-ledger-imbalance', { injected: 'stray debit 37.50 added to posted journal ' + entry.number, detected: slim(bad).filter((c) => !c.ok), diagnosis: { entryLines: lines, serviceAuditActions: audits }, repair: 'audited removal of stray line', after: failing(after).length === 0 ? 'all 12 integrity checks pass' : failing(after), prevention: ['journal_line_guard rejects any line change on a posted entry', 'posting an unbalanced entry is refused by the database'] });
  });
});

describe('INC-002 duplicate invoice posting', () => {
  let env: Env; beforeAll(async () => { env = await freshDb('enterprisex_test_inc2'); await baseline(env); }, 120000);
  afterAll(async () => { await env?.pool.end(); });
  const NORMALISED_INDEX = "CREATE UNIQUE INDEX vendor_invoice_unique_normalised ON procurement.vendor_invoices (vendor_id, vendor_invoice_key) WHERE status <> 'reversed'";   // identical to migration 010
  /** Two clients submit variants of the same vendor invoice on two POs at the same moment (neither can see the other's uncommitted row). */
  async function race(a: { po: string; line: string }, b: { po: string; line: string }, no1: string, no2: string) {
    const c1 = await env.pool.connect(), c2 = await env.pool.connect();
    try {
      await c1.query('BEGIN'); await c2.query('BEGIN');
      const r1 = await invoiceVia(c1, env, a, no1); const p2 = invoiceVia(c2, env, b, no2);
      p2.catch(() => {}); await new Promise((r) => setTimeout(r, 300));
      await c1.query('COMMIT');
      try { const r2 = await p2; await c2.query('COMMIT'); return { r1, r2, secondFailed: null as unknown }; } catch (e) { await c2.query('ROLLBACK'); return { r1, r2: null, secondFailed: e as { code?: string } }; }
    } finally { c1.release(); c2.release(); }
  }
  it('is detected by the duplicate check (AP ties out, so only I8 sees it), reversed, and cannot recur', async () => {
    const q = sql(env); const A = await approvedPo(env, '10', '10'), B = await approvedPo(env, '10', '10');
    await receive(env, A, '10'); await receive(env, B, '10');
    // REPRODUCE on the pre-fix schema (only exact-match uniqueness): 'VINV-9001' vs 'vinv 9001'
    await q('DROP INDEX procurement.vendor_invoice_unique_normalised');
    const r = await race(A, B, 'VINV-9001', 'vinv 9001'); expect(r.r2).toBeTruthy();                       // both posted
    const bad = await runIntegrityChecks(env.pool, env.s.org);
    expect(failing(bad)).toEqual(['I8']);                                                                  // the subledger and GL agree with each other: AP is overstated *consistently*
    const dup = bad.find((c) => c.id === 'I8')!.sample[0] as { normalised: string; copies: number; invoices: string[] }; expect(dup).toMatchObject({ normalised: 'VINV9001', copies: 2 });
    // DIAGNOSE
    const rows = await q(`SELECT number, vendor_invoice_no, po_id, total::text, created_at FROM procurement.vendor_invoices WHERE vendor_invoice_key='VINV9001' ORDER BY created_at`);
    const apBefore = (await q("SELECT (-balance)::text b FROM finance.account_balances WHERE code='2000'"))[0].b;
    expect(rows).toHaveLength(2); expect(rows[0].po_id).not.toBe(rows[1].po_id); expect(rows[0].vendor_invoice_no).not.toBe(rows[1].vendor_invoice_no);
    // REPAIR: reverse the later copy with compensating documents (nothing deleted); goods stay received-not-invoiced
    await tx(env.pool, (c) => reverseVendorInvoice(c, env.ctx(env.s.users.fin), (r.r2 as { invoiceId: string }).invoiceId, '2026-11-13', 'INC-002 duplicate of ' + rows[0].number));
    const apAfter = (await q("SELECT (-balance)::text b FROM finance.account_balances WHERE code='2000'"))[0].b;
    expect(Number(apBefore) - Number(apAfter)).toBe(Number((r.r2 as { total: string }).total));
    const mid = await runIntegrityChecks(env.pool, env.s.org); expect(failing(mid)).toEqual([]);
    // FIX (migration 010) can now be applied; then the same race can no longer double-post
    await q(NORMALISED_INDEX);
    const C = await approvedPo(env, '10', '10'), D = await approvedPo(env, '10', '10'); await receive(env, C, '10'); await receive(env, D, '10');
    const r2 = await race(C, D, 'VINV-9002', 'vinv 9002');
    expect(r2.r1).toBeTruthy(); expect(r2.r2).toBeNull(); expect(r2.secondFailed).toMatchObject({ code: '23505' });   // database refuses the second copy even under a race
    await expect(tx(env.pool, (c) => invoiceVia(c, env, D, 'Vinv  9002'))).rejects.toMatchObject({ code: 'DUPLICATE_INVOICE' });   // and sequential variants are rejected with a clear message
    expect(failing(await runIntegrityChecks(env.pool, env.s.org))).toEqual([]);
    save('INC-002-duplicate-invoice', { reproduced: 'two clients, two POs, "VINV-9001" and "vinv 9001" committed concurrently on the pre-fix schema', detected: slim(bad).filter((c) => !c.ok), note: 'I5 (AP subledger vs GL) passed: both invoices were posted consistently, so only the duplicate check sees the error', diagnosis: rows, apOverstatedBy: Number(apBefore) - Number(apAfter), repair: 'reverseVendorInvoice (compensating journal, nothing deleted)', prevention: 'normalised unique key (migration 010) - race now fails with unique_violation', afterFix: { secondCopyError: (r2.secondFailed as { code: string }).code } });
  });
});

describe('INC-003 incorrect stock valuation', () => {
  let env: Env; beforeAll(async () => { env = await freshDb('enterprisex_test_inc3'); }, 120000);
  afterAll(async () => { await env?.pool.end(); });
  it('a silent costing error is found by the weighted-average replay, corrected by a linked revaluation, and the trigger keeps valuation honest', async () => {
    const q = sql(env); await stockUp(env, '10', '10'); await stockUp(env, '10', '20');                     // 20 units, value 300, weighted average 15
    expect(failing(await runIntegrityChecks(env.pool, env.s.org))).toEqual([]);
    // REPRODUCE: an earlier costing bug valued a 5-unit issue at the LAST receipt price (20) instead of the average (15); books stay internally consistent
    await q('ALTER TABLE inventory.stock_movements DISABLE TRIGGER apply_movement'); await q('ALTER TABLE inventory.stock_balances DISABLE TRIGGER balance_guard');
    const sid = randomUUID();
    const mv = (await q(`INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,value,source_type,source_id,source_line_id) VALUES ($1,$2,$3,'shipment',-5,20,-100,'shipment',$4,$4) RETURNING id`, [env.s.org, env.s.items.widget, env.s.whHq, sid]))[0].id;
    await q('UPDATE inventory.stock_balances SET qty = qty - 5, value = value - 100 WHERE item_id=$1 AND warehouse_id=$2', [env.s.items.widget, env.s.whHq]);
    await q('ALTER TABLE inventory.stock_movements ENABLE TRIGGER apply_movement'); await q('ALTER TABLE inventory.stock_balances ENABLE TRIGGER balance_guard');
    await tx(env.pool, (c) => postJournal(c, env.ctx(env.s.users.fin), { date: '2026-11-15', description: 'Shipment costed at last receipt price (defect)', sourceType: 'shipment_defect', sourceId: sid, lines: [{ account: 'cogs', debit: '100' }, { account: 'inventory', credit: '100' }] }));
    // DETECT: stock = ledger = GL, so I3/I4 are green; only the valuation replay notices
    const bad = await runIntegrityChecks(env.pool, env.s.org);
    expect(failing(bad)).toEqual(['I12']); expect(bad.find((c) => c.id === 'I12')!.sample[0]).toMatchObject({ recorded_value: '-100.0000', expected_value: '-75.0000' });
    // DIAGNOSE: replay the ledger to the moment before the issue
    const before = (await q("SELECT sum(qty)::text q, sum(value)::text v FROM inventory.stock_movements WHERE id <> $1 AND qty > 0", [mv]))[0];
    expect(Number(before.v) / Number(before.q)).toBe(15);
    // REPAIR: value-only revaluation linked to the faulty movement (+25 stock value, -25 COGS); quantity untouched
    await tx(env.pool, (c) => revalueStock(c, env.ctx(env.s.users.fin), { itemId: env.s.items.widget, warehouseId: env.s.whHq, value: '25.0000', counter: 'cogs', reason: 'INC-003 issue costed at last receipt price instead of weighted average', date: '2026-11-16', correctsMovementId: mv }));
    const bal = (await q('SELECT qty::text q, value::text v FROM inventory.stock_balances WHERE item_id=$1', [env.s.items.widget]))[0];
    expect(bal).toEqual({ q: '15.0000', v: '225.0000' });                                                  // 15 units at the true average of 15
    expect((await q("SELECT balance::text b FROM finance.account_balances WHERE code='5000'"))[0].b).toBe('75.0000');
    const after = await runIntegrityChecks(env.pool, env.s.org); expect(failing(after)).toEqual([]);
    // PREVENT: valuation belongs to the database trigger - a caller-supplied value is ignored; a revaluation cannot invent stock or negative value
    const probe = (await q(`INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,value,source_type,source_id,source_line_id) VALUES ($1,$2,$3,'shipment',-5,99,-999,'probe',$4,$4) RETURNING value::text v, unit_cost::text c`, [env.s.org, env.s.items.widget, env.s.whHq, randomUUID()]))[0];
    expect(probe).toEqual({ v: '-75.0000', c: '15.000000' });
    await expect(tx(env.pool, (c) => revalueStock(c, env.ctx(env.s.users.fin), { itemId: env.s.items.widget, warehouseId: env.s.whWest, value: '10', counter: 'cogs', reason: 'revalue where nothing is stocked', date: '2026-11-16' }))).rejects.toMatchObject({ code: 'RULE_VIOLATION' });
    await expect(tx(env.pool, (c) => revalueStock(c, env.ctx(env.s.users.fin), { itemId: env.s.items.widget, warehouseId: env.s.whHq, value: '-100000', counter: 'cogs', reason: 'make value negative', date: '2026-11-16' }))).rejects.toMatchObject({ code: 'RULE_VIOLATION' });
    save('INC-003-stock-valuation', { injected: 'issue of 5 valued at last receipt cost 20 instead of weighted average 15 (silent: stock = ledger = GL)', detected: slim(bad).filter((c) => !c.ok), diagnosis: { weightedAverageBeforeIssue: 15, recorded: -100, expected: -75 }, repair: 'revaluation +25.0000 (Dr Inventory / Cr COGS) linked via corrects_id', after: { stock: bal, cogs: '75.0000', checks: 'all pass' }, prevention: ['valuation computed by trigger; caller values ignored (probe stored -75.0000 not -999)', 'I12 replays the ledger and flags any issue not at weighted average', 'revaluation refused with no stock or negative value'] });
  });
});

describe('INC-004 partial workflow completion', () => {
  let env: Env; beforeAll(async () => { env = await freshDb('enterprisex_test_inc4'); }, 120000);
  afterAll(async () => { await env?.pool.end(); });
  it('a worker crash between stages is visible, resumed by the watchdog without duplicating anything', async () => {
    const q = sql(env); const adm = await adminApp(env); const { po, line } = await approvedPo(env, '10', '10');
    const def = p2pWorkflow(env.pool, { async send() {} });
    const w = await startWorkflow(env.pool, def, env.s.org, po, { poId: po, date: '2026-11-10', compensationDate: '2026-11-11', receipt: { lines: [{ poLineId: line, qty: '10' }] }, invoice: { vendorInvoiceNo: 'INC4-1', lines: [{ poLineId: line, qty: '10', unitPrice: '10' }] },
      actors: { receiver: env.s.users.wh, invoicer: env.s.users.proc, payer: env.s.users.fin } }, 'corr-inc4');
    // REPRODUCE: process killed after the receipt committed, before the invoice step
    await expect(advance(env.pool, w.id, def, { beforeCommit: (s) => { if (s === 'invoice') throw new CrashSignal('SIGKILL'); } })).rejects.toBeInstanceOf(CrashSignal);
    await q("UPDATE platform.workflows SET updated_at = now() - interval '10 minutes' WHERE id=$1", [w.id]);
    // DETECT: the ledgers are consistent (that is the trap) - only the workflow monitor / I11 shows the half-finished business process
    const bad = await runIntegrityChecks(env.pool, env.s.org); expect(failing(bad)).toEqual(['I11']);
    const api = await adm.integrity(); expect(api.healthy).toBe(false);
    // DIAGNOSE with the workflow detail an operator sees in the admin UI
    const det = (await request(adm.app).get(`/api/v1/admin/workflows/${w.id}`).set(adm.h)).body;
    expect(det.state).toBe('running'); expect(det.steps.map((s: { step: string; outcome: string }) => `${s.step}:${s.outcome}`)).toEqual(['receive:done']);
    const counts = () => q(`SELECT (SELECT count(*)::int FROM procurement.goods_receipts) r, (SELECT count(*)::int FROM procurement.vendor_invoices) i, (SELECT count(*)::int FROM procurement.vendor_payments) p`);
    expect((await counts())[0]).toEqual({ r: 1, i: 0, p: 0 });
    const events = await q("SELECT topic FROM platform.outbox_events WHERE correlation_id='corr-inc4' ORDER BY id"); expect(events.map((e) => e.topic)).toEqual(['purchase_to_pay.step_completed']);
    // REPAIR (automatic): the worker's watchdog re-drives stale workflows; steps are idempotent so nothing is duplicated
    const tick = await workerTick(env.pool); expect(tick.resumed).toBe(1);
    expect((await q('SELECT state FROM platform.workflows WHERE id=$1', [w.id]))[0].state).toBe('completed');
    expect((await counts())[0]).toEqual({ r: 1, i: 1, p: 1 });
    const after = await runIntegrityChecks(env.pool, env.s.org); expect(failing(after)).toEqual([]); expect((await adm.integrity()).healthy).toBe(true);
    // PREVENT recurrence of double work: re-driving a completed workflow is a no-op
    expect(await advance(env.pool, w.id, def)).toBe('completed'); expect((await counts())[0]).toEqual({ r: 1, i: 1, p: 1 });
    save('INC-004-partial-workflow', { injected: 'process killed between receipt (committed) and invoice step', detected: slim(bad).filter((c) => !c.ok), diagnosis: { workflow: det.state, steps: det.steps.map((s: { step: string; outcome: string }) => `${s.step}:${s.outcome}`), documents: { receipts: 1, invoices: 0, payments: 0 }, outbox: events.map((e) => e.topic) }, repair: 'worker watchdog resumeStale (idempotent steps)', after: { workflow: 'completed', documents: { receipts: 1, invoices: 1, payments: 1 }, checks: 'all pass' }, prevention: ['saga state persisted per step', 'watchdog runs every worker tick', 'I11 + /admin/integrity + /metrics make stuck work visible'] });
  });
});

describe('INC-005 inconsistent module data', () => {
  let env: Env; beforeAll(async () => { env = await freshDb('enterprisex_test_inc5'); await baseline(env); }, 120000);
  afterAll(async () => { await env?.pool.end(); });
  it('procurement and finance disagree after a manual fix; found, recomputed under audit, and the database now refuses it', async () => {
    const q = sql(env); const p = await approvedPo(env, '100', '10'); await receive(env, p, '60');
    expect(failing(await runIntegrityChecks(env.pool, env.s.org))).toEqual([]);
    // REPRODUCE: an operator "fixes" a PO line directly in the database (+5 received) without a receipt, on a pre-fix schema
    await q('ALTER TABLE procurement.po_lines DISABLE TRIGGER po_line_consistency');
    await q('UPDATE procurement.po_lines SET received_qty = received_qty + 5 WHERE id=$1', [p.line]);
    await q('ALTER TABLE procurement.po_lines ENABLE TRIGGER po_line_consistency');
    // DETECT: two modules now tell different stories - PO says 65 received, receipts say 60, and GRNI no longer matches
    const bad = await runIntegrityChecks(env.pool, env.s.org); expect(failing(bad)).toEqual(['I7', 'I9']);
    expect(bad.find((c) => c.id === 'I9')!.sample[0]).toMatchObject({ received_qty: '65.0000', receipts: '60.0000' });
    const i7 = bad.find((c) => c.id === 'I7')!.sample[0] as { received_not_invoiced: string; gl: string }; expect(Number(i7.received_not_invoiced) - Number(i7.gl)).toBe(50);   // 5 units x 10
    // DIAGNOSE: derived data vs its source documents
    const src = (await q(`SELECT l.received_qty::text po_says, (SELECT sum(rl.qty)::text FROM procurement.receipt_lines rl JOIN procurement.goods_receipts g ON g.id=rl.receipt_id AND g.status='posted' WHERE rl.po_line_id=l.id) receipts_say FROM procurement.po_lines l WHERE l.id=$1`, [p.line]))[0];
    expect(src).toEqual({ po_says: '65.0000', receipts_say: '60.0000' });
    // REPAIR: recompute the derived column from the documents - checked by the database itself at commit - and record the incident
    await tx(env.pool, async (c) => {
      await c.query(`UPDATE procurement.po_lines l SET
        received_qty = (SELECT coalesce(sum(rl.qty),0) FROM procurement.receipt_lines rl JOIN procurement.goods_receipts g ON g.id=rl.receipt_id AND g.status='posted' WHERE rl.po_line_id=l.id),
        invoiced_qty = (SELECT coalesce(sum(il.qty),0) FROM procurement.vendor_invoice_lines il JOIN procurement.vendor_invoices v ON v.id=il.invoice_id AND v.status IN ('posted','partially_paid','paid') WHERE il.po_line_id=l.id) WHERE l.id=$1`, [p.line]);
      await c.query("INSERT INTO platform.audit_logs (actor_id, action, entity, entity_id, detail) VALUES ($1,'incident.repair','po_line',$2,$3)", [env.s.users.admin, p.line, { incident: 'INC-005', from: '65', to: '60', method: 'recompute from receipts' }]);
    });
    const after = await runIntegrityChecks(env.pool, env.s.org); expect(failing(after)).toEqual([]);
    // PREVENT: with the guard in place the same manual change is refused at COMMIT
    const c = await env.pool.connect();
    try { await c.query('BEGIN'); await c.query('UPDATE procurement.po_lines SET received_qty = received_qty + 5 WHERE id=$1', [p.line]); await expect(c.query('COMMIT')).rejects.toThrow(/disagree with their documents/); } finally { await c.query('ROLLBACK').catch(() => {}); c.release(); }
    expect(failing(await runIntegrityChecks(env.pool, env.s.org))).toEqual([]);
    save('INC-005-inconsistent-module-data', { injected: 'manual UPDATE po_lines.received_qty +5 (no receipt)', detected: slim(bad).filter((c) => !c.ok), diagnosis: src, repair: 'recompute derived quantities from documents (verified by the DB at commit) + audit record', after: 'all 12 integrity checks pass', prevention: 'deferred constraint trigger po_line_consistency (migration 010) refuses disagreeing quantities at COMMIT' });
  });
});
