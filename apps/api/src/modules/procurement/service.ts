import { AppError, Db, audit } from '../../db/pool';
import { Ctx, journalIdFor, postJournal, reverseJournal } from '../finance/posting';

const num = (n: string | number) => String(n);

async function lockPo(c: Db, ctx: Ctx, poId: string) {
  const po = (await c.query('SELECT * FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2 FOR UPDATE', [poId, ctx.orgId])).rows[0];
  if (!po) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
  return po;
}
async function refreshPoStatus(c: Db, poId: string) {
  await c.query(
    `UPDATE procurement.purchase_orders SET version = version + 1, status = CASE
       WHEN (SELECT bool_and(received_qty >= qty) FROM procurement.po_lines WHERE po_id=$1) THEN 'received'
       WHEN (SELECT bool_or(received_qty > 0) FROM procurement.po_lines WHERE po_id=$1) THEN 'partially_received'
       ELSE 'approved' END
     WHERE id=$1 AND status IN ('approved','partially_received','received')`, [poId]);
}

/** Stage 3: goods receipt = receipt doc + stock movements + journal (Dr Inventory / Cr GRNI), one transaction. */
export async function receiveGoods(c: Db, ctx: Ctx, i: { poId: string; date: string; lines: { poLineId: string; qty: string }[]; idempotencyKey?: string }) {
  if (i.idempotencyKey) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gr:${ctx.orgId}:${i.idempotencyKey}`]);
    const ex = (await c.query('SELECT id, number FROM procurement.goods_receipts WHERE org_id=$1 AND idempotency_key=$2', [ctx.orgId, i.idempotencyKey])).rows[0];
    if (ex) return { receiptId: ex.id as string, number: ex.number as string, replayed: true };
  }
  if (!i.lines.length) throw new AppError(422, 'VALIDATION', 'At least one line is required');
  const po = await lockPo(c, ctx, i.poId);
  if (!['approved', 'partially_received'].includes(po.status)) throw new AppError(409, 'INVALID_STATE', `Cannot receive against a PO in status '${po.status}'`);
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'GR'])).rows[0].n;
  const rid = (await c.query(
    `INSERT INTO procurement.goods_receipts (org_id, number, po_id, warehouse_id, receipt_date, idempotency_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [ctx.orgId, number, po.id, po.warehouse_id, i.date, i.idempotencyKey ?? null, ctx.userId])).rows[0].id;
  let total = '0';
  for (const l of i.lines) {
    const pl = (await c.query(
      'UPDATE procurement.po_lines SET received_qty = received_qty + $3 WHERE id=$1 AND po_id=$2 RETURNING item_id, unit_price', [l.poLineId, po.id, l.qty])).rows[0];
    if (!pl) throw new AppError(422, 'VALIDATION', 'Line does not belong to this purchase order');
    const rl = (await c.query('INSERT INTO procurement.receipt_lines (receipt_id, po_line_id, qty, unit_cost) VALUES ($1,$2,$3,$4) RETURNING id', [rid, l.poLineId, l.qty, pl.unit_price])).rows[0].id;
    const mv = (await c.query(
      `INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,source_type,source_id,source_line_id,created_by)
       VALUES ($1,$2,$3,'receipt',$4,$5,'goods_receipt',$6,$7,$8) RETURNING value`, [ctx.orgId, pl.item_id, po.warehouse_id, l.qty, pl.unit_price, rid, rl, ctx.userId])).rows[0];
    total = (await c.query('SELECT ($1::numeric + $2::numeric)::text t', [total, mv.value])).rows[0].t;
  }
  const jid = await postJournal(c, ctx, { date: i.date, description: `Goods receipt ${number}`, sourceType: 'goods_receipt', sourceId: rid,
    lines: [{ account: 'inventory', debit: total, branchId: po.branch_id }, { account: 'grni', credit: total, branchId: po.branch_id }] });
  await refreshPoStatus(c, po.id);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'goods_receipt.post', entity: 'goods_receipt', entityId: rid, detail: { po: po.number, total } });
  return { receiptId: rid as string, number: number as string, journalId: jid, total, replayed: false };
}

