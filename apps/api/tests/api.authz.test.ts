import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { signJwt } from '../src/auth/security';
import { DEMO_PASSWORD, hashPassword } from '../src/db/seed';
import { assertInvariants, freshDb } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>;
let app: ReturnType<typeof createApp>;
const tok: Record<string, string> = {};
const login = async (email: string, password = DEMO_PASSWORD) => request(app).post('/api/v1/auth/login').send({ email, password });
const as = (who: string) => ({ Authorization: `Bearer ${tok[who]}` });

beforeAll(async () => {
  env = await freshDb('enterprisex_test_api'); app = createApp(env.pool);
  // extra synthetic users: west-only procurement officer
  const { s, pool } = env;
  const w = (await pool.query("INSERT INTO platform.users (org_id,email,full_name,password_hash) VALUES ($1,'west@acme.test','West Proc',$2) RETURNING id", [s.org, hashPassword(DEMO_PASSWORD)])).rows[0].id;
  await pool.query("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id) VALUES ($1,'procurement_officer',$2,$3)", [w, s.west, s.opsWest]);
  for (const [k, e] of Object.entries({ proc: 'proc@acme.test', wh: 'warehouse@acme.test', sales: 'sales@acme.test', fin: 'finance@acme.test', mgr: 'manager@acme.test', dir: 'director@acme.test', admin: 'admin@acme.test', west: 'west@acme.test' })) {
    const r = await login(e); expect(r.status).toBe(200); tok[k] = r.body.accessToken;
  }
});
afterAll(async () => { await env?.pool.end(); });

const poBody = (qty = '10', price = '100') => ({ vendorId: env.s.vendor, branchId: env.s.hq, departmentId: env.s.opsHq, warehouseId: env.s.whHq,
  lines: [{ itemId: env.s.items.widget, qty, unitPrice: price, taxCodeId: env.s.tax }] });
async function submittedPo(qty: string, price: string, who = 'proc') {
  const po = await request(app).post('/api/v1/procurement/purchase-orders').set(as(who)).send(poBody(qty, price));
  expect(po.status).toBe(201);
  const sub = await request(app).post(`/api/v1/procurement/purchase-orders/${po.body.id}/submit`).set(as(who));
  expect(sub.status).toBe(200);
  return { poId: po.body.id as string, approvalId: sub.body.approvalId as string, total: sub.body.total as string };
}
const decide = (who: string, id: string, decision = 'approved') => request(app).post(`/api/v1/procurement/approvals/${id}/decide`).set(as(who)).send({ decision });

describe('authentication', () => {
  it('rejects missing, malformed, tampered and expired tokens', async () => {
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer abc.def.ghi')).status).toBe(401);
    const tampered = tok.proc.slice(0, -3) + 'AAA';
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${tampered}`)).status).toBe(401);
    const expired = signJwt({ sub: env.s.users.proc }, undefined, -10);
    const r = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`);
    expect(r.status).toBe(401); expect(r.body.error.code).toBe('TOKEN_EXPIRED');
  });
  it('wrong password gives a generic error and locks after 5 failures', async () => {
    const a = await login('sales@acme.test', 'nope'); expect(a.status).toBe(401); expect(a.body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await login('ghost@acme.test', 'nope')).body.error.message).toBe(a.body.error.message);   // no user enumeration
    for (let i = 0; i < 4; i++) await login('sales@acme.test', 'nope');
    expect((await login('sales@acme.test')).status).toBe(429);                                         // locked even with the right password
  });
  it('refresh rotates tokens; reusing a rotated token revokes the family', async () => {
    const l = await login('admin@acme.test'); const cookie1 = (l.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    expect((l.headers['set-cookie'] as unknown as string[])[0]).toMatch(/HttpOnly.*Path=\/api\/v1\/auth/);
    const r1 = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie1); expect(r1.status).toBe(200);
    const cookie2 = (r1.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie1)).status).toBe(401);   // reuse → theft assumed
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie2)).status).toBe(401);   // family revoked
  });
  it('deactivated users lose access immediately even with a valid token', async () => {
    await env.pool.query("UPDATE platform.users SET active=false WHERE email='admin@acme.test'");
    expect((await request(app).get('/api/v1/auth/me').set(as('admin'))).status).toBe(401);
  });
  it('/me exposes permissions and approval limits', async () => {
    const r = await request(app).get('/api/v1/auth/me').set(as('mgr'));
    expect(r.body.permissions).toContain('approvals:decide'); expect(r.body.scopes[0].approvalLimit).toBe('10000.0000');
  });
});

