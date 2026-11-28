import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { DEMO_PASSWORD, hashPassword } from '../src/db/seed';
import { assertInvariants, freshDb } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>; let app: ReturnType<typeof createApp>;
const tok: Record<string, string> = {}; const as = (w: string) => ({ Authorization: `Bearer ${tok[w]}` });
const q = async (sql: string, p: unknown[] = []) => (await env.pool.query(sql, p)).rows;

beforeAll(async () => {
  env = await freshDb('enterprisex_test_req'); app = createApp(env.pool);
  const w = (await q("INSERT INTO platform.users (org_id,email,full_name,password_hash) VALUES ($1,'west@acme.test','West Proc',$2) RETURNING id", [env.s.org, hashPassword(DEMO_PASSWORD)]))[0].id;
  await q("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id) VALUES ($1,'procurement_officer',$2,$3)", [w, env.s.west, env.s.opsWest]);
  for (const [k, e] of Object.entries({ proc: 'proc@acme.test', mgr: 'manager@acme.test', dir: 'director@acme.test', sales: 'sales@acme.test', west: 'west@acme.test', fin: 'finance@acme.test' }))
    tok[k] = (await request(app).post('/api/v1/auth/login').send({ email: e, password: DEMO_PASSWORD })).body.accessToken;
}, 60000);
afterAll(async () => { await env?.pool.end(); });

const body = (qty = '100', price = '10', dept = env?.s.opsHq) => ({ departmentId: dept, lines: [{ itemId: env.s.items.widget, qty, estUnitPrice: price }] });
const create = (who: string, b: object) => request(app).post('/api/v1/procurement/requisitions').set(as(who)).send(b);
async function submitted(qty: string, price: string, who = 'proc') {
  const c = await create(who, body(qty, price)); expect(c.status).toBe(201);
  const s = await request(app).post(`/api/v1/procurement/requisitions/${c.body.id}/submit`).set(as(who)); expect(s.status).toBe(200);
  return { id: c.body.id as string, number: c.body.number as string, approvalId: s.body.approvalId as string, total: s.body.total as string };
}
const decide = (who: string, id: string, decision = 'approved') => request(app).post(`/api/v1/procurement/approvals/${id}/decide`).set(as(who)).send({ decision });
const convert = (who: string, id: string, b: object = { vendorId: env.s.vendor, branchId: env.s.hq, warehouseId: env.s.whHq }) => request(app).post(`/api/v1/procurement/requisitions/${id}/convert`).set(as(who)).send(b);

