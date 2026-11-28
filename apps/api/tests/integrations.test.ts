import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { spawn, ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app';
import { createFinanceClient } from '../src/integrations/financeClient';
import { createMockVendorApi, sign } from '../src/modules/integrations/vendorApi';
import { workerTick } from '../src/worker';
import { DEMO_PASSWORD, hashPassword } from '../src/db/seed';
import { tx } from '../src/db/pool';
import { payVendor, receiveGoods, recordVendorInvoice } from '../src/modules/procurement/service';
import { assertInvariants, freshDb, stockUp } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>; let app: ReturnType<typeof createApp>; let py: ChildProcess;
const tok: Record<string, string> = {}; const as = (w: string) => ({ Authorization: `Bearer ${tok[w]}` });
const PORT = 8198, TOKEN = 'contract-token'; const store = mkdtempSync(join(tmpdir(), 'erp-docs-'));
const q = async (sql: string, p: unknown[] = []) => (await env.pool.query(sql, p)).rows;
const vendorApi = createMockVendorApi({ failTimes: 1 });

beforeAll(async () => {
  process.env.STORAGE_DIR = store;
  env = await freshDb('enterprisex_test_int');
  py = spawn('python', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT)], { cwd: join(__dirname, '../../finance-service'), env: { ...process.env, SERVICE_TOKEN: TOKEN }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  app = createApp(env.pool, { fin: createFinanceClient({ baseUrl: `http://127.0.0.1:${PORT}`, token: TOKEN }), vendorApi });
  const w = (await q("INSERT INTO platform.users (org_id,email,full_name,password_hash) VALUES ($1,'west@acme.test','West Proc',$2) RETURNING id", [env.s.org, hashPassword(DEMO_PASSWORD)]))[0].id;
  await q("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id) VALUES ($1,'procurement_officer',$2,$3)", [w, env.s.west, env.s.opsWest]);
  for (const [k, e] of Object.entries({ proc: 'proc@acme.test', wh: 'warehouse@acme.test', fin: 'finance@acme.test', sales: 'sales@acme.test', admin: 'admin@acme.test', west: 'west@acme.test' }))
    tok[k] = (await request(app).post('/api/v1/auth/login').send({ email: e, password: DEMO_PASSWORD })).body.accessToken;
  await stockUp(env, '10', '10');
});
afterAll(async () => { py?.kill(); await env?.pool.end(); });

const anyPo = async () => (await q("SELECT id, number FROM procurement.purchase_orders ORDER BY created_at LIMIT 1"))[0];

describe('stock adjustments (approval-controlled)', () => {
  const adj = (who: string, b: object) => request(app).post('/api/v1/inventory/adjustments').set(as(who)).send(b);
  const body = (qty: string, extra: object = {}) => ({ itemId: env.s.items.widget, warehouseId: env.s.whHq, qty, reason: 'cycle count difference', ...extra });
  it('request moves nothing; approval posts stock + journal atomically', async () => {
    const r = await adj('wh', body('-3')); expect(r.status).toBe(201);
    expect((await q("SELECT qty::text q FROM inventory.stock_balances WHERE item_id=$1", [env.s.items.widget]))[0].q).toBe('10.0000');
    expect((await request(app).post(`/api/v1/inventory/adjustments/${r.body.id}/approve`).set(as('wh')).send({ date: '2026-11-25' })).status).toBe(403);   // operator cannot approve
    const ok = await request(app).post(`/api/v1/inventory/adjustments/${r.body.id}/approve`).set(as('fin')).send({ date: '2026-11-25' });
    expect(ok.status).toBe(200); expect(ok.body.value).toBe('-30.0000');
    expect((await q("SELECT qty::text q FROM inventory.stock_balances WHERE item_id=$1", [env.s.items.widget]))[0].q).toBe('7.0000');
    expect((await q("SELECT debit::text d FROM finance.journal_lines l JOIN finance.accounts a ON a.id=l.account_id WHERE a.system_key='inventory_adjustment'"))[0].d).toBe('30.0000');
    expect((await request(app).post(`/api/v1/inventory/adjustments/${r.body.id}/approve`).set(as('fin')).send({})).status).toBe(409);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });
  it('gain uses the supplied cost; reject leaves stock untouched; impossible removal stays pending', async () => {
    const g = await adj('wh', body('5', { unitCost: '12' }));
    expect((await request(app).post(`/api/v1/inventory/adjustments/${g.body.id}/approve`).set(as('fin')).send({ date: '2026-11-25' })).body.value).toBe('60.0000');
    const rj = await adj('wh', body('-1')); await request(app).post(`/api/v1/inventory/adjustments/${rj.body.id}/reject`).set(as('fin')).send({});
    const big = await adj('wh', body('-500'));
    const f = await request(app).post(`/api/v1/inventory/adjustments/${big.body.id}/approve`).set(as('fin')).send({ date: '2026-11-25' });
    expect(f.status).toBe(409); expect(f.body.error.message).toMatch(/insufficient stock/);
    expect((await q('SELECT status FROM inventory.adjustments WHERE id=$1', [big.body.id]))[0].status).toBe('pending');
    expect((await q("SELECT qty::text q FROM inventory.stock_balances WHERE item_id=$1", [env.s.items.widget]))[0].q).toBe('12.0000');
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });
  it('requester cannot approve their own request (API and database)', async () => {
    await q("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,warehouse_id) VALUES ($1,'warehouse_operator',$2,$3)", [env.s.users.fin, env.s.hq, env.s.whHq]);
    tok.fin = (await request(app).post('/api/v1/auth/login').send({ email: 'finance@acme.test', password: DEMO_PASSWORD })).body.accessToken;
    const a = await adj('fin', body('-1'));
    const r = await request(app).post(`/api/v1/inventory/adjustments/${a.body.id}/approve`).set(as('fin')).send({}); expect(r.body.error.code).toBe('SELF_APPROVAL');
    await expect(q("UPDATE inventory.adjustments SET decided_by=created_by WHERE id=$1", [a.body.id])).rejects.toThrow(/check/);
  });
  it('validation and scope', async () => {
    expect((await adj('wh', body('1.5e3'))).status).toBe(422); expect((await adj('wh', body('0'))).status).toBe(422); expect((await adj('wh', body('abc'))).status).toBe(422);
    expect((await adj('wh', body('-1', { reason: 'x' }))).status).toBe(422);
    expect((await adj('wh', body('-1', { warehouseId: env.s.whWest }))).status).toBe(403);   // forged warehouse
    expect((await adj('sales', body('-1'))).status).toBe(403);
  });
});

describe('documents', () => {
  const pdf = Buffer.from('%PDF-1.4 synthetic').toString('base64');
  it('stores, dedupes, serves as attachment, and follows the parent document scope', async () => {
    const po = await anyPo();
    const up = (b: object, who = 'proc') => request(app).post('/api/v1/integrations/documents').set(as(who)).send({ entity: 'purchase_order', entityId: po.id, filename: 'quote.pdf', contentType: 'application/pdf', contentBase64: pdf, ...b });
    const a = await up({}); expect(a.status).toBe(201);
    const dup = await up({}); expect(dup.status).toBe(200); expect(dup.body.duplicate).toBe(true);
    const dl = await request(app).get(`/api/v1/integrations/documents/${a.body.id}/download`).set(as('proc'));
    expect(dl.status).toBe(200); expect(dl.headers['content-disposition']).toMatch(/^attachment/); expect(dl.headers['x-content-type-options']).toBe('nosniff'); expect(dl.body.toString()).toContain('%PDF');
    expect((await request(app).get(`/api/v1/integrations/documents/${a.body.id}/download`).set(as('west'))).status).toBe(404);    // other branch
    expect((await request(app).get(`/api/v1/integrations/documents/${a.body.id}/download`).set(as('sales'))).status).toBe(404);
    expect((await up({}, 'west')).status).toBe(404);
    expect((await request(app).get(`/api/v1/integrations/documents?entity=purchase_order&entityId=${po.id}`).set(as('proc'))).body.data).toHaveLength(1);
  });
  it('rejects bad types/sizes and neutralises hostile filenames', async () => {
    const po = await anyPo(); const send = (b: object) => request(app).post('/api/v1/integrations/documents').set(as('proc')).send({ entity: 'purchase_order', entityId: po.id, filename: 'a.pdf', contentType: 'application/pdf', contentBase64: Buffer.from('x1').toString('base64'), ...b });
    expect((await send({ contentType: 'application/x-msdownload' })).status).toBe(415);
    expect((await send({ contentBase64: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') })).status).toBe(413);
    expect((await send({ contentBase64: '' })).status).toBe(422);
    const evil = await send({ filename: '../../evil.pdf', contentBase64: Buffer.from('evil').toString('base64') }); expect(evil.status).toBe(201);
    const name = (await q('SELECT filename, storage_key FROM platform.documents WHERE id=$1', [evil.body.id]))[0];
    expect(name.filename).not.toContain('/'); expect(name.storage_key).toMatch(/^[0-9a-f]{32}\.pdf$/);
    expect(existsSync(join(store, name.storage_key))).toBe(true); expect(readdirSync(store).every((f) => /^[0-9a-f]{32}\.\w+$/.test(f))).toBe(true);
  });
});

describe('vendor API (mock) and signed webhook', () => {
  const secret = 'change-me-webhook-secret';
  const hook = (payload: object, o: { ts?: string; sig?: string; raw?: string } = {}) => {
    const raw = o.raw ?? JSON.stringify(payload); const ts = o.ts ?? String(Math.floor(Date.now() / 1000));
    return request(app).post('/api/v1/integrations/vendor-webhook').set('Content-Type', 'application/json').set('x-timestamp', ts).set('x-signature', o.sig ?? sign(secret, ts, raw)).send(raw);
  };
  it('verifies signature, rejects tampering/replay, and applies each event exactly once', async () => {
    const po = await anyPo(); const ev = { eventId: 'evt-0000001', type: 'po.acknowledged', poNumber: po.number, vendorRef: 'V-REF-1' };
    expect((await hook(ev, { sig: 'sha256=deadbeef' })).status).toBe(401);
    expect((await hook(ev, { ts: String(Math.floor(Date.now() / 1000) - 3600) })).body.error.code).toBe('STALE_SIGNATURE');
    const raw = JSON.stringify(ev); const ts = String(Math.floor(Date.now() / 1000));
    expect((await hook(ev, { raw: raw.replace('V-REF-1', 'V-REF-X'), sig: sign(secret, ts, raw), ts })).status).toBe(401);        // body changed after signing
    expect((await request(app).post('/api/v1/integrations/vendor-webhook').send(ev)).status).toBe(401);                             // no signature at all
    expect((await q('SELECT count(*)::int n FROM procurement.po_acknowledgements'))[0].n).toBe(0);
    const ok = await hook(ev); expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ duplicate: false, status: 'acknowledged' });
    await q("UPDATE procurement.po_acknowledgements SET status='shipped'");                                                          // prove a replay does not overwrite
    const again = await hook(ev); expect(again.body.duplicate).toBe(true);
    expect((await q('SELECT status FROM procurement.po_acknowledgements'))[0].status).toBe('shipped');
    const unknown = await hook({ ...ev, eventId: 'evt-0000002', poNumber: 'PO-999999' }); expect(unknown.status).toBe(404);
    expect((await hook({ eventId: 'x', type: 'po.exploded', poNumber: 'a', vendorRef: 'b' })).status).toBe(422);
    const ack = await request(app).get(`/api/v1/integrations/purchase-orders/${po.id}/acknowledgement`).set(as('proc')); expect(ack.body).toMatchObject({ mock: true });
  });
  it('sending a PO is queued once, retried after a vendor timeout, and creates exactly one vendor order', async () => {
    const full = await anyPo();                                            // fully received PO: sending is refused
    expect((await request(app).post(`/api/v1/integrations/purchase-orders/${full.id}/send`).set(as('proc'))).status).toBe(409);
    const n = (await q("SELECT platform.next_number($1,'PO') n", [env.s.org]))[0].n;
    const po = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [env.s.org, n, env.s.vendor, env.s.hq, env.s.opsHq, env.s.whHq, env.s.users.proc]))[0];
    await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,3,10)', [po.id, env.s.items.widget]);
    expect((await request(app).post(`/api/v1/integrations/purchase-orders/${po.id}/send`).set(as('west'))).status).toBe(404);
    const s1 = await request(app).post(`/api/v1/integrations/purchase-orders/${po.id}/send`).set(as('proc')); expect(s1.status).toBe(202); expect(s1.body.mock).toBe(true);
    await request(app).post(`/api/v1/integrations/purchase-orders/${po.id}/send`).set(as('proc'));
    expect((await q("SELECT count(*)::int n FROM platform.jobs WHERE queue='vendor_po_send'"))[0].n).toBe(1);                       // deduplicated
    const t1 = await workerTick(env.pool, vendorApi); expect(t1.jobs.retried).toBe(1);                                              // mock timed out once
    expect((await q("SELECT count(*)::int n FROM platform.integration_logs WHERE integration='vendor-api-mock'"))[0].n).toBe(0);
    await q("UPDATE platform.jobs SET run_at=now() WHERE queue='vendor_po_send'");
    const t2 = await workerTick(env.pool, vendorApi); expect(t2.jobs.done).toBeGreaterThanOrEqual(1);
    expect((await q("SELECT count(*)::int n FROM platform.integration_logs WHERE integration='vendor-api-mock'"))[0].n).toBe(1);
    expect(new Set(vendorApi.calls).size).toBe(1);                                                                                   // same idempotency key on both attempts
  });
  it('catalog is labelled as mock', async () => {
    const r = await request(app).get(`/api/v1/integrations/vendor-catalog/${env.s.vendor}`).set(as('proc')); expect(r.body.mock).toBe(true); expect(r.body.data[0].sku).toBe('WID-001');
  });
});

