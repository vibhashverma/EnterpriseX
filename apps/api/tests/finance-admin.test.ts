import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { spawn, ChildProcess } from 'node:child_process';
import { createServer, Server } from 'node:http';
import { join } from 'node:path';
import { createApp } from '../src/app';
import { createFinanceClient } from '../src/integrations/financeClient';
import { DEMO_PASSWORD } from '../src/db/seed';
import { p2pWorkflow } from '../src/workflows/p2p';
import { advance, startWorkflow } from '../src/workflows/engine';
import { assertInvariants, freshDb, stockUp } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>; let app: ReturnType<typeof createApp>; let py: ChildProcess;
const tok: Record<string, string> = {}; let exporterFail = false;
const as = (w: string) => ({ Authorization: `Bearer ${tok[w]}` });
const PORT = 8199; const TOKEN = 'contract-token';

beforeAll(async () => {
  env = await freshDb('enterprisex_test_fin');
  // Real FastAPI service: this makes the Express <-> FastAPI contract tests genuine, not stubbed.
  py = spawn('python', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORT)],
    { cwd: join(__dirname, '../../finance-service'), env: { ...process.env, SERVICE_TOKEN: TOKEN, ANALYTICS_DATABASE_URL: env.url.replace('postgres://', 'postgresql://') }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
  app = createApp(env.pool, { fin: createFinanceClient({ baseUrl: `http://127.0.0.1:${PORT}`, token: TOKEN }), exporter: { async send() { if (exporterFail) throw new Error('down'); } } });
  for (const [k, e] of Object.entries({ proc: 'proc@acme.test', fin: 'finance@acme.test', admin: 'admin@acme.test', mgr: 'manager@acme.test', sales: 'sales@acme.test' }))
    tok[k] = (await request(app).post('/api/v1/auth/login').send({ email: e, password: DEMO_PASSWORD })).body.accessToken;
  await stockUp(env, '10', '10');
});
afterAll(async () => { py?.kill(); await env?.pool.end(); });

const je = (who: string, body: object) => request(app).post('/api/v1/finance/journal-entries').set(as(who)).send(body);
const good = { date: '2026-11-20', description: 'Bank fee (synthetic)', lines: [{ account: '5200', debit: '25' }, { account: '1000', credit: '25' }] };

describe('manual journals (validated by the real finance-service)', () => {
  it('posts a balanced entry', async () => {
    const r = await je('fin', good); expect(r.status).toBe(201); expect(r.body.validatedBy).toBe('finance-service'); expect(r.body.number).toMatch(/^JE-/);
  });
  it('returns itemised issues for invalid entries', async () => {
    const unbal = await je('fin', { ...good, lines: [{ account: '5200', debit: '25' }, { account: '1000', credit: '24' }] });
    expect(unbal.status).toBe(422); expect(unbal.body.error.code).toBe('JOURNAL_INVALID'); expect(unbal.body.error.details[0].code).toBe('UNBALANCED');
    const closed = await je('fin', { ...good, date: '2026-10-10' }); expect(closed.status).toBe(422); expect(closed.body.error.details.map((d: any) => d.code)).toContain('PERIOD_CLOSED');
    expect((await je('fin', { ...good, lines: [{ account: '9999', debit: '1' }, { account: '1000', credit: '1' }] })).body.error.code).toBe('UNKNOWN_ACCOUNT');
    expect((await je('fin', { ...good, lines: [{ account: '2000', debit: '1' }, { account: '1000', credit: '1' }] })).body.error.code).toBe('CONTROL_ACCOUNT');   // AP is a control account
    expect((await je('fin', { ...good, lines: [{ account: '5200', debit: 1.5 }, { account: '1000', credit: '1.5' }] })).status).toBe(422);                         // float rejected
  });
  it('requires finance:post', async () => { expect((await je('sales', good)).status).toBe(403); expect((await je('proc', good)).status).toBe(403); });
  it('reverses manual entries once, but not system-posted ones', async () => {
    const e = await je('fin', good);
    const rv = await request(app).post(`/api/v1/finance/journal-entries/${e.body.id}/reverse`).set(as('fin')).send({ date: '2026-11-21', reason: 'posted in error' });
    expect(rv.status).toBe(201);
    expect((await request(app).post(`/api/v1/finance/journal-entries/${e.body.id}/reverse`).set(as('fin')).send({ date: '2026-11-21', reason: 'again' })).status).toBe(409);
    const sys = (await env.pool.query("SELECT id FROM finance.journal_entries WHERE source_type='goods_receipt'")).rows[0].id;
    expect((await request(app).post(`/api/v1/finance/journal-entries/${sys}/reverse`).set(as('fin')).send({ date: '2026-11-21', reason: 'nope' })).body.error.code).toBe('USE_SOURCE_DOCUMENT');
    const d = await request(app).get(`/api/v1/finance/journal-entries/${sys}`).set(as('fin'));
    expect(d.body.source_type).toBe('goods_receipt'); expect(d.body.lines).toHaveLength(2);          // drill-down data
  });
  it('degrades safely when the finance-service is down: DB rules still enforce', async () => {
    const down = createApp(env.pool, { fin: createFinanceClient({ baseUrl: 'http://127.0.0.1:1', retries: 0, timeoutMs: 300 }) });
    const t = (await request(down).post('/api/v1/auth/login').send({ email: 'finance@acme.test', password: DEMO_PASSWORD })).body.accessToken;
    const ok = await request(down).post('/api/v1/finance/journal-entries').set('Authorization', `Bearer ${t}`).send(good);
    expect(ok.status).toBe(201); expect(ok.body.validatedBy).toBe('database');
    const bad = await request(down).post('/api/v1/finance/journal-entries').set('Authorization', `Bearer ${t}`).send({ ...good, lines: [{ account: '5200', debit: '5' }, { account: '1000', credit: '4' }] });
    expect(bad.status).toBe(409); expect(bad.body.error.message).toMatch(/unbalanced/);
    const rep = await request(down).get('/api/v1/finance/reports/trial-balance').set('Authorization', `Bearer ${t}`);
    expect(rep.status).toBe(503); expect(JSON.stringify(rep.body)).not.toContain('127.0.0.1');   // no internal addresses in errors
  });
});