describe('purchase requisitions', () => {
  it('lifecycle: create → submit (total computed on the server) → approve within limit → convert to a draft PO', async () => {
    const c = await create('proc', body('100', '10')); expect(c.status).toBe(201); expect(c.body).toMatchObject({ number: expect.stringMatching(/^PR-/), status: 'draft' });
    const d = await request(app).get(`/api/v1/procurement/requisitions/${c.body.id}`).set(as('proc')); expect(d.body.total).toBe('1000.0000'); expect(d.body.lines[0]).toMatchObject({ sku: 'WID-001', qty: '100.0000' });
    expect((await convert('proc', c.body.id)).status).toBe(409);                                              // not approved yet
    const s = await request(app).post(`/api/v1/procurement/requisitions/${c.body.id}/submit`).set(as('proc')); expect(s.body.total).toBe('1000.0000');
    expect((await request(app).post(`/api/v1/procurement/requisitions/${c.body.id}/submit`).set(as('proc'))).status).toBe(409);   // only drafts
    expect((await decide('proc', s.body.approvalId)).status).toBe(403);                                       // requester has no approval permission
    expect((await decide('mgr', s.body.approvalId)).status).toBe(200);
    expect((await request(app).get(`/api/v1/procurement/requisitions/${c.body.id}`).set(as('proc'))).body.status).toBe('approved');
    const cv = await convert('proc', c.body.id); expect(cv.status).toBe(201); expect(cv.body).toMatchObject({ status: 'draft', number: expect.stringMatching(/^PO-/) });
    const po = (await request(app).get(`/api/v1/procurement/purchase-orders/${cv.body.purchaseOrderId}`).set(as('proc'))).body;
    expect(po.requisition_id).toBe(c.body.id); expect(po.status).toBe('draft'); expect(po.lines[0]).toMatchObject({ qty: '100.0000', unit_price: '10.000000' });
    expect((await convert('proc', c.body.id)).status).toBe(409);                                              // converted once only
    expect((await request(app).get(`/api/v1/procurement/requisitions/${c.body.id}`).set(as('proc'))).body.status).toBe('converted');
    const acts = (await q("SELECT action FROM platform.audit_logs WHERE entity='requisition' ORDER BY id")).map((r) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['requisition.create', 'requisition.submit', 'approval.approved', 'requisition.convert']));
  });

  it('approval limits and escalation apply to requisitions too', async () => {
    const big = await submitted('5000', '10');                                                                // 50,000 > manager limit 10,000
    const over = await decide('mgr', big.approvalId); expect(over.status).toBe(403); expect(over.body.error.code).toBe('APPROVAL_LIMIT_EXCEEDED');
    expect((await decide('dir', big.approvalId)).status).toBe(200);
    expect((await decide('dir', big.approvalId)).status).toBe(409);                                           // already decided
  });

  it('self-approval, creator-approval and concurrent decisions are blocked', async () => {
    await q("INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id) VALUES ($1,'procurement_officer',$2,$3)", [env.s.users.mgr, env.s.hq, env.s.opsHq]);
    tok.mgr = (await request(app).post('/api/v1/auth/login').send({ email: 'manager@acme.test', password: DEMO_PASSWORD })).body.accessToken;
    const own = await submitted('10', '10', 'mgr'); const r = await decide('mgr', own.approvalId); expect(r.status).toBe(403); expect(r.body.error.code).toBe('SELF_APPROVAL');
    const other = await submitted('10', '10'); await q('UPDATE procurement.requisitions SET requested_by=$2 WHERE id=$1', [other.id, env.s.users.mgr]);
    expect((await decide('mgr', other.approvalId)).body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const race = await submitted('10', '10'); const rs = await Promise.all([decide('mgr', race.approvalId), decide('dir', race.approvalId), decide('dir', race.approvalId, 'rejected')]);
    expect(rs.filter((x) => x.status === 200)).toHaveLength(1); expect(rs.filter((x) => x.status === 409)).toHaveLength(2);
  });

  it('a rejected requisition is final and cannot be converted', async () => {
    const x = await submitted('10', '10'); expect((await decide('dir', x.approvalId, 'rejected')).status).toBe(200);
    expect((await request(app).get(`/api/v1/procurement/requisitions/${x.id}`).set(as('proc'))).body.status).toBe('rejected');
    expect((await convert('proc', x.id)).status).toBe(409);
  });

  it('scope: forged department, other-branch reads, approvals inbox, and module permission', async () => {
    expect((await create('proc', body('1', '1', env.s.opsWest))).status).toBe(403);                           // forged department of another branch
    expect((await create('west', body('1', '1', env.s.opsHq))).status).toBe(403);
    expect((await create('sales', body())).status).toBe(403);                                                 // no procurement:write
    const x = await submitted('10', '10');
    expect((await request(app).get(`/api/v1/procurement/requisitions/${x.id}`).set(as('west'))).status).toBe(404);
    expect((await request(app).get('/api/v1/procurement/requisitions').set(as('west'))).body.data).toEqual([]);
    expect((await request(app).get('/api/v1/procurement/requisitions').set(as('proc'))).body.data.some((r: { id: string }) => r.id === x.id)).toBe(true);
    const inbox = (await request(app).get('/api/v1/procurement/approvals').set(as('mgr'))).body.data; expect(inbox.find((a: { doc_number: string }) => a.doc_number === x.number)).toMatchObject({ doc_type: 'requisition' });
    expect((await request(app).get('/api/v1/procurement/approvals').set(as('west'))).body.data).toEqual([]);
    expect((await convert('sales', x.id)).status).toBe(403);
    expect((await convert('proc', x.id, { vendorId: env.s.vendor, branchId: env.s.west, warehouseId: env.s.whWest })).status).toBeGreaterThanOrEqual(409);   // not approved / wrong branch: refused
  });

  it('validation: floats, negatives, empty lines, unknown items and bad ids', async () => {
    for (const bad of [body('1.5e2'), body('-1'), body('0'), body('1', '-5'), { departmentId: env.s.opsHq, lines: [] }, { departmentId: 'x', lines: body().lines }, { departmentId: env.s.opsHq, lines: [{ itemId: '00000000-0000-4000-8000-000000000000', qty: '1', estUnitPrice: '1' }] }]) {
      const r = await create('proc', bad); expect([403, 422]).toContain(r.status); expect(JSON.stringify(r.body)).not.toMatch(/select |stack|postgres/i);
    }
    const f = await create('proc', { ...body(), lines: [{ itemId: env.s.items.widget, qty: 1.5, estUnitPrice: '1' }] }); expect(f.status).toBe(422);   // JSON number rejected
    const conv = await submitted('10', '10'); await decide('dir', conv.approvalId);
    expect((await convert('proc', conv.id, { vendorId: env.s.vendor, branchId: env.s.hq, warehouseId: env.s.whWest })).status).toBe(422);   // warehouse of another branch
    expect((await request(app).get('/api/v1/procurement/requisitions/not-a-uuid').set(as('proc'))).status).toBe(422);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });
});