describe('input validation and error format', () => {
  it('rejects floats/negatives/bad ids with 422 and a request id; hides internals', async () => {
    const b = poBody(); (b.lines[0] as { qty: unknown }).qty = 5.5;           // JSON number, not a decimal string
    const r = await request(app).post('/api/v1/procurement/purchase-orders').set(as('proc')).send(b);
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('VALIDATION'); expect(r.body.error.requestId).toBeTruthy();
    expect(JSON.stringify(r.body)).not.toMatch(/stack|select |postgres/i);
    const neg = poBody('-1'); expect((await request(app).post('/api/v1/procurement/purchase-orders').set(as('proc')).send(neg)).status).toBe(422);
    expect((await request(app).get('/api/v1/procurement/purchase-orders/not-a-uuid').set(as('proc'))).status).toBe(422);
    const bad = await request(app).post('/api/v1/procurement/purchase-orders').set(as('proc')).set('Content-Type', 'application/json').send('{bad');
    expect(bad.status).toBe(400);
    expect((await request(app).get('/nope')).status).toBe(404);
  });
  it('echoes a supplied request id', async () => {
    const r = await request(app).get('/health').set('x-request-id', 'trace-12345678'); expect(r.headers['x-request-id']).toBe('trace-12345678');
  });
});

describe('authorization: scope, module, forged fields', () => {
  it('module access: sales user cannot create POs or see the trial balance', async () => {
    await env.pool.query("UPDATE platform.users SET failed_logins=0, locked_until=NULL"); tok.sales = (await login('sales@acme.test')).body.accessToken;
    expect((await request(app).post('/api/v1/procurement/purchase-orders').set(as('sales')).send(poBody())).status).toBe(403);
    expect((await request(app).get('/api/v1/finance/trial-balance').set(as('sales'))).status).toBe(403);
    expect((await request(app).get('/api/v1/finance/trial-balance').set(as('fin'))).status).toBe(200);
  });
  it('forged branch/department: west officer cannot create HQ documents; HQ officer cannot create West documents', async () => {
    expect((await request(app).post('/api/v1/procurement/purchase-orders').set(as('west')).send(poBody())).status).toBe(403);
    const forged = { ...poBody(), branchId: env.s.west, departmentId: env.s.opsWest, warehouseId: env.s.whWest };
    expect((await request(app).post('/api/v1/procurement/purchase-orders').set(as('proc')).send(forged)).status).toBe(403);
    const inconsistent = { ...poBody(), warehouseId: env.s.whWest };            // HQ branch + West warehouse
    expect((await request(app).post('/api/v1/procurement/purchase-orders').set(as('proc')).send(inconsistent)).status).toBe(422);
  });
  it('no scope leaks through list or detail: west officer sees nothing from HQ', async () => {
    const { poId } = await submittedPo('1', '10');
    const list = await request(app).get('/api/v1/procurement/purchase-orders').set(as('west'));
    expect(list.status).toBe(200); expect(list.body.data.find((p: { id: string }) => p.id === poId)).toBeUndefined();
    expect((await request(app).get(`/api/v1/procurement/purchase-orders/${poId}`).set(as('west'))).status).toBe(404);   // same as missing
    const mine = await request(app).get('/api/v1/procurement/purchase-orders').set(as('proc'));
    expect(mine.body.data.some((p: { id: string }) => p.id === poId)).toBe(true);
    const sales = await request(app).get('/api/v1/procurement/purchase-orders').set(as('sales')); expect(sales.body.data).toEqual([]);
  });
  it('pagination caps limits', async () => {
    const r = await request(app).get('/api/v1/procurement/purchase-orders?limit=100000&page=-4').set(as('proc'));
    expect(r.body.page.limit).toBe(100); expect(r.body.page.offset).toBe(0);
  });
});

