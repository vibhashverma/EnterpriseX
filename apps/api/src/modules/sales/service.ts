import { AppError, Db, audit } from '../../db/pool';
import { Ctx, postJournal } from '../finance/posting';

const sum = async (c: Db, a: string, b: string) => (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [a, b])).rows[0].s as string;

async function lockSo(c: Db, ctx: Ctx, soId: string) {
  const so = (await c.query('SELECT * FROM sales.sales_orders WHERE id=$1 AND org_id=$2 FOR UPDATE', [soId, ctx.orgId])).rows[0];
  if (!so) throw new AppError(404, 'NOT_FOUND', 'Sales order not found');
  return so;
}

/** Available = on hand − active reservations (optionally excluding one SO line's own reservation). Caller must hold the balance lock. */
export async function available(c: Db, itemId: string, whId: string, excludeLine?: string): Promise<string> {
  const r = await c.query(
    `SELECT (coalesce((SELECT qty FROM inventory.stock_balances WHERE item_id=$1 AND warehouse_id=$2),0)
            - coalesce((SELECT sum(qty) FROM inventory.reservations WHERE item_id=$1 AND warehouse_id=$2 AND status='active' AND ($3::uuid IS NULL OR sales_order_line_id <> $3)),0))::text a`,
    [itemId, whId, excludeLine ?? null]);
  return r.rows[0].a;
}
async function lockBalance(c: Db, itemId: string, whId: string) {
  await c.query('INSERT INTO inventory.stock_balances (item_id, warehouse_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [itemId, whId]);
  await c.query('SELECT 1 FROM inventory.stock_balances WHERE item_id=$1 AND warehouse_id=$2 FOR UPDATE', [itemId, whId]);
}

/** Confirm: reserve full quantity of every line (all-or-nothing) under balance row locks. */
export async function confirmSalesOrder(c: Db, ctx: Ctx, soId: string) {
  const so = await lockSo(c, ctx, soId);
  if (so.status !== 'draft') throw new AppError(409, 'INVALID_STATE', `Sales order is '${so.status}'`);
  const lines = (await c.query('SELECT * FROM sales.so_lines WHERE so_id=$1 ORDER BY item_id', [soId])).rows;   // consistent lock order
  if (!lines.length) throw new AppError(422, 'VALIDATION', 'Sales order has no lines');
  for (const l of lines) {
    await lockBalance(c, l.item_id, so.warehouse_id);
    const av = await available(c, l.item_id, so.warehouse_id);
    if (Number(av) < Number(l.qty)) throw new AppError(409, 'INSUFFICIENT_STOCK', `Only ${av} available for line ${l.line_no}`, { available: av, requested: l.qty });
    await c.query('INSERT INTO inventory.reservations (item_id, warehouse_id, sales_order_line_id, qty) VALUES ($1,$2,$3,$4)', [l.item_id, so.warehouse_id, l.id, l.qty]);
  }
  await c.query("UPDATE sales.sales_orders SET status='confirmed', version=version+1 WHERE id=$1", [soId]);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'sales_order.confirm', entity: 'sales_order', entityId: soId });
}

export async function cancelSalesOrder(c: Db, ctx: Ctx, soId: string) {
  const so = await lockSo(c, ctx, soId);
  if (!['draft', 'confirmed'].includes(so.status)) throw new AppError(409, 'INVALID_STATE', `Sales order is '${so.status}' and cannot be cancelled`);
  if ((await c.query('SELECT 1 FROM sales.so_lines WHERE so_id=$1 AND shipped_qty > 0', [soId])).rowCount) throw new AppError(409, 'INVALID_STATE', 'Shipped orders cannot be cancelled');
  await c.query("UPDATE inventory.reservations SET status='released' WHERE status='active' AND sales_order_line_id IN (SELECT id FROM sales.so_lines WHERE so_id=$1)", [soId]);
  await c.query("UPDATE sales.sales_orders SET status='cancelled', version=version+1 WHERE id=$1", [soId]);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'sales_order.cancel', entity: 'sales_order', entityId: soId });
}