describe('module gate vs resource scope (regression: scoped users must reach their own module)', () => {
  it('branch/department-scoped users can use their modules; others cannot', async () => {
    expect((await request(app).get('/api/v1/procurement/vendors').set(as('proc'))).status).toBe(200);       // scoped to HQ/OPS
    expect((await request(app).get('/api/v1/sales/customers').set(as('sales'))).status).toBe(200);          // scoped to HQ/Sales
    expect((await request(app).get('/api/v1/procurement/vendors').set(as('sales'))).status).toBe(403);
    expect((await request(app).get('/api/v1/sales/customers').set(as('proc'))).status).toBe(403);
    expect((await request(app).get('/api/v1/finance/analytics/sales?from=2026-11-01&to=2026-11-30').set(as('mgr'))).status).toBe(200);
  });
});

describe('finance client resilience', () => {
  it('times out a hanging upstream, retries, then fails safely', async () => {
    let hits = 0; const srv: Server = createServer(() => { hits++; /* never respond */ }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as any).port;
    await expect(createFinanceClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 150, retries: 2 }).call('/x', {})).rejects.toMatchObject({ status: 503, code: 'UPSTREAM_UNAVAILABLE' });
    expect(hits).toBe(3); srv.closeAllConnections(); srv.close();
  });
  it('retries 5xx but never retries a 422 validation answer', async () => {
    let n = 0; const srv = createServer((_q, s) => { n++; s.writeHead(n < 3 ? 500 : 200, { 'content-type': 'application/json' }); s.end('{"ok":true}'); }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    expect(await createFinanceClient({ baseUrl: `http://127.0.0.1:${(srv.address() as any).port}`, retries: 3 }).call('/x', {})).toEqual({ ok: true }); expect(n).toBe(3); srv.close();
    let m = 0; const s2 = createServer((_q, s) => { m++; s.writeHead(422, { 'content-type': 'application/json' }); s.end('{"error":{"details":[]}}'); }); await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    await expect(createFinanceClient({ baseUrl: `http://127.0.0.1:${(s2.address() as any).port}`, retries: 3 }).call('/x', {})).rejects.toMatchObject({ status: 422 }); expect(m).toBe(1); s2.close();
  });
  it('rejects a wrong service token (contract)', async () => {
    await expect(createFinanceClient({ baseUrl: `http://127.0.0.1:${PORT}`, token: 'bad', retries: 0 }).call('/v1/tax/calculate', { lines: [{ qty: '1', unit_price: '1' }] })).rejects.toMatchObject({ status: 502 });
  });
});