describe('approvals: limits, self-approval, SoD, concurrency', () => {
  it('manager approves within limit; above limit is refused and escalates to the director', async () => {
    const small = await submittedPo('10', '100');                       // 1,100 incl. tax
    expect(small.total).toBe('1100.0000');
    expect((await decide('proc', small.approvalId)).status).toBe(403);   // submitter has no approval permission
    expect((await decide('mgr', small.approvalId)).status).toBe(200);
    expect((await decide('mgr', small.approvalId)).status).toBe(409);    // already decided
    const big = await submittedPo('1000', '100');                       // 110,000
    const over = await decide('mgr', big.approvalId); expect(over.status).toBe(403); expect(over.body.error.code).toBe('APPROVAL_LIMIT_EXCEEDED');
    expect((await decide('dir', big.approvalId)).status).toBe(200);
    const st = await env.pool.query('SELECT status FROM procurement.purchase_orders WHERE id=$1', [big.poId]); expect(st.rows[0].status).toBe('approved');
  });
  it('self-approval and creator-approval are blocked server-side (and by a DB check)', async () => {
    await env.pool.query("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id) VALUES ($1,'procurement_officer',$2,$3)", [env.s.users.mgr, env.s.hq, env.s.opsHq]);
    const own = await submittedPo('1', '10', 'mgr');                      // manager creates + submits
    const r = await decide('mgr', own.approvalId); expect(r.status).toBe(403); expect(r.body.error.code).toBe('SELF_APPROVAL');
    await expect(env.pool.query("UPDATE platform.approval_requests SET status='approved', decided_by=requested_by WHERE id=$1", [own.approvalId])).rejects.toThrow(/check/);
    const other = await submittedPo('1', '10', 'proc');
    await env.pool.query('UPDATE procurement.purchase_orders SET created_by=$2 WHERE id=$1', [other.poId, env.s.users.mgr]);   // simulate creator = approver
    const sod = await decide('mgr', other.approvalId); expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
  });
  it('concurrent approvals of the same document: exactly one decision wins', async () => {
    const p = await submittedPo('1', '10');
    const rs = await Promise.all([decide('mgr', p.approvalId), decide('dir', p.approvalId), decide('mgr', p.approvalId, 'rejected')]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
  });
  it('approval inbox is scope-filtered', async () => {
    await submittedPo('1', '10');
    expect((await request(app).get('/api/v1/procurement/approvals').set(as('mgr'))).body.data.length).toBeGreaterThan(0);
    expect((await request(app).get('/api/v1/procurement/approvals').set(as('west'))).body.data).toEqual([]);
  });
});

describe('purchase-to-pay over HTTP', () => {
  let po: { poId: string; approvalId: string }; let lineId: string; let invoiceId: string;
  it('draft PO cannot be received; approved PO can, by the right warehouse only', async () => {
    po = await submittedPo('100', '10');
    const detail = await request(app).get(`/api/v1/procurement/purchase-orders/${po.poId}`).set(as('proc')); lineId = detail.body.lines[0].id;
    const body = { date: '2026-11-15', lines: [{ poLineId: lineId, qty: '100' }] };
    const early = await request(app).post(`/api/v1/procurement/purchase-orders/${po.poId}/receipts`).set(as('wh')).send(body);
    expect(early.status).toBe(409); expect(early.body.error.code).toBe('INVALID_STATE');
    await decide('mgr', po.approvalId);
    expect((await request(app).post(`/api/v1/procurement/purchase-orders/${po.poId}/receipts`).set(as('proc')).send(body)).status).toBe(404);   // no inventory:write
    const ok = await request(app).post(`/api/v1/procurement/purchase-orders/${po.poId}/receipts`).set(as('wh')).set('Idempotency-Key', 'rcpt-key-0001').send(body);
    expect(ok.status).toBe(201);
    const again = await request(app).post(`/api/v1/procurement/purchase-orders/${po.poId}/receipts`).set(as('wh')).set('Idempotency-Key', 'rcpt-key-0001').send(body);
    expect(again.status).toBe(200); expect(again.body.receiptId).toBe(ok.body.receiptId);
  });
  it('invoice (procurement) → duplicate rejected → payment needs finance and respects SoD', async () => {
    const body = { poId: po.poId, vendorInvoiceNo: 'HTTP-INV-1', invoiceDate: '2026-11-16', lines: [{ poLineId: lineId, qty: '100', unitPrice: '10' }] };
    const inv = await request(app).post('/api/v1/procurement/vendor-invoices').set(as('proc')).send(body);
    expect(inv.status).toBe(201); invoiceId = inv.body.invoiceId;
    const dup = await request(app).post('/api/v1/procurement/vendor-invoices').set(as('proc')).send(body);
    expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE_INVOICE');
    const payBody = { vendorId: env.s.vendor, date: '2026-11-20', allocations: [{ invoiceId, amount: '1100' }] };
    expect((await request(app).post('/api/v1/procurement/vendor-payments').set(as('proc')).send(payBody)).status).toBe(403);   // no procurement:pay
    const over = await request(app).post('/api/v1/procurement/vendor-payments').set(as('fin')).send({ ...payBody, allocations: [{ invoiceId, amount: '1100.01' }] });
    expect(over.status).toBe(422);
    // SoD: a finance user who also created the invoice may not pay it
    await env.pool.query('UPDATE procurement.vendor_invoices SET created_by=$2 WHERE id=$1', [invoiceId, env.s.users.fin]);
    const sod = await request(app).post('/api/v1/procurement/vendor-payments').set(as('fin')).send(payBody);
    expect(sod.status).toBe(403); expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await env.pool.query('UPDATE procurement.vendor_invoices SET created_by=$2 WHERE id=$1', [invoiceId, env.s.users.proc]);
    const paid = await request(app).post('/api/v1/procurement/vendor-payments').set(as('fin')).set('Idempotency-Key', 'pay-key-0001').send(payBody);
    expect(paid.status).toBe(201);
    expect((await request(app).post('/api/v1/procurement/vendor-payments').set(as('fin')).set('Idempotency-Key', 'pay-key-0001').send(payBody)).status).toBe(200);
  });
  it('vendor payment and invoice lists expose names and match details to authorized users only', async () => {
    const vp = await request(app).get('/api/v1/procurement/vendor-payments').set(as('fin'));
    expect(vp.status).toBe(200); expect(vp.body.data[0]).toMatchObject({ vendor: expect.any(String), amount: '1100.0000' });
    expect((await request(app).get('/api/v1/procurement/vendor-payments').set(as('sales'))).status).toBe(403);
    const vi = await request(app).get('/api/v1/procurement/vendor-invoices').set(as('fin'));
    expect(vi.body.data[0]).toMatchObject({ vendor: expect.any(String), po_number: expect.stringMatching(/^PO-/) }); expect(vi.body.data[0].match.exceptions).toEqual([]);
    expect(JSON.stringify(vi.body)).not.toMatch(/bank_account/);
  });
  it('trial balance balances and cross-module invariants hold after the whole flow', async () => {
    const tb = await request(app).get('/api/v1/finance/trial-balance').set(as('fin'));
    expect(tb.body.totals.balanced).toBe(true);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
    const audit = await env.pool.query("SELECT count(*)::int n FROM platform.audit_logs WHERE action IN ('goods_receipt.post','vendor_invoice.post','vendor_payment.post','approval.approved')");
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(4);
  });
});

describe('warehouse-scoped users can read what their scope covers (regression: detail view must agree with list view)', () => {
  it('warehouse operator sees the PO list AND detail for their warehouse, and nothing for other warehouses', async () => {
    const mine = (await request(app).get('/api/v1/procurement/purchase-orders').set(as('wh'))).body.data;
    expect(mine.length).toBeGreaterThan(0);
    for (const po of mine) expect((await request(app).get(`/api/v1/procurement/purchase-orders/${po.id}`).set(as('wh'))).status).toBe(200);   // list and detail agree
    await env.pool.query("INSERT INTO platform.users (org_id,email,full_name,password_hash) VALUES ($1,'wh-west@acme.test','West WH', (SELECT password_hash FROM platform.users WHERE email='warehouse@acme.test'))", [env.s.org]);
    const u = (await env.pool.query("SELECT id FROM platform.users WHERE email='wh-west@acme.test'")).rows[0].id;
    await env.pool.query("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,warehouse_id) VALUES ($1,'warehouse_operator',$2,$3)", [u, env.s.west, env.s.whWest]);
    const t = (await request(app).post('/api/v1/auth/login').send({ email: 'wh-west@acme.test', password: DEMO_PASSWORD })).body.accessToken;
    expect((await request(app).get('/api/v1/procurement/purchase-orders').set('Authorization', `Bearer ${t}`)).body.data).toEqual([]);
    expect((await request(app).get(`/api/v1/procurement/purchase-orders/${mine[0].id}`).set('Authorization', `Bearer ${t}`)).status).toBe(404);
  });
});

describe('lookups', () => {
  it('requires authentication and returns org reference data without sensitive fields', async () => {
    expect((await request(app).get('/api/v1/lookups')).status).toBe(401);
    const r = await request(app).get('/api/v1/lookups').set(as('proc'));
    expect(r.status).toBe(200); expect(r.body.branches.length).toBe(2); expect(r.body.items[0]).toHaveProperty('sku'); expect(r.body.taxCodes[0].rate).toBe('10.0000');
    expect(JSON.stringify(r.body)).not.toMatch(/password|budget|credit_limit/);
  });
});

describe('health', () => {
  it('liveness and readiness', async () => {
    expect((await request(app).get('/health')).body.status).toBe('ok');
    expect((await request(app).get('/ready')).body.db).toBe('up');
  });
});
