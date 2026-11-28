import type { Pool } from 'pg';
import { AppError, Db } from '../db/pool';
import { can, loadPrincipal } from '../auth/security';
import { payVendor, receiveGoods, recordVendorInvoice, reverseReceipt } from '../modules/procurement/service';
import { reverseVendorInvoice, reverseVendorPayment } from '../modules/procurement/reversals';
import { Step, TransientError, WfRow, WorkflowDef } from './engine';

export interface P2PInput {
  poId: string; date: string; compensationDate: string;
  receipt: { lines: { poLineId: string; qty: string }[] };
  invoice: { vendorInvoiceNo: string; lines: { poLineId: string; qty: string; unitPrice: string }[] };
  actors: { receiver: string; invoicer: string; payer: string };   // each step runs as the human role that owns it
}
/** Adapter for the (mock) bank payment file export. Replaceable in tests to inject outages. */
export interface Exporter { send(key: string, payload: { paymentId: string; amount: string }): Promise<void> }

const ctxOf = (wf: WfRow, userId: string) => ({ orgId: wf.org_id, userId, requestId: wf.correlation_id });
const input = (wf: WfRow) => wf.context as unknown as P2PInput & Record<string, any>;

/** Re-check authorization at execution time, server-side, as the actor — never trust the initiator's claim. */
async function assertCan(pool: Pool, userId: string, perm: string, res: Parameters<typeof can>[2]) {
  const p = await loadPrincipal(pool, userId);
  if (!can(p, perm, res)) throw new AppError(403, 'FORBIDDEN', `Actor lacks ${perm} for this resource`);
}

export function p2pWorkflow(pool: Pool, exporter: Exporter): WorkflowDef {
  const po = async (c: Db, id: string) => (await c.query('SELECT * FROM procurement.purchase_orders WHERE id=$1', [id])).rows[0];
  const steps: Step[] = [
    {
      name: 'receive',
      async run(c, wf) {
        const i = input(wf); const p = await po(c, i.poId);
        await assertCan(pool, i.actors.receiver, 'inventory:write', { branchId: p.branch_id, warehouseId: p.warehouse_id });
        const r = await receiveGoods(c, ctxOf(wf, i.actors.receiver), { poId: i.poId, date: i.date, lines: i.receipt.lines, idempotencyKey: `wf-${wf.id}-receive` });
        return { receiptId: r.receiptId };
      },
      async compensate(c, wf) { const i = input(wf); await reverseReceipt(c, ctxOf(wf, i.actors.receiver), wf.context.receive.receiptId, i.compensationDate, 'workflow compensation'); },
    },
    {
      name: 'invoice',
      async run(c, wf) {
        const i = input(wf); const p = await po(c, i.poId);
        await assertCan(pool, i.actors.invoicer, 'procurement:write', { branchId: p.branch_id, departmentId: p.department_id });
        const r = await recordVendorInvoice(c, ctxOf(wf, i.actors.invoicer), { poId: i.poId, invoiceDate: i.date, ...i.invoice });
        if (r.status !== 'posted') throw new AppError(422, 'MATCH_EXCEPTION', `Three-way match failed: ${(r as { exceptions: string[] }).exceptions.join('; ')}`);
        return { invoiceId: r.invoiceId, total: r.total };
      },
      async compensate(c, wf) { const i = input(wf); await reverseVendorInvoice(c, ctxOf(wf, i.actors.invoicer), wf.context.invoice.invoiceId, i.compensationDate, 'workflow compensation'); },
    },
    {
      name: 'pay',
      async run(c, wf) {
        const i = input(wf); const p = await po(c, i.poId);
        await assertCan(pool, i.actors.payer, 'procurement:pay', {});
        const inv = (await c.query('SELECT i.created_by, v.created_by AS vc FROM procurement.vendor_invoices i JOIN procurement.vendors v ON v.id=i.vendor_id WHERE i.id=$1', [wf.context.invoice.invoiceId])).rows[0];
        if ([inv.created_by, inv.vc, p.created_by].includes(i.actors.payer)) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Payer created the vendor, PO or invoice');
        const r = await payVendor(c, ctxOf(wf, i.actors.payer), { vendorId: p.vendor_id, date: i.date, allocations: [{ invoiceId: wf.context.invoice.invoiceId, amount: wf.context.invoice.total }], idempotencyKey: `wf-${wf.id}-pay` });
        return { paymentId: r.paymentId };
      },
      async compensate(c, wf) { const i = input(wf); await reverseVendorPayment(c, ctxOf(wf, i.actors.payer), wf.context.pay.paymentId, i.compensationDate, 'workflow compensation'); },
    },
    {
      // External, non-transactional. Idempotent by key (safe to retry); never unwinds the committed payment automatically.
      name: 'export_payment',
      noAutoCompensate: true,
      async run(c, wf) {
        const key = `wf-${wf.id}-export`;
        const amount = (await c.query('SELECT amount::text a FROM procurement.vendor_payments WHERE id=$1', [wf.context.pay.paymentId])).rows[0].a;
        try { await exporter.send(key, { paymentId: wf.context.pay.paymentId, amount }); }
        catch (e) { throw new TransientError(`bank export unavailable: ${(e as Error).message}`); }
        await c.query("INSERT INTO platform.integration_logs (integration,direction,status,external_id,detail) VALUES ('bank-export-mock','out','sent',$1,$2) ON CONFLICT (integration,direction,external_id) DO NOTHING", [key, { paymentId: wf.context.pay.paymentId }]);
        return { exportKey: key };
      },
    },
  ];
  return { type: 'purchase_to_pay', steps, maxAttempts: 3 };
}