describe('periods, general ledger, reports', () => {
  it('period close: blocks posting, audited; reopen needs a reason', async () => {
    const periods = (await request(app).get('/api/v1/finance/periods').set(as('fin'))).body.data;
    const nov = periods.find((p: any) => p.name === '2026-11'); const dec = periods.find((p: any) => p.name === '2026-12');
    expect((await request(app).post(`/api/v1/finance/periods/${nov.id}/close`).set(as('proc'))).status).toBe(403);
    expect((await request(app).post(`/api/v1/finance/periods/${dec.id}/close`).set(as('fin'))).status).toBe(200);
    expect((await request(app).post(`/api/v1/finance/periods/${dec.id}/close`).set(as('fin'))).status).toBe(409);
    const blocked = await je('fin', { ...good, date: '2026-12-05' }); expect(blocked.status).toBe(422);
    expect((await request(app).post(`/api/v1/finance/periods/${dec.id}/reopen`).set(as('fin')).send({ reason: 'short' })).status).toBe(422);
    expect((await request(app).post(`/api/v1/finance/periods/${dec.id}/reopen`).set(as('fin')).send({ reason: 'late supplier credit note' })).status).toBe(200);
    expect((await je('fin', { ...good, date: '2026-12-05' })).status).toBe(201);
    await env.pool.query("INSERT INTO finance.journal_entries (org_id,entry_date,description) VALUES ($1,'2026-12-06','draft left open')", [env.s.org]);
    expect((await request(app).post(`/api/v1/finance/periods/${dec.id}/close`).set(as('fin'))).body.error.code).toBe('OPEN_DRAFTS');
    const a = (await env.pool.query("SELECT action FROM platform.audit_logs WHERE entity='period' ORDER BY id")).rows.map((r) => r.action);
    expect(a).toEqual(['period.close', 'period.reopen']);
  });
  it('general ledger has a running balance that ends at the account balance', async () => {
    const gl = await request(app).get('/api/v1/finance/general-ledger?account=1200').set(as('fin'));
    const last = gl.body.data[gl.body.data.length - 1];
    const bal = (await env.pool.query("SELECT balance::text b FROM finance.account_balances WHERE code='1200'")).rows[0].b;
    expect(Number(last.running_balance)).toBe(Number(bal)); expect(last.source_type).toBe('goods_receipt');
    expect((await request(app).get('/api/v1/finance/general-ledger?account=nope').set(as('fin'))).status).toBe(404);
  });
  it('reports come from the finance-service, are deterministic, and respect scope', async () => {
    const a = await request(app).get('/api/v1/finance/reports/trial-balance?asOf=2026-11-30').set(as('fin'));
    const b = await request(app).get('/api/v1/finance/reports/trial-balance?asOf=2026-11-30').set(as('fin'));
    expect(a.status).toBe(200); expect(a.body.balanced).toBe(true); expect(a.body.checksum).toBe(b.body.checksum);
    const sums = (await env.pool.query("SELECT sum(l.debit)::text d FROM finance.journal_lines l JOIN finance.journal_entries e ON e.id=l.entry_id AND e.status='posted' WHERE e.entry_date <= '2026-11-30'")).rows[0].d;
    expect(Number(a.body.total_debit)).toBe(Number(sums));                                             // service report == database trial balance
    expect((await request(app).get('/api/v1/finance/reports/balance-sheet?asOf=2026-11-30').set(as('fin'))).body.balanced).toBe(true);
    expect((await request(app).get('/api/v1/finance/reports/profit-loss?from=2026-11-01&to=2026-11-30').set(as('fin'))).status).toBe(200);
    expect((await request(app).get('/api/v1/finance/reports/profit-loss').set(as('fin'))).status).toBe(422);
    expect((await request(app).get('/api/v1/finance/reports/nope').set(as('fin'))).status).toBe(422);
    const dept = await request(app).get('/api/v1/finance/reports/trial-balance').set(as('mgr'));       // manager is department-scoped: no branch-wide ledger access
    expect(dept.status).toBe(200); expect(dept.body.rows).toEqual([]);
    expect((await request(app).get('/api/v1/finance/reports/trial-balance').set(as('sales'))).status).toBe(403);
  });
  it('analytics proxy: scope is taken from the token, never from the query', async () => {
    const f = await request(app).get('/api/v1/finance/analytics/inventory?from=2026-11-01&to=2026-11-30&branch_ids=x').set(as('fin'));
    expect(f.status).toBe(200); expect(Number(f.body.totals.stock_value)).toBe(100);
    const m = await request(app).get(`/api/v1/finance/analytics/inventory?from=2026-11-01&to=2026-11-30&branch_ids=${env.s.hq}`).set(as('mgr'));
    expect(m.status).toBe(200); expect(m.body.by_warehouse).toEqual([]);                                                            // department-scoped manager sees no branch aggregates
    expect((await request(app).get('/api/v1/finance/analytics/inventory?from=bad&to=2026-11-30').set(as('fin'))).status).toBe(422);
  });
});

