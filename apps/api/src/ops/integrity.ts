import type { Pool } from 'pg';

export interface Check { id: string; name: string; ok: boolean; count: number; sample: unknown[] }

/**
 * Cross-module integrity invariants. Every check is read-only and safe to run in production at any time.
 * A failing check is CRITICAL: ledger imbalance and cross-module inconsistency outrank everything else.
 */
export async function runIntegrityChecks(pool: Pool, orgId: string): Promise<Check[]> {
  const q = async (sql: string, p: unknown[] = [orgId]) => (await pool.query(sql, p)).rows;
  const mk = (id: string, name: string, rows: unknown[]): Check => ({ id, name, ok: rows.length === 0, count: rows.length, sample: rows.slice(0, 5) });
  const out: Check[] = [];
  const glBalance = (key: string, sign: number) => `(SELECT ${sign} * coalesce(sum(l.debit - l.credit),0) FROM finance.journal_lines l JOIN finance.journal_entries e ON e.id=l.entry_id AND e.status='posted' JOIN finance.accounts a ON a.id=l.account_id WHERE a.org_id=$1 AND a.system_key='${key}')`;

  out.push(mk('I1', 'Every posted journal entry balances (debits = credits)', await q(
    `SELECT e.number, sum(l.debit)::text AS debit, sum(l.credit)::text AS credit FROM finance.journal_entries e JOIN finance.journal_lines l ON l.entry_id=e.id
      WHERE e.org_id=$1 AND e.status='posted' GROUP BY e.id, e.number HAVING sum(l.debit) <> sum(l.credit)`)));
  out.push(mk('I2', 'Trial balance balances', await q(
    `SELECT sum(debit)::text AS debit, sum(credit)::text AS credit FROM finance.account_balances WHERE org_id=$1 HAVING sum(debit) <> sum(credit)`)));
  out.push(mk('I3', 'Stock balances equal the stock-movement ledger (quantity and value)', await q(
    `SELECT b.item_id, b.warehouse_id, b.qty::text AS balance_qty, b.value::text AS balance_value, s.q::text AS ledger_qty, s.v::text AS ledger_value
       FROM inventory.stock_balances b JOIN inventory.items i ON i.id = b.item_id AND i.org_id = $1
       CROSS JOIN LATERAL (SELECT coalesce(sum(m.qty),0) q, coalesce(sum(m.value),0) v FROM inventory.stock_movements m WHERE m.item_id = b.item_id AND m.warehouse_id = b.warehouse_id) s
      WHERE b.qty <> s.q OR b.value <> s.v`)));
  out.push(mk('I4', 'Stock value equals the Inventory GL account', await q(
    `SELECT s.v::text AS stock_value, ${glBalance('inventory', 1)}::text AS gl FROM (SELECT coalesce(sum(b.value),0) v FROM inventory.stock_balances b JOIN inventory.items i ON i.id=b.item_id WHERE i.org_id=$1) s WHERE s.v <> ${glBalance('inventory', 1)}`)));
  out.push(mk('I5', 'Accounts payable subledger equals the AP control account', await q(
    `SELECT s.v::text AS subledger, ${glBalance('ap', -1)}::text AS gl FROM (SELECT coalesce(sum(total - amount_paid),0) v FROM procurement.vendor_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid')) s WHERE s.v <> ${glBalance('ap', -1)}`)));
  out.push(mk('I6', 'Accounts receivable subledger equals the AR control account', await q(
    `SELECT s.v::text AS subledger, ${glBalance('ar', 1)}::text AS gl FROM (SELECT coalesce(sum(total - amount_paid),0) v FROM sales.customer_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid')) s WHERE s.v <> ${glBalance('ar', 1)}`)));
  out.push(mk('I7', 'GRNI account equals goods received but not yet invoiced (at PO price)', await q(
    `SELECT s.v::text AS received_not_invoiced, ${glBalance('grni', -1)}::text AS gl FROM (SELECT coalesce(sum((l.received_qty - l.invoiced_qty) * l.unit_price),0) v FROM procurement.po_lines l JOIN procurement.purchase_orders p ON p.id=l.po_id WHERE p.org_id=$1) s WHERE s.v <> ${glBalance('grni', -1)}`)));
  out.push(mk('I8', 'No duplicate vendor invoice per vendor (normalised number)', await q(
    `SELECT vendor_id, upper(regexp_replace(vendor_invoice_no,'[^A-Za-z0-9]','','g')) AS normalised, count(*)::int AS copies, array_agg(number) AS invoices FROM procurement.vendor_invoices
      WHERE org_id=$1 AND status <> 'reversed' GROUP BY 1,2 HAVING count(*) > 1`)));
  out.push(mk('I9', 'PO line received/invoiced quantities equal their source documents', await q(
    `SELECT p.number, l.line_no, l.received_qty::text, r.q::text AS receipts, l.invoiced_qty::text, i.q::text AS invoices FROM procurement.po_lines l JOIN procurement.purchase_orders p ON p.id=l.po_id
       LEFT JOIN LATERAL (SELECT coalesce(sum(rl.qty),0) q FROM procurement.receipt_lines rl JOIN procurement.goods_receipts g ON g.id=rl.receipt_id AND g.status='posted' WHERE rl.po_line_id=l.id) r ON true
       LEFT JOIN LATERAL (SELECT coalesce(sum(il.qty),0) q FROM procurement.vendor_invoice_lines il JOIN procurement.vendor_invoices vi ON vi.id=il.invoice_id AND vi.status IN ('posted','partially_paid','paid') WHERE il.po_line_id=l.id) i ON true
      WHERE p.org_id=$1 AND (l.received_qty <> r.q OR l.invoiced_qty <> i.q)`)));
  out.push(mk('I10', 'Every posted document has exactly one journal entry', await q(
    `SELECT kind, number FROM (
       SELECT 'goods_receipt' kind, id, number FROM procurement.goods_receipts WHERE org_id=$1 AND status IN ('posted','reversed')
       UNION ALL SELECT 'vendor_invoice', id, number FROM procurement.vendor_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid','paid','reversed')
       UNION ALL SELECT 'vendor_payment', id, number FROM procurement.vendor_payments WHERE org_id=$1 AND status IN ('posted','reversed')
       UNION ALL SELECT 'shipment', id, number FROM sales.shipments WHERE org_id=$1 AND status IN ('posted','reversed')
       UNION ALL SELECT 'customer_invoice', id, number FROM sales.customer_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid','paid','reversed')
       UNION ALL SELECT 'customer_receipt', id, number FROM sales.customer_receipts WHERE org_id=$1 AND status IN ('posted','reversed')) d
      WHERE (SELECT count(*) FROM finance.journal_entries j WHERE j.org_id=$1 AND j.source_type=d.kind AND j.source_id=d.id AND j.reverses_id IS NULL AND j.status='posted') <> 1`)));
  out.push(mk('I11', 'No workflow is stuck or has been running/compensating for more than 5 minutes', await q(
    `SELECT id, type, state, step, last_error FROM platform.workflows WHERE org_id=$1 AND (state='stuck' OR (state IN ('running','compensating') AND updated_at < now() - interval '5 minutes'))`)));
  out.push(mk('I12', 'Every stock issue is valued at the weighted-average cost in force at that moment', await q(
    `WITH replay AS (
       SELECT m.id, m.item_id, m.warehouse_id, m.qty, m.value, m.reverses_id, m.movement_type, m.source_type,
              coalesce(sum(m.qty) OVER w, 0) AS prev_qty, coalesce(sum(m.value) OVER w, 0) AS prev_value
         FROM inventory.stock_movements m JOIN inventory.items i ON i.id = m.item_id AND i.org_id = $1
         WINDOW w AS (PARTITION BY m.item_id, m.warehouse_id ORDER BY m.created_at, m.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING))
     SELECT item_id, warehouse_id, movement_type, source_type, qty::text, value::text AS recorded_value,
            (-(CASE WHEN prev_qty + qty = 0 THEN prev_value ELSE round(abs(qty) * prev_value / prev_qty, 4) END))::text AS expected_value
       FROM replay
      WHERE qty < 0 AND reverses_id IS NULL AND prev_qty > 0
        AND NOT EXISTS (SELECT 1 FROM inventory.stock_movements fix WHERE fix.corrects_id = replay.id)   -- already corrected by a linked revaluation
        AND value <> -(CASE WHEN prev_qty + qty = 0 THEN prev_value ELSE round(abs(qty) * prev_value / prev_qty, 4) END)`)));
  return out;
}
