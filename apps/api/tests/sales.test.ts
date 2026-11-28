import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { DEMO_PASSWORD } from '../src/db/seed';
import { assertInvariants, freshDb, stockUp } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>; let app: ReturnType<typeof createApp>;
const tok: Record<string, string> = {};
const as = (w: string) => ({ Authorization: `Bearer ${tok[w]}` });
const bal = async (code: string) => Number((await env.pool.query('SELECT balance::text b FROM finance.account_balances WHERE org_id=$1 AND code=$2', [env.s.org, code])).rows[0].b);

beforeAll(async () => {
  env = await freshDb('enterprisex_test_sales'); app = createApp(env.pool);
  for (const [k, e] of Object.entries({ sales: 'sales@acme.test', wh: 'warehouse@acme.test', fin: 'finance@acme.test', proc: 'proc@acme.test' }))
    tok[k] = (await request(app).post('/api/v1/auth/login').send({ email: e, password: DEMO_PASSWORD })).body.accessToken;
  await stockUp(env, '100', '10');                                        // 100 widgets @ 10 = 1000
});
afterAll(async () => { await env?.pool.end(); });

const so = async (qty: string, price = '20') => {
  const r = await request(app).post('/api/v1/sales/orders').set(as('sales')).send({ customerId: env.s.customer, branchId: env.s.hq, departmentId: env.s.salesHq, warehouseId: env.s.whHq,
    lines: [{ itemId: env.s.items.widget, qty, unitPrice: price, taxCodeId: env.s.tax }] });
  expect(r.status).toBe(201);
  const d = await request(app).get(`/api/v1/sales/orders/${r.body.id}`).set(as('sales'));
  return { id: r.body.id as string, line: d.body.lines[0].id as string };
};

