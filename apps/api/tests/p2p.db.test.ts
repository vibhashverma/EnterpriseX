import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tx, AppError } from '../src/db/pool';
import { receiveGoods, recordVendorInvoice, payVendor, reverseReceipt } from '../src/modules/procurement/service';
import { assertInvariants, freshDb } from './helpers';

let env: Awaited<ReturnType<typeof freshDb>>;
beforeAll(async () => { env = await freshDb('enterprisex_test_p2p'); });
afterAll(async () => { await env?.pool.end(); });

/** Approved PO: qty @ price with VAT10, tolerance pct. */
async function newPo(qty = '100', price = '10', tol = '0') {
  const { s, pool } = env;
  const n = (await pool.query("SELECT platform.next_number($1,'PO') n", [s.org])).rows[0].n;
  const po = (await pool.query(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [s.org, n, s.vendor, s.hq, s.opsHq, s.whHq, s.users.proc])).rows[0].id;
  const line = (await pool.query(`INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price,tax_code_id,tolerance_pct)
    VALUES ($1,1,$2,$3,$4,$5,$6) RETURNING id`, [po, s.items.widget, qty, price, s.tax, tol])).rows[0].id;
  return { po: po as string, line: line as string };
}
const wh = () => env.ctx(env.s.users.wh);
const fin = () => env.ctx(env.s.users.fin);
const recv = (po: string, line: string, qty: string, key?: string, date = '2026-11-10') =>
  tx(env.pool, (c) => receiveGoods(c, wh(), { poId: po, date, lines: [{ poLineId: line, qty }], idempotencyKey: key }));
const inv = (po: string, line: string, no: string, qty: string, price: string) =>
  tx(env.pool, (c) => recordVendorInvoice(c, fin(), { poId: po, vendorInvoiceNo: no, invoiceDate: '2026-11-12', lines: [{ poLineId: line, qty, unitPrice: price }] }));
const pay = (invoiceId: string, amount: string, key?: string) =>
  tx(env.pool, (c) => payVendor(c, fin(), { vendorId: env.s.vendor, date: '2026-11-20', allocations: [{ invoiceId, amount }], idempotencyKey: key }));
const bal = async (code: string) => (await env.pool.query("SELECT balance::text b FROM finance.account_balances WHERE org_id=$1 AND code=$2", [env.s.org, code])).rows[0].b;