/** Compensation: reverse a receipt (stock out at original cost + reversing journal). Fails if goods were already invoiced/consumed. */
export async function reverseReceipt(c: Db, ctx: Ctx, receiptId: string, date: string, reason: string) {
  const r = (await c.query('SELECT * FROM procurement.goods_receipts WHERE id=$1 AND org_id=$2 FOR UPDATE', [receiptId, ctx.orgId])).rows[0];
  if (!r) throw new AppError(404, 'NOT_FOUND', 'Receipt not found');
  if (r.status !== 'posted') throw new AppError(409, 'INVALID_STATE', 'Receipt is already reversed');
  await lockPo(c, ctx, r.po_id);
  const mvs = (await c.query(
    `SELECT m.*, rl.po_line_id, rl.qty AS rqty FROM inventory.stock_movements m JOIN procurement.receipt_lines rl ON rl.id = m.source_line_id
      WHERE m.source_type='goods_receipt' AND m.source_id=$1 AND m.reverses_id IS NULL`, [receiptId])).rows;
  for (const m of mvs) {
    await c.query(
      `INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,source_type,source_id,source_line_id,reverses_id,created_by)
       VALUES ($1,$2,$3,'receipt_reversal',$4,'goods_receipt',$5,$6,$7,$8)`, [ctx.orgId, m.item_id, m.warehouse_id, `-${m.qty}`.replace('--', ''), receiptId, m.source_line_id, m.id, ctx.userId]);
    await c.query('UPDATE procurement.po_lines SET received_qty = received_qty - $2 WHERE id=$1', [m.po_line_id, m.rqty]);
  }
  const rj = await reverseJournal(c, ctx, await journalIdFor(c, ctx.orgId, 'goods_receipt', receiptId), date, reason);
  await c.query("UPDATE procurement.goods_receipts SET status='reversed' WHERE id=$1", [receiptId]);
  await refreshPoStatus(c, r.po_id);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'goods_receipt.reverse', entity: 'goods_receipt', entityId: receiptId, detail: { reason } });
  return { reversalJournalId: rj };
}

/**
 * Stage 4: vendor invoice with three-way match (PO <-> receipt <-> invoice).
 * Match exception is persisted (status match_exception, no journal, no quantities consumed).
 * Matched: Dr GRNI (at PO price) + Dr PPV (variance) + Dr Input tax / Cr AP.
 */
export async function recordVendorInvoice(c: Db, ctx: Ctx, i: { poId: string; vendorInvoiceNo: string; invoiceDate: string; lines: { poLineId: string; qty: string; unitPrice: string }[] }) {
  if (!i.lines.length) throw new AppError(422, 'VALIDATION', 'At least one line is required');
  const po = await lockPo(c, ctx, i.poId);
  const vendor = (await c.query('SELECT payment_terms_days FROM procurement.vendors WHERE id=$1', [po.vendor_id])).rows[0];
  // normalised comparison (case, spaces and punctuation ignored): 'INV-001', 'inv 001' and 'INV001' are the same invoice
  const dup = await c.query("SELECT 1 FROM procurement.vendor_invoices WHERE vendor_id=$1 AND vendor_invoice_key = upper(regexp_replace($2, '[^A-Za-z0-9]', '', 'g'))", [po.vendor_id, i.vendorInvoiceNo]);
  if (dup.rowCount) throw new AppError(409, 'DUPLICATE_INVOICE', 'This vendor invoice number has already been recorded');

  const exceptions: string[] = []; let goods = '0', tax = '0', grni = '0';
  const calc: { poLineId: string; qty: string; unitPrice: string }[] = [];
  for (const l of i.lines) {
    const pl = (await c.query(
      `SELECT p.*, coalesce(t.rate,0) AS rate,
              (p.received_qty * (1 + p.tolerance_pct/100) - p.invoiced_qty >= $3::numeric) AS qty_ok,
              (abs($4::numeric - p.unit_price) <= p.unit_price * p.tolerance_pct/100) AS price_ok,
              round($3::numeric * $4::numeric, 4) AS g, round($3::numeric * p.unit_price, 4) AS gr,
              round(round($3::numeric * $4::numeric, 4) * coalesce(t.rate,0) / 100, 4) AS tx
         FROM procurement.po_lines p LEFT JOIN finance.tax_codes t ON t.id = p.tax_code_id
        WHERE p.id=$1 AND p.po_id=$2 FOR UPDATE OF p`, [l.poLineId, po.id, l.qty, l.unitPrice])).rows[0];
    if (!pl) throw new AppError(422, 'VALIDATION', 'Line does not belong to this purchase order');
    if (!pl.qty_ok) exceptions.push(`line ${pl.line_no}: invoiced quantity exceeds received quantity`);
    if (!pl.price_ok) exceptions.push(`line ${pl.line_no}: unit price outside tolerance of PO price`);
    goods = (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [goods, pl.g])).rows[0].s;
    tax = (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [tax, pl.tx])).rows[0].s;
    grni = (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [grni, pl.gr])).rows[0].s;
    calc.push(l);
  }
  const total = (await c.query('SELECT ($1::numeric+$2::numeric)::text s', [goods, tax])).rows[0].s;
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'VI'])).rows[0].n;
  const status = exceptions.length ? 'match_exception' : 'posted';
  const inv = (await c.query(
    `INSERT INTO procurement.vendor_invoices (org_id,number,vendor_id,po_id,vendor_invoice_no,invoice_date,due_date,status,subtotal,tax_total,total,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$6::date + $7::int,$8,$9,$10,$11,$12) RETURNING id`,
    [ctx.orgId, number, po.vendor_id, po.id, i.vendorInvoiceNo.trim(), i.invoiceDate, vendor.payment_terms_days, status, goods, tax, total, ctx.userId])).rows[0].id;
  for (const l of calc) await c.query('INSERT INTO procurement.vendor_invoice_lines (invoice_id,po_line_id,qty,unit_price) VALUES ($1,$2,$3,$4)', [inv, l.poLineId, l.qty, l.unitPrice]);
  await c.query('INSERT INTO procurement.invoice_matches (invoice_id,result,detail) VALUES ($1,$2,$3)', [inv, exceptions.length ? 'exception' : 'matched', { exceptions, goods, grni, tax }]);
  if (exceptions.length) {
    await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'vendor_invoice.match_exception', entity: 'vendor_invoice', entityId: inv, detail: { exceptions } });
    return { invoiceId: inv as string, number: number as string, status: 'match_exception' as const, exceptions };
  }
  for (const l of calc) await c.query('UPDATE procurement.po_lines SET invoiced_qty = invoiced_qty + $2 WHERE id=$1', [l.poLineId, l.qty]);
  const variance = (await c.query('SELECT ($1::numeric-$2::numeric)::text v', [goods, grni])).rows[0].v;
  const pos = Number(variance) > 0;
  const jid = await postJournal(c, ctx, { date: i.invoiceDate, description: `Vendor invoice ${number} (${i.vendorInvoiceNo})`, sourceType: 'vendor_invoice', sourceId: inv,
    lines: [{ account: 'grni', debit: grni, branchId: po.branch_id }, { account: 'tax_input', debit: tax, branchId: po.branch_id },
      pos ? { account: 'ppv', debit: variance, branchId: po.branch_id } : { account: 'ppv', credit: variance.replace('-', ''), branchId: po.branch_id },
      { account: 'ap', credit: total, branchId: po.branch_id }] });
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'vendor_invoice.post', entity: 'vendor_invoice', entityId: inv, detail: { total } });
  return { invoiceId: inv as string, number: number as string, status: 'posted' as const, journalId: jid, total };
}