describe('order-to-cash', () => {
  it('reserve → ship (COGS at weighted average) → invoice → receipt keeps every ledger consistent', async () => {
    const o = await so('10');
    expect((await request(app).post(`/api/v1/sales/orders/${o.id}/confirm`).set(as('sales'))).status).toBe(200);
    const lv = await request(app).get('/api/v1/inventory/stock-levels').set(as('sales'));
    expect(lv.body.data[0]).toMatchObject({ qty: '100.0000', available: '90.0000' });
    const sh = await request(app).post(`/api/v1/sales/orders/${o.id}/shipments`).set(as('wh')).set('Idempotency-Key', 'ship-key-0001').send({ date: '2026-11-18', lines: [{ soLineId: o.line, qty: '10' }] });
    expect(sh.status).toBe(201); expect(sh.body.cost).toBe('100.0000');
    expect((await request(app).post(`/api/v1/sales/orders/${o.id}/shipments`).set(as('wh')).set('Idempotency-Key', 'ship-key-0001').send({ date: '2026-11-18', lines: [{ soLineId: o.line, qty: '10' }] })).status).toBe(200);
    expect(await bal('5000')).toBe(100); expect(await bal('1200')).toBe(900);
    const inv = await request(app).post(`/api/v1/sales/orders/${o.id}/invoices`).set(as('fin')).send({ date: '2026-11-19', lines: [{ soLineId: o.line, qty: '10' }] });
    expect(inv.status).toBe(201); expect(inv.body.total).toBe('220.0000');
    expect(await bal('1100')).toBe(220); expect(await bal('4000')).toBe(-200); expect(await bal('2200')).toBe(-20);
    const rc = (b: object, key?: string) => request(app).post('/api/v1/sales/customer-receipts').set(as('fin')).set('Idempotency-Key', key ?? 'rcpt-key-00000001').send(b);
    const body = { customerId: env.s.customer, date: '2026-11-25', allocations: [{ invoiceId: inv.body.invoiceId, amount: '220' }] };
    expect((await rc({ ...body, allocations: [{ invoiceId: inv.body.invoiceId, amount: '220.01' }] }, 'rcpt-key-00000002')).status).toBe(422);   // overpayment
    expect((await rc(body)).status).toBe(201); expect((await rc(body)).status).toBe(200);                                                     // idempotent
    expect(await bal('1100')).toBe(0);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('overselling is refused, including two orders racing for the same stock', async () => {
    const big = await so('1000');
    const r = await request(app).post(`/api/v1/sales/orders/${big.id}/confirm`).set(as('sales'));
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
    const a = await so('50'), b = await so('50'), c = await so('50');          // 90 on hand free → only one fits
    const rs = await Promise.all([a, b, c].map((x) => request(app).post(`/api/v1/sales/orders/${x.id}/confirm`).set(as('sales'))));
    expect(rs.filter((x) => x.status === 200)).toHaveLength(1);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
    for (const x of [a, b, c]) await request(app).post(`/api/v1/sales/orders/${x.id}/cancel`).set(as('sales'));   // releases reservations
    const lv = await request(app).get('/api/v1/inventory/stock-levels').set(as('sales'));
    expect(lv.body.data[0].available).toBe('90.0000');
  });

  it('partial shipments, over-ship/over-invoice limits, and cancel-after-ship are refused', async () => {
    const o = await so('20'); await request(app).post(`/api/v1/sales/orders/${o.id}/confirm`).set(as('sales'));
    const ship = (qty: string) => request(app).post(`/api/v1/sales/orders/${o.id}/shipments`).set(as('wh')).send({ date: '2026-11-20', lines: [{ soLineId: o.line, qty }] });
    expect((await ship('5')).status).toBe(201);
    expect((await ship('16')).status).toBe(422);                                                    // 21 > 20
    const inv = (qty: string) => request(app).post(`/api/v1/sales/orders/${o.id}/invoices`).set(as('fin')).send({ date: '2026-11-20', lines: [{ soLineId: o.line, qty }] });
    expect((await inv('6')).status).toBe(422);                                                      // invoiced > shipped
    expect((await inv('5')).status).toBe(201);
    expect((await request(app).post(`/api/v1/sales/orders/${o.id}/cancel`).set(as('sales'))).status).toBe(409);
    expect((await ship('15')).status).toBe(201);
    const st = await request(app).get(`/api/v1/sales/orders/${o.id}`).set(as('sales')); expect(st.body.status).toBe('shipped');
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('credit limit blocks invoicing', async () => {
    await env.pool.query('UPDATE sales.customers SET credit_limit=100 WHERE id=$1', [env.s.customer]);
    const o = await so('10'); await request(app).post(`/api/v1/sales/orders/${o.id}/confirm`).set(as('sales'));
    await request(app).post(`/api/v1/sales/orders/${o.id}/shipments`).set(as('wh')).send({ date: '2026-11-21', lines: [{ soLineId: o.line, qty: '10' }] });
    const r = await request(app).post(`/api/v1/sales/orders/${o.id}/invoices`).set(as('fin')).send({ date: '2026-11-21', lines: [{ soLineId: o.line, qty: '10' }] });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('CREDIT_LIMIT_EXCEEDED');
    const left = (await env.pool.query('SELECT invoiced_qty::text q FROM sales.so_lines WHERE id=$1', [o.line])).rows[0].q;
    expect(Number(left)).toBe(0);                                                                   // failed invoice rolled back
    await env.pool.query('UPDATE sales.customers SET credit_limit=100000 WHERE id=$1', [env.s.customer]);
  });

  it('authorization: sales cannot ship or invoice; warehouse op cannot create orders; procurement cannot see orders', async () => {
    const o = await so('1'); await request(app).post(`/api/v1/sales/orders/${o.id}/confirm`).set(as('sales'));
    const body = { date: '2026-11-22', lines: [{ soLineId: o.line, qty: '1' }] };
    expect((await request(app).post(`/api/v1/sales/orders/${o.id}/shipments`).set(as('sales')).send(body)).status).toBe(404);
    expect((await request(app).post(`/api/v1/sales/orders/${o.id}/invoices`).set(as('sales')).send(body)).status).toBe(403);
    expect((await request(app).post('/api/v1/sales/orders').set(as('wh')).send({ customerId: env.s.customer, branchId: env.s.hq, departmentId: env.s.salesHq, warehouseId: env.s.whHq, lines: [{ itemId: env.s.items.widget, qty: '1', unitPrice: '1' }] })).status).toBe(403);
    expect((await request(app).get(`/api/v1/sales/orders/${o.id}`).set(as('proc'))).status).toBe(404);
    expect((await request(app).get('/api/v1/sales/orders').set(as('proc'))).body.data).toEqual([]);
    const forged = await request(app).post('/api/v1/sales/orders').set(as('sales')).send({ customerId: env.s.customer, branchId: env.s.west, departmentId: env.s.opsWest, warehouseId: env.s.whWest, lines: [{ itemId: env.s.items.widget, qty: '1', unitPrice: '1' }] });
    expect(forged.status).toBe(403);
  });

  it('stock ledger lists movements within scope with valuation', async () => {
    const r = await request(app).get('/api/v1/inventory/stock-ledger').set(as('wh'));
    expect(r.status).toBe(200); expect(r.body.data.some((m: { movement_type: string }) => m.movement_type === 'shipment')).toBe(true);
    expect((await request(app).get('/api/v1/inventory/stock-ledger').set(as('fin'))).status).toBe(200);
  });

  it('invoice and receipt lists are scoped and permission-checked', async () => {
    const inv = await request(app).get('/api/v1/sales/invoices').set(as('fin'));
    expect(inv.status).toBe(200); expect(inv.body.data.length).toBeGreaterThan(0); expect(inv.body.data[0]).toMatchObject({ customer: expect.any(String), order_number: expect.stringMatching(/^SO-/) });
    expect((await request(app).get('/api/v1/sales/invoices').set(as('sales'))).status).toBe(200);
    expect((await request(app).get('/api/v1/sales/invoices').set(as('proc'))).status).toBe(403);
    const rc = await request(app).get('/api/v1/sales/customer-receipts').set(as('fin'));
    expect(rc.status).toBe(200); expect(rc.body.data.length).toBeGreaterThan(0); expect(rc.body.data[0].amount).toBe('220.0000');
    expect((await request(app).get('/api/v1/sales/customer-receipts').set(as('proc'))).status).toBe(403);
  });
});