describe('purchase-to-pay', () => {
  it('receipt → matched invoice → payment posts consistent journals and stock', async () => {
    const { po, line } = await newPo('100', '10');
    const r = await recv(po, line, '60');
    expect(r).toMatchObject({ total: '600.0000' });
    expect(Number(await bal('1200'))).toBe(600);
    expect(Number(await bal('2100'))).toBe(-600);                     // GRNI credit
    const i = await inv(po, line, 'VINV-1001', '60', '10');
    expect(i).toMatchObject({ status: 'posted', total: '660.0000' });
    expect(Number(await bal('2100'))).toBe(0);                        // GRNI cleared
    expect(Number(await bal('2000'))).toBe(-660);                     // AP
    await pay((i as { invoiceId: string }).invoiceId, '660');
    expect(Number(await bal('2000'))).toBe(0);
    expect(Number(await bal('1000'))).toBe(-660);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('rejects over-receipt beyond tolerance and honours tolerance', async () => {
    const { po, line } = await newPo('10', '5', '10');                // 10% tolerance => up to 11
    await recv(po, line, '6');
    await expect(recv(po, line, '6')).rejects.toMatchObject({ status: 422, code: 'CONSTRAINT_VIOLATION' });   // 12 > 11
    await recv(po, line, '5');                                                                               // 11 allowed
    await expect(recv(po, line, '1')).rejects.toMatchObject({ code: 'INVALID_STATE' });                     // PO fully received
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('parallel receipts on one PO: only what the PO allows is accepted', async () => {
    const { po, line } = await newPo('100', '1');
    const rs = await Promise.allSettled([recv(po, line, '60'), recv(po, line, '60'), recv(po, line, '60')]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const q = (await env.pool.query('SELECT received_qty::text q FROM procurement.po_lines WHERE id=$1', [line])).rows[0].q;
    expect(Number(q)).toBe(60);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('receipt is idempotent per key (sequential and parallel)', async () => {
    const { po, line } = await newPo('100', '1');
    const a = await recv(po, line, '10', 'key-A'); const b = await recv(po, line, '10', 'key-A');
    expect(b.replayed).toBe(true); expect(b.receiptId).toBe(a.receiptId);
    const rs = await Promise.all([recv(po, line, '5', 'key-B'), recv(po, line, '5', 'key-B')]);
    expect(rs[0].receiptId).toBe(rs[1].receiptId);
    const n = (await env.pool.query('SELECT received_qty::text q FROM procurement.po_lines WHERE id=$1', [line])).rows[0].q;
    expect(Number(n)).toBe(15);
  });

  it('journal failure during receipt rolls back receipt, stock and quantities (closed period)', async () => {
    const { po, line } = await newPo('50', '2');
    const before = await assertInvariants(env.pool, env.s.org);
    await expect(recv(po, line, '5', undefined, '2026-10-15')).rejects.toMatchObject({ code: 'RULE_VIOLATION' });
    const r = (await env.pool.query('SELECT received_qty::text q FROM procurement.po_lines WHERE id=$1', [line])).rows[0].q;
    expect(Number(r)).toBe(0);
    expect((await env.pool.query('SELECT count(*)::int n FROM procurement.goods_receipts WHERE po_id=$1', [po])).rows[0].n).toBe(0);
    expect(before).toEqual([]); expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('duplicate vendor invoice rejected sequentially and in parallel', async () => {
    const { po, line } = await newPo('100', '10');
    await recv(po, line, '100');
    const first = await inv(po, line, 'DUP-1', '10', '10');
    expect(first.status).toBe('posted');
    await expect(inv(po, line, 'DUP-1', '10', '10')).rejects.toMatchObject({ code: 'DUPLICATE_INVOICE' });
    const rs = await Promise.allSettled([inv(po, line, 'DUP-2', '10', '10'), inv(po, line, 'DUP-2', '10', '10')]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const inv2 = (await env.pool.query("SELECT count(*)::int n FROM procurement.vendor_invoices WHERE vendor_invoice_no='DUP-2'")).rows[0].n;
    expect(inv2).toBe(1);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('three-way match exceptions: price out of tolerance / quantity not received → no journal', async () => {
    const { po, line } = await newPo('100', '10', '1');
    await recv(po, line, '10');
    const jBefore = (await env.pool.query('SELECT count(*)::int n FROM finance.journal_entries')).rows[0].n;
    const qtyEx = await inv(po, line, 'EXC-QTY', '20', '10');
    expect(qtyEx).toMatchObject({ status: 'match_exception' });
    const priceEx = await inv(po, line, 'EXC-PRC', '10', '11');
    expect(priceEx).toMatchObject({ status: 'match_exception' });
    expect((await env.pool.query('SELECT count(*)::int n FROM finance.journal_entries')).rows[0].n).toBe(jBefore);
    const inq = (await env.pool.query('SELECT invoiced_qty::text q FROM procurement.po_lines WHERE id=$1', [line])).rows[0].q;
    expect(Number(inq)).toBe(0);
    await expect(pay((qtyEx as { invoiceId: string }).invoiceId, '1')).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('small price variance within tolerance posts PPV and stays balanced', async () => {
    const { po, line } = await newPo('100', '10', '5');
    await recv(po, line, '10');
    const i = await inv(po, line, 'PPV-1', '10', '10.4');             // +0.4 * 10 = 4.00 variance
    expect(i.status).toBe('posted');
    expect(Number(await bal('5100'))).toBeGreaterThanOrEqual(4);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('parallel payments cannot exceed the invoice balance; payment idempotent by key', async () => {
    const { po, line } = await newPo('100', '10');
    await recv(po, line, '100');
    const i = (await inv(po, line, 'PAY-1', '100', '10')) as { invoiceId: string };   // total 1100
    const rs = await Promise.allSettled([pay(i.invoiceId, '700'), pay(i.invoiceId, '700')]);
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row = (await env.pool.query('SELECT amount_paid::text p, status FROM procurement.vendor_invoices WHERE id=$1', [i.invoiceId])).rows[0];
    expect(Number(row.p)).toBe(700); expect(row.status).toBe('partially_paid');
    const a = await pay(i.invoiceId, '400', 'pk-1'); const b = await pay(i.invoiceId, '400', 'pk-1');
    expect(b.replayed).toBe(true); expect(b.paymentId).toBe(a.paymentId);
    expect((await env.pool.query('SELECT status FROM procurement.vendor_invoices WHERE id=$1', [i.invoiceId])).rows[0].status).toBe('paid');
    await expect(pay(i.invoiceId, '0.01')).rejects.toBeInstanceOf(AppError);
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('compensation: reversing a receipt restores stock/GL; blocked once invoiced', async () => {
    const a = await newPo('10', '3'); const r = await recv(a.po, a.line, '10');
    await tx(env.pool, (c) => reverseReceipt(c, wh(), r.receiptId, '2026-11-11', 'wrong goods'));
    expect((await env.pool.query('SELECT status FROM procurement.goods_receipts WHERE id=$1', [r.receiptId])).rows[0].status).toBe('reversed');
    expect((await env.pool.query('SELECT status FROM procurement.purchase_orders WHERE id=$1', [a.po])).rows[0].status).toBe('approved');
    await expect(tx(env.pool, (c) => reverseReceipt(c, wh(), r.receiptId, '2026-11-11', 'again'))).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
    const b = await newPo('10', '3'); const rb = await recv(b.po, b.line, '10'); await inv(b.po, b.line, 'COMP-1', '10', '3');
    await expect(tx(env.pool, (c) => reverseReceipt(c, wh(), rb.receiptId, '2026-11-11', 'x'))).rejects.toMatchObject({ code: 'CONSTRAINT_VIOLATION' });
    expect((await env.pool.query('SELECT status FROM procurement.goods_receipts WHERE id=$1', [rb.receiptId])).rows[0].status).toBe('posted');
    expect(await assertInvariants(env.pool, env.s.org)).toEqual([]);
  });

  it('posted documents cannot be edited or deleted directly (API-bypass attempts)', async () => {
    const { po, line } = await newPo('10', '3'); const r = await recv(po, line, '10');
    const i = (await inv(po, line, 'IMM-1', '10', '3')) as { invoiceId: string };
    const p = env.pool;
    await expect(p.query('DELETE FROM procurement.goods_receipts WHERE id=$1', [r.receiptId])).rejects.toThrow(/cannot be deleted/);
    await expect(p.query('UPDATE procurement.vendor_invoices SET total=1 WHERE id=$1', [i.invoiceId])).rejects.toThrow(/immutable/);
    await expect(p.query('DELETE FROM inventory.stock_movements')).rejects.toThrow(/not allowed/);
    await expect(p.query('UPDATE inventory.stock_balances SET qty=999')).rejects.toThrow(/maintained by the stock ledger/);
  });
});

describe('inventory valuation (moving weighted average)', () => {
  it('issues at weighted average cost; negative stock refused; empties without residue', async () => {
    const { s, pool } = env;
    const item = (await pool.query("INSERT INTO inventory.items (org_id,sku,name,uom) VALUES ($1,'WAC-1','WAC test','EA') RETURNING id", [s.org])).rows[0].id;
    const mv = (qty: string, cost = '0', type = 'receipt') => pool.query(
      `INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,source_type,source_id,source_line_id)
       VALUES ($1,$2,$3,$4,$5,$6,'test',gen_random_uuid(),gen_random_uuid()) RETURNING value::text v, unit_cost::text c`, [s.org, item, s.whWest, type, qty, cost]);
    await mv('10', '10'); await mv('10', '20');                      // avg 15
    const out = (await mv('-5', '0', 'adjustment')).rows[0];
    expect(Number(out.v)).toBe(-75); expect(Number(out.c)).toBe(15);
    await expect(mv('-100', '0', 'adjustment')).rejects.toThrow(/insufficient stock/);
    await mv('-15', '0', 'adjustment');
    const b = (await pool.query('SELECT qty::text q, value::text v FROM inventory.stock_balances WHERE item_id=$1', [item])).rows[0];
    expect(Number(b.q)).toBe(0); expect(Number(b.v)).toBe(0);
  });
  it('parallel issues on one item never oversell', async () => {
    const { s, pool } = env;
    const item = (await pool.query("INSERT INTO inventory.items (org_id,sku,name,uom) VALUES ($1,'WAC-2','par','EA') RETURNING id", [s.org])).rows[0].id;
    const mv = (qty: string, cost = '5') => pool.query(
      `INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,source_type,source_id,source_line_id)
       VALUES ($1,$2,$3,$4,$5,$6,'test',gen_random_uuid(),gen_random_uuid())`, [s.org, item, s.whWest, Number(qty) > 0 ? 'receipt' : 'adjustment', qty, cost]);
    await mv('10');
    const rs = await Promise.allSettled(Array.from({ length: 5 }, () => mv('-4')));
    expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(2);   // 10 → 2 issues of 4 only
    const b = (await pool.query('SELECT qty::text q FROM inventory.stock_balances WHERE item_id=$1', [item])).rows[0].q;
    expect(Number(b)).toBe(2);
  });
});
