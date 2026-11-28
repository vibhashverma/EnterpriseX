import { AppError, Db, audit } from '../../db/pool';
import { Ctx, journalIdFor, reverseJournal } from '../finance/posting';

/** Compensate a vendor payment: reinstates invoice balances and reverses the journal. Original rows are kept. */
export async function reverseVendorPayment(c: Db, ctx: Ctx, paymentId: string, date: string, reason: string) {
  const p = (await c.query('SELECT * FROM procurement.vendor_payments WHERE id=$1 AND org_id=$2 FOR UPDATE', [paymentId, ctx.orgId])).rows[0];
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Payment not found');
  if (p.status !== 'posted') throw new AppError(409, 'INVALID_STATE', 'Payment is already reversed');
  const allocs = (await c.query('SELECT * FROM procurement.vendor_payment_allocations WHERE payment_id=$1 ORDER BY invoice_id', [paymentId])).rows;
  for (const a of allocs) {
    await c.query('SELECT 1 FROM procurement.vendor_invoices WHERE id=$1 FOR UPDATE', [a.invoice_id]);
    await c.query(`UPDATE procurement.vendor_invoices SET amount_paid = amount_paid - $2,
       status = CASE WHEN amount_paid - $2 = 0 THEN 'posted' ELSE 'partially_paid' END WHERE id=$1`, [a.invoice_id, a.amount]);
  }
  const rj = await reverseJournal(c, ctx, await journalIdFor(c, ctx.orgId, 'vendor_payment', paymentId), date, reason);
  await c.query("UPDATE procurement.vendor_payments SET status='reversed' WHERE id=$1", [paymentId]);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'vendor_payment.reverse', entity: 'vendor_payment', entityId: paymentId, detail: { reason } });
  return { reversalJournalId: rj };
}

/** Compensate a posted vendor invoice (must be unpaid): releases invoiced quantities and reverses the journal. */
export async function reverseVendorInvoice(c: Db, ctx: Ctx, invoiceId: string, date: string, reason: string) {
  const i = (await c.query('SELECT * FROM procurement.vendor_invoices WHERE id=$1 AND org_id=$2 FOR UPDATE', [invoiceId, ctx.orgId])).rows[0];
  if (!i) throw new AppError(404, 'NOT_FOUND', 'Invoice not found');
  if (i.status !== 'posted') throw new AppError(409, 'INVALID_STATE', `Invoice is '${i.status}'; only unpaid posted invoices can be reversed`);
  const lines = (await c.query('SELECT po_line_id, qty FROM procurement.vendor_invoice_lines WHERE invoice_id=$1 ORDER BY po_line_id', [invoiceId])).rows;
  for (const l of lines) await c.query('UPDATE procurement.po_lines SET invoiced_qty = invoiced_qty - $2 WHERE id=$1', [l.po_line_id, l.qty]);
  const rj = await reverseJournal(c, ctx, await journalIdFor(c, ctx.orgId, 'vendor_invoice', invoiceId), date, reason);
  await c.query("UPDATE procurement.vendor_invoices SET status='reversed' WHERE id=$1", [invoiceId]);
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'vendor_invoice.reverse', entity: 'vendor_invoice', entityId: invoiceId, detail: { reason } });
  return { reversalJournalId: rj };
}