describe('admin: monitor, recovery, audit, metrics', () => {
  it('is admin-only and never exposes password hashes', async () => {
    expect((await request(app).get('/api/v1/admin/overview').set(as('fin'))).status).toBe(403);
    const u = await request(app).get('/api/v1/admin/users').set(as('admin'));
    expect(u.status).toBe(200); expect(JSON.stringify(u.body)).not.toMatch(/password|scrypt/);
    expect(u.body.data.find((x: any) => x.email === 'manager@acme.test').scopes[0].approvalLimit).toBe('10000.0000');
  });
  it('a stuck workflow is visible, resumable by an admin once, and audited; metrics reflect it', async () => {
    const def = p2pWorkflow(env.pool, { async send() { if (exporterFail) throw new Error('down'); } });
    const n = (await env.pool.query("SELECT platform.next_number($1,'PO') n", [env.s.org])).rows[0].n;
    const po = (await env.pool.query(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [env.s.org, n, env.s.vendor, env.s.hq, env.s.opsHq, env.s.whHq, env.s.users.proc])).rows[0].id;
    const line = (await env.pool.query('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,5,10) RETURNING id', [po, env.s.items.widget])).rows[0].id;
    // the app's own exporter and this def's exporter must fail together
    exporterFail = true;
    const w = await startWorkflow(env.pool, def, env.s.org, po, { poId: po, date: '2026-11-10', compensationDate: '2026-11-11', receipt: { lines: [{ poLineId: line, qty: '5' }] },
      invoice: { vendorInvoiceNo: 'ADM-1', lines: [{ poLineId: line, qty: '5', unitPrice: '10' }] }, actors: { receiver: env.s.users.wh, invoicer: env.s.users.proc, payer: env.s.users.fin } }, 'corr-admin');
    expect(await advance(env.pool, w.id, def)).toBe('stuck');
    const list = await request(app).get('/api/v1/admin/workflows?state=stuck').set(as('admin'));
    expect(list.body.data.map((x: any) => x.id)).toContain(w.id);
    const m = await request(app).get('/metrics').set('x-service-token', 'change-me-service-to-service-token');
    expect(m.text).toMatch(/erp_workflows_stuck 1/);
    expect((await request(app).get('/metrics')).status).toBe(401);
    exporterFail = false;
    expect((await request(app).post(`/api/v1/admin/workflows/${w.id}/resume`).set(as('fin'))).status).toBe(403);
    const res = await request(app).post(`/api/v1/admin/workflows/${w.id}/resume`).set(as('admin')); expect(res.body.state).toBe('completed');
    const d = await request(app).get(`/api/v1/admin/workflows/${w.id}`).set(as('admin')); expect(d.body.steps.map((s: any) => s.step)).toEqual(['receive', 'invoice', 'pay', 'export_payment']);
    const audit = await request(app).get('/api/v1/admin/audit-logs?action=workflow.resume').set(as('admin')); expect(audit.body.data[0]).toMatchObject({ entity: 'workflow', actor: 'admin@acme.test' });
    expect((await request(app).get('/metrics').set('x-service-token', 'change-me-service-to-service-token')).text).toMatch(/erp_workflows_stuck 0/);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });
  it('job recovery and user deactivation revoke access', async () => {
    const j = (await env.pool.query("INSERT INTO platform.jobs (queue,payload,status,attempts) VALUES ('x','{}','dead',5) RETURNING id")).rows[0].id;
    expect((await request(app).post(`/api/v1/admin/jobs/${j}/retry`).set(as('admin'))).status).toBe(200);
    expect((await request(app).post(`/api/v1/admin/jobs/${j}/retry`).set(as('admin'))).status).toBe(409);
    expect((await request(app).post('/api/v1/admin/jobs/abc/retry').set(as('admin'))).status).toBe(422);
    const sales = (await env.pool.query("SELECT id FROM platform.users WHERE email='sales@acme.test'")).rows[0].id;
    expect((await request(app).post(`/api/v1/admin/users/${sales}/active`).set(as('admin')).send({ active: false })).status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me').set(as('sales'))).status).toBe(401);
    const self = (await env.pool.query("SELECT id FROM platform.users WHERE email='admin@acme.test'")).rows[0].id;
    expect((await request(app).post(`/api/v1/admin/users/${self}/active`).set(as('admin')).send({ active: false })).status).toBe(409);
  });
});