/** Stage 5: vendor payment. Locks invoices, refuses overpayment, journals Dr AP / Cr Bank. Idempotent by key. */
export async function payVendor(c: Db, ctx: Ctx, i: { vendorId: string; date: string; allocations: { invoiceId: string; amount: string }[]; idempotencyKey?: string }) {
  if (i.idempotencyKey) {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`vp:${ctx.orgId}:${i.idempotencyKey}`]);
    const ex = (await c.query('SELECT id, number FROM procurement.vendor_payments WHERE org_id=$1 AND idempotency_key=$2', [ctx.orgId, i.idempotencyKey])).rows[0];
    if (ex) return { paymentId: ex.id as string, number: ex.number as string, replayed: true };
  }
  if (!i.allocations.length) throw new AppError(422, 'VALIDATION', 'At least one allocation is required');
  const ids = [...new Set(i.allocations.map((a) => a.invoiceId))].sort();   // fixed lock order avoids deadlocks
  const invs = (await c.query('SELECT * FROM procurement.vendor_invoices WHERE id = ANY($1) AND org_id=$2 ORDER BY id FOR UPDATE', [ids, ctx.orgId])).rows;
  if (invs.length !== ids.length) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
  for (const inv of invs) {
    if (inv.vendor_id !== i.vendorId) throw new AppError(422, 'VALIDATION', 'Invoice belongs to a different vendor');
    if (!['posted', 'partially_paid'].includes(inv.status)) throw new AppError(409, 'INVALID_STATE', `Invoice ${inv.number} is '${inv.status}' and cannot be paid`);
  }
  const total = (await c.query('SELECT sum(a::numeric)::text s FROM unnest($1::text[]) a', [i.allocations.map((a) => a.amount)])).rows[0].s;
  const number = (await c.query('SELECT platform.next_number($1,$2) n', [ctx.orgId, 'VP'])).rows[0].n;
  const pid = (await c.query(
    `INSERT INTO procurement.vendor_payments (org_id,number,vendor_id,amount,payment_date,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ctx.orgId, number, i.vendorId, total, i.date, i.idempotencyKey ?? null, ctx.userId])).rows[0].id;
  for (const a of i.allocations) {
    await c.query('INSERT INTO procurement.vendor_payment_allocations (payment_id,invoice_id,amount) VALUES ($1,$2,$3)', [pid, a.invoiceId, a.amount]);
    await c.query(  // CHECK no_overpayment rejects amount_paid > total
      `UPDATE procurement.vendor_invoices SET amount_paid = amount_paid + $2,
         status = CASE WHEN amount_paid + $2 = total THEN 'paid' ELSE 'partially_paid' END WHERE id=$1`, [a.invoiceId, a.amount]);
  }
  const jid = await postJournal(c, ctx, { date: i.date, description: `Vendor payment ${number}`, sourceType: 'vendor_payment', sourceId: pid,
    lines: [{ account: 'ap', debit: total }, { account: 'bank', credit: total }] });
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'vendor_payment.post', entity: 'vendor_payment', entityId: pid, detail: { total } });
  return { paymentId: pid as string, number: number as string, journalId: jid, total, replayed: false };
}

export { num };