describe('accounting import/export and reconciliation', () => {
  let paymentNumber = '';
  it('master-data imports report row-level errors and commit the valid rows', async () => {
    const csv = 'code,name,email,payment_terms_days\nV100,"Soylent, Inc (Synthetic)",ap@soylent.test,45\nV100,Dup Vendor,,\nV101,Bad Email,not-an-email,30\n,No Code,,\nV102,Terms Bad,,9999\n';
    const r = await request(app).post('/api/v1/integrations/import/vendors').set(as('proc')).send({ csv });
    expect(r.status).toBe(201); expect(r.body.inserted).toBe(1);
    expect(r.body.errors.map((e: any) => [e.row, e.field])).toEqual(expect.arrayContaining([[3, 'code'], [4, 'email'], [5, 'code'], [6, 'payment_terms_days']]));
    expect((await q("SELECT name FROM procurement.vendors WHERE code='V100'"))[0].name).toBe('Soylent, Inc (Synthetic)');
    expect((await request(app).post('/api/v1/integrations/import/vendors').set(as('proc')).send({ csv: 'a,b\n1,2' })).body.error.code).toBe('BAD_HEADER');
    expect((await request(app).post('/api/v1/integrations/import/vendors').set(as('sales')).send({ csv })).status).toBe(403);
    const it = await request(app).post('/api/v1/integrations/import/items').set(as('wh')).send({ csv: 'sku,name,uom,standard_price\nNEW-1,New Item,EA,5.25\nNEW-2,Bad Uom,ZZZ,1\nNEW-3,Bad Price,EA,abc\n' });
    expect(it.body.inserted).toBe(1); expect(it.body.errors).toHaveLength(2);
  });
  it('bank statement import → deterministic reconciliation → subledgers tie out', async () => {
    const n = (await q("SELECT platform.next_number($1,'PO') n", [env.s.org]))[0].n;
    const po = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [env.s.org, n, env.s.vendor, env.s.hq, env.s.opsHq, env.s.whHq, env.s.users.proc]))[0].id;
    const line = (await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price,tax_code_id) VALUES ($1,1,$2,10,10,$3) RETURNING id', [po, env.s.items.widget, env.s.tax]))[0].id;
    const ctx = (u: string) => ({ orgId: env.s.org, userId: u });
    await tx(env.pool, (c) => receiveGoods(c, ctx(env.s.users.wh), { poId: po, date: '2026-11-10', lines: [{ poLineId: line, qty: '10' }] }));
    const inv = (await tx(env.pool, (c) => recordVendorInvoice(c, ctx(env.s.users.proc), { poId: po, vendorInvoiceNo: 'BANK-1', invoiceDate: '2026-11-11', lines: [{ poLineId: line, qty: '10', unitPrice: '10' }] }))) as { invoiceId: string };
    const pay = await tx(env.pool, (c) => payVendor(c, ctx(env.s.users.fin), { vendorId: env.s.vendor, date: '2026-11-20', allocations: [{ invoiceId: inv.invoiceId, amount: '110' }] }));
    paymentNumber = pay.number;
    const csv = `date,amount,reference\n2026-11-21,-110.0000,${paymentNumber}\n2026-11-22,-9.99,MYSTERY\n13/11/2026,5,BAD\n2026-11-23,abc,BAD2\n`;
    const imp = await request(app).post('/api/v1/integrations/import/bank-statement').set(as('fin')).send({ csv });
    expect(imp.status).toBe(201); expect(imp.body.inserted).toBe(2); expect(imp.body.errors.map((e: any) => e.field).sort()).toEqual(['amount', 'date']);
    const again = await request(app).post('/api/v1/integrations/import/bank-statement').set(as('fin')).send({ csv: `date,amount,reference\n2026-11-21,-110.0000,${paymentNumber}\n` });
    expect(again.status).toBe(422); expect(again.body.inserted).toBe(0); expect(again.body.errors[0].message).toMatch(/already imported/);
    expect((await request(app).post('/api/v1/integrations/import/bank-statement').set(as('proc')).send({ csv })).status).toBe(403);
    const rec = await request(app).post('/api/v1/integrations/reconcile/bank').set(as('fin')).send({});
    expect(rec.body.matched).toBe(1); expect(rec.body.matches[0].rule).toBe('reference+amount'); expect(rec.body.unmatched_bank).toHaveLength(1);
    expect((await request(app).post('/api/v1/integrations/reconcile/bank').set(as('fin')).send({})).body.matched).toBe(0);           // idempotent
    const lines = (await request(app).get('/api/v1/integrations/bank-statement-lines').set(as('fin'))).body.data;
    expect(lines.filter((l: any) => l.matched_doc_type === 'vendor_payment')).toHaveLength(1);
    const sub = await request(app).get('/api/v1/integrations/reconcile/subledgers').set(as('fin'));
    expect(sub.body.accounts_payable.reconciled).toBe(true); expect(sub.body.accounts_receivable.reconciled).toBe(true); expect(sub.body.inventory.reconciled).toBe(true);
  });
  it('journal export is deterministic, permission-checked, CSV or JSON', async () => {
    const url = '/api/v1/integrations/export/journal?from=2026-11-01&to=2026-11-30';
    const a = await request(app).get(url).set(as('fin')), b = await request(app).get(url).set(as('fin'));
    expect(a.status).toBe(200); expect(a.text.split('\n')[0]).toBe('entry_number,date,account,debit,credit,description'); expect(a.text).toBe(b.text);
    expect(a.text).toContain('1200,'); const j = await request(app).get(url + '&format=json').set(as('fin')); expect(JSON.parse(j.text)[0].lines.length).toBeGreaterThan(1);
    expect((await request(app).get(url).set(as('sales'))).status).toBe(403); expect((await request(app).get('/api/v1/integrations/export/journal?from=x&to=y').set(as('fin'))).status).toBe(422);
  });
  it('email is a sandbox: notifications are recorded, never sent', async () => {
    await workerTick(env.pool, vendorApi);
    const logs = await request(app).get('/api/v1/integrations/logs').set(as('admin')); expect(logs.status).toBe(200);
    expect((await request(app).get('/api/v1/integrations/logs').set(as('proc'))).status).toBe(403);
    expect(logs.body.data.every((l: any) => !JSON.stringify(l).includes('password'))).toBe(true);
  });
});