/** Ship: stock issue at weighted-average cost + journal Dr COGS / Cr Inventory, one transaction. Idempotent by key. */
export async function shipOrder(c: Db, ctx: Ctx, i: { soId: string; date: string; lines: { soLineId: string; qty: string }[]; idempotencyKey?: string }) {
  if (i.idempotencyKey) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sh:${ctx.orgId}:${i.idempotencyKey}`]);
    const ex = (await c.query('SELECT id, number FROM sales.shipments WHERE org_id=$1 AND idempotency_key=$2', [ctx.orgId, i.idempotencyKey])).rows[0];
    if (ex) return { shipmentId: ex.id as string, number: ex.number as string, replayed: true };
  }
  const so = await lockSo(c, ctx, i.soId);
  if (!['confirmed', 'partially_shipped'].includes(so.status)) throw new AppError(409, 'INVALID_STATE', `Cannot ship a sales order in status '${so.status}'`);
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'SH'])).rows[0].n;
  const sid = (await c.query('INSERT INTO sales.shipments (org_id,number,so_id,warehouse_id,ship_date,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [ctx.orgId, number, so.id, so.warehouse_id, i.date, i.idempotencyKey ?? null, ctx.userId])).rows[0].id;
  let cost = '0';
  for (const l of [...i.lines].sort((a, b) => a.soLineId.localeCompare(b.soLineId))) {
    const sl = (await c.query('SELECT * FROM sales.so_lines WHERE id=$1 AND so_id=$2 FOR UPDATE', [l.soLineId, so.id])).rows[0];
    if (!sl) throw new AppError(422, 'VALIDATION', 'Line does not belong to this sales order');
    await c.query('UPDATE sales.so_lines SET shipped_qty = shipped_qty + $2 WHERE id=$1', [sl.id, l.qty]);   // CHECK no_over_ship
    const shl = (await c.query('INSERT INTO sales.shipment_lines (shipment_id, so_line_id, qty) VALUES ($1,$2,$3) RETURNING id', [sid, sl.id, l.qty])).rows[0].id;
    await lockBalance(c, sl.item_id, so.warehouse_id);
    if (Number(await available(c, sl.item_id, so.warehouse_id, sl.id)) < Number(l.qty))
      throw new AppError(409, 'INSUFFICIENT_STOCK', 'Remaining stock is reserved for other orders');
    const mv = (await c.query(
      `INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,source_type,source_id,source_line_id,created_by)
       VALUES ($1,$2,$3,'shipment',$4,'shipment',$5,$6,$7) RETURNING value::text v`, [ctx.orgId, sl.item_id, so.warehouse_id, `-${l.qty}`, sid, shl, ctx.userId])).rows[0];
    cost = await sum(c, cost, mv.v.replace('-', ''));
    const rem = (await c.query("SELECT qty::numeric - $2::numeric AS r FROM inventory.reservations WHERE sales_order_line_id=$1 AND status='active'", [sl.id, l.qty])).rows[0];
    if (rem) await c.query(Number(rem.r) <= 0 ? "UPDATE inventory.reservations SET status='fulfilled' WHERE sales_order_line_id=$1 AND status='active'" : "UPDATE inventory.reservations SET qty=qty-$2 WHERE sales_order_line_id=$1 AND status='active'", Number(rem.r) <= 0 ? [sl.id] : [sl.id, l.qty]);
  }
  const jid = await postJournal(c, ctx, { date: i.date, description: `Shipment ${number}`, sourceType: 'shipment', sourceId: sid,
    lines: [{ account: 'cogs', debit: cost, branchId: so.branch_id }, { account: 'inventory', credit: cost, branchId: so.branch_id }] });
  const all = (await c.query('SELECT bool_and(shipped_qty >= qty) f FROM sales.so_lines WHERE so_id=$1', [so.id])).rows[0].f;
  await c.query('UPDATE sales.sales_orders SET status=$2, version=version+1 WHERE id=$1', [so.id, all ? 'shipped' : 'partially_shipped']);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'shipment.post', entity: 'shipment', entityId: sid, detail: { cost } });
  return { shipmentId: sid as string, number: number as string, journalId: jid, cost, replayed: false };
}

/** Customer invoice for shipped-not-invoiced quantities; Dr AR / Cr Revenue + Output tax. Enforces credit limit. */
export async function invoiceOrder(c: Db, ctx: Ctx, i: { soId: string; date: string; lines: { soLineId: string; qty: string }[] }) {
  const so = await lockSo(c, ctx, i.soId);
  if (!['partially_shipped', 'shipped', 'invoiced'].includes(so.status)) throw new AppError(409, 'INVALID_STATE', `Nothing to invoice on an order in status '${so.status}'`);
  const cust = (await c.query('SELECT * FROM sales.customers WHERE id=$1 FOR UPDATE', [so.customer_id])).rows[0];   // serialises credit checks per customer
  let sub = '0', tax = '0';
  for (const l of i.lines) {
    const r = (await c.query(
      `UPDATE sales.so_lines s SET invoiced_qty = invoiced_qty + $3 WHERE s.id=$1 AND s.so_id=$2
         RETURNING round($3::numeric * unit_price, 4)::text g,
                   round(round($3::numeric * unit_price, 4) * coalesce((SELECT rate FROM finance.tax_codes WHERE id = s.tax_code_id),0) / 100, 4)::text t`, [l.soLineId, so.id, l.qty])).rows[0];   // CHECK no_over_invoice
    if (!r) throw new AppError(422, 'VALIDATION', 'Line does not belong to this sales order');
    sub = await sum(c, sub, r.g); tax = await sum(c, tax, r.t);
  }
  const total = await sum(c, sub, tax);
  const open = (await c.query("SELECT coalesce(sum(total - amount_paid),0)::text o FROM sales.customer_invoices WHERE customer_id=$1 AND status IN ('posted','partially_paid')", [cust.id])).rows[0].o;
  if (Number(await sum(c, open, total)) > Number(cust.credit_limit)) throw new AppError(409, 'CREDIT_LIMIT_EXCEEDED', 'Invoice would exceed the customer credit limit', { open, total, limit: cust.credit_limit });
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'CI'])).rows[0].n;
  const inv = (await c.query(
    `INSERT INTO sales.customer_invoices (org_id,number,customer_id,so_id,invoice_date,due_date,subtotal,tax_total,total,created_by) VALUES ($1,$2,$3,$4,$5,$5::date+30,$6,$7,$8,$9) RETURNING id`,
    [ctx.orgId, number, cust.id, so.id, i.date, sub, tax, total, ctx.userId])).rows[0].id;
  const jid = await postJournal(c, ctx, { date: i.date, description: `Customer invoice ${number}`, sourceType: 'customer_invoice', sourceId: inv,
    lines: [{ account: 'ar', debit: total, branchId: so.branch_id }, { account: 'sales_revenue', credit: sub, branchId: so.branch_id }, { account: 'tax_output', credit: tax, branchId: so.branch_id }] });
  const done = (await c.query('SELECT bool_and(invoiced_qty >= qty) f FROM sales.so_lines WHERE so_id=$1', [so.id])).rows[0].f;
  if (done) await c.query("UPDATE sales.sales_orders SET status='invoiced', version=version+1 WHERE id=$1", [so.id]);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'customer_invoice.post', entity: 'customer_invoice', entityId: inv, detail: { total } });
  return { invoiceId: inv as string, number: number as string, journalId: jid, total };
}

/** Customer receipt: allocate to invoices (locked, no overpayment), Dr Bank / Cr AR. Idempotent by key. */
export async function receivePayment(c: Db, ctx: Ctx, i: { customerId: string; date: string; allocations: { invoiceId: string; amount: string }[]; idempotencyKey?: string }) {
  if (i.idempotencyKey) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cr:${ctx.orgId}:${i.idempotencyKey}`]);
    const ex = (await c.query('SELECT id, number FROM sales.customer_receipts WHERE org_id=$1 AND idempotency_key=$2', [ctx.orgId, i.idempotencyKey])).rows[0];
    if (ex) return { receiptId: ex.id as string, number: ex.number as string, replayed: true };
  }
  const ids = [...new Set(i.allocations.map((a) => a.invoiceId))].sort();
  const invs = (await c.query('SELECT * FROM sales.customer_invoices WHERE id = ANY($1) AND org_id=$2 ORDER BY id FOR UPDATE', [ids, ctx.orgId])).rows;
  if (invs.length !== ids.length) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
  for (const v of invs) {
    if (v.customer_id !== i.customerId) throw new AppError(422, 'VALIDATION', 'Invoice belongs to a different customer');
    if (!['posted', 'partially_paid'].includes(v.status)) throw new AppError(409, 'INVALID_STATE', `Invoice ${v.number} is '${v.status}'`);
  }
  const total = (await c.query('SELECT sum(a::numeric)::text s FROM unnest($1::text[]) a', [i.allocations.map((a) => a.amount)])).rows[0].s;
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'CR'])).rows[0].n;
  const rid = (await c.query('INSERT INTO sales.customer_receipts (org_id,number,customer_id,amount,receipt_date,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [ctx.orgId, number, i.customerId, total, i.date, i.idempotencyKey ?? null, ctx.userId])).rows[0].id;
  for (const a of i.allocations) {
    await c.query('INSERT INTO sales.customer_receipt_allocations (receipt_id,invoice_id,amount) VALUES ($1,$2,$3)', [rid, a.invoiceId, a.amount]);
    await c.query("UPDATE sales.customer_invoices SET amount_paid = amount_paid + $2, status = CASE WHEN amount_paid + $2 = total THEN 'paid' ELSE 'partially_paid' END WHERE id=$1", [a.invoiceId, a.amount]);
  }
  const jid = await postJournal(c, ctx, { date: i.date, description: `Customer receipt ${number}`, sourceType: 'customer_receipt', sourceId: rid,
    lines: [{ account: 'bank', debit: total }, { account: 'ar', credit: total }] });
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'customer_receipt.post', entity: 'customer_receipt', entityId: rid, detail: { total } });
  return { receiptId: rid as string, number: number as string, journalId: jid, total, replayed: false };
}
