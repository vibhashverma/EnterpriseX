import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { decimal, isoDate, pageParams, parse, positive, uuid, wrap } from '../../middleware/http';
import { can, require as need, needModule, scopePredicate } from '../../auth/security';
import { payVendor, receiveGoods, recordVendorInvoice, reverseReceipt } from './service';
import { decideApproval, submitPo } from '../approvals/service';
import { requisitionRoutes } from './requisitions';

const idem = z.string().regex(/^[\w-]{8,100}$/).optional();

export function procurementRoutes(pool: Pool) {
  const r = Router();
  r.use('/requisitions', requisitionRoutes(pool));

  r.get('/vendors', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:read');
    const { limit, offset } = pageParams(req.query);
    const q = req.query.q ? `%${String(req.query.q).slice(0, 50)}%` : '%';
    const rows = (await pool.query('SELECT id, code, name, email, payment_terms_days, active FROM procurement.vendors WHERE org_id=$1 AND (name ILIKE $2 OR code ILIKE $2) ORDER BY code LIMIT $3 OFFSET $4', [req.principal.orgId, q, limit, offset])).rows;
    res.json({ data: rows, page: { limit, offset } });   // bank details are never returned here
  }));

  r.post('/vendors', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:write');
    const b = parse(z.object({ code: z.string().min(1).max(20), name: z.string().min(1).max(200), email: z.string().email().optional(), paymentTermsDays: z.number().int().min(0).max(365).default(30) }), req.body);
    const v = await tx(pool, async (c) => {
      const row = (await c.query('INSERT INTO procurement.vendors (org_id,code,name,email,payment_terms_days,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code, name', [req.principal.orgId, b.code, b.name, b.email ?? null, b.paymentTermsDays, req.principal.id])).rows[0];
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'vendor.create', entity: 'vendor', entityId: row.id });
      return row;
    });
    res.status(201).json(v);
  }));

  r.post('/purchase-orders', wrap(async (req, res) => {
    const b = parse(z.object({
      vendorId: uuid, branchId: uuid, departmentId: uuid, warehouseId: uuid,
      lines: z.array(z.object({ itemId: uuid, qty: positive(), unitPrice: decimal(6), taxCodeId: uuid.optional(), tolerancePct: decimal(2).default('0') })).min(1).max(200),
    }), req.body);
    need(req.principal, 'procurement:write', { branchId: b.branchId, departmentId: b.departmentId });
    const out = await tx(pool, async (c) => {
      const ok = (await c.query(
        `SELECT 1 FROM platform.departments d JOIN platform.branches br ON br.id=d.branch_id AND br.org_id=$4
           JOIN platform.warehouses w ON w.branch_id=br.id JOIN procurement.vendors v ON v.org_id=br.org_id AND v.active
          WHERE d.id=$1 AND br.id=$2 AND w.id=$3 AND v.id=$5`, [b.departmentId, b.branchId, b.warehouseId, req.principal.orgId, b.vendorId])).rowCount;
      if (!ok) throw new AppError(422, 'VALIDATION', 'Branch, department, warehouse or vendor is inconsistent');
      const number = (await c.query('SELECT platform.next_number($1,$2) n', [req.principal.orgId, 'PO'])).rows[0].n;
      const po = (await c.query(
        `INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [req.principal.orgId, number, b.vendorId, b.branchId, b.departmentId, b.warehouseId, req.principal.id])).rows[0].id;
      let n = 1;
      for (const l of b.lines)
        await c.query('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price,tax_code_id,tolerance_pct) VALUES ($1,$2,$3,$4,$5,$6,$7)', [po, n++, l.itemId, l.qty, l.unitPrice, l.taxCodeId ?? null, l.tolerancePct]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'purchase_order.create', entity: 'purchase_order', entityId: po });
      return { id: po as string, number: number as string, status: 'draft' };
    });
    res.status(201).json(out);
  }));

  r.get('/purchase-orders', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'procurement:read', { branch: 'po.branch_id', dept: 'po.department_id', wh: 'po.warehouse_id' }, 3);
    const status = req.query.status ? String(req.query.status) : null;
    const rows = (await pool.query(
      `SELECT po.id, po.number, po.status, po.total::text, po.branch_id, po.department_id, po.warehouse_id, po.vendor_id, v.name AS vendor, po.created_at, count(*) OVER()::int AS total_count
         FROM procurement.purchase_orders po JOIN procurement.vendors v ON v.id=po.vendor_id WHERE po.org_id=$1 AND ($2::text IS NULL OR po.status=$2) AND ${sp.sql}
        ORDER BY po.created_at DESC LIMIT $${3 + sp.params.length} OFFSET $${4 + sp.params.length}`,
      [req.principal.orgId, status, ...sp.params, limit, offset])).rows;
    res.json({ data: rows.map(({ total_count, ...r }) => r), page: { limit, offset, total: rows[0]?.total_count ?? 0 } });
  }));

  r.get('/purchase-orders/:id', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const po = (await pool.query('SELECT * FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
    // out-of-scope resources look identical to missing ones (no existence oracle)
    if (!po || !can(req.principal, 'procurement:read', { branchId: po.branch_id, departmentId: po.department_id, warehouseId: po.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
    const lines = (await pool.query('SELECT id, line_no, item_id, qty::text, unit_price::text, received_qty::text, invoiced_qty::text, tolerance_pct::text FROM procurement.po_lines WHERE po_id=$1 ORDER BY line_no', [id])).rows;
    res.json({ ...po, subtotal: po.subtotal, lines });
  }));

  r.post('/purchase-orders/:id/submit', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    res.json(await tx(pool, (c) => submitPo(c, req.principal, id, req.id)));
  }));

  r.get('/approvals', wrap(async (req, res) => {
    const sp = scopePredicate(req.principal, 'approvals:decide', { branch: 'coalesce(po.branch_id, rd.branch_id)', dept: 'coalesce(po.department_id, rq.department_id)' }, 2);
    const rows = (await pool.query(
      `SELECT a.id, a.doc_type, a.doc_id, a.amount::text, a.status, a.requested_by, coalesce(po.number, rq.number) AS doc_number FROM platform.approval_requests a
         LEFT JOIN procurement.purchase_orders po ON a.doc_type='purchase_order' AND po.id=a.doc_id
         LEFT JOIN procurement.requisitions rq ON a.doc_type='requisition' AND rq.id=a.doc_id LEFT JOIN platform.departments rd ON rd.id=rq.department_id
        WHERE a.org_id=$1 AND a.status='pending' AND ${sp.sql} ORDER BY a.created_at`, [req.principal.orgId, ...sp.params])).rows;
    res.json({ data: rows });
  }));

  r.post('/approvals/:id/decide', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().max(500).optional() }), req.body);
    res.json(await tx(pool, (c) => decideApproval(c, req.principal, id, b.decision, b.comment, req.id)));
  }));

  r.post('/purchase-orders/:id/receipts', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const b = parse(z.object({ date: isoDate, lines: z.array(z.object({ poLineId: uuid, qty: positive() })).min(1).max(200) }), req.body);
    const key = parse(idem, req.header('idempotency-key'));
    const out = await tx(pool, async (c) => {
      const po = (await c.query('SELECT branch_id, warehouse_id FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
      if (!po || !can(req.principal, 'inventory:write', { branchId: po.branch_id, warehouseId: po.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
      return receiveGoods(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, { poId: id, date: b.date, lines: b.lines, idempotencyKey: key });
    });
    res.status(out.replayed ? 200 : 201).json(out);
  }));

  r.post('/receipts/:id/reverse', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const b = parse(z.object({ date: isoDate, reason: z.string().min(3).max(300) }), req.body);
    const out = await tx(pool, async (c) => {
      const g = (await c.query('SELECT po.branch_id, po.warehouse_id FROM procurement.goods_receipts g JOIN procurement.purchase_orders po ON po.id=g.po_id WHERE g.id=$1 AND g.org_id=$2', [id, req.principal.orgId])).rows[0];
      if (!g || !can(req.principal, 'inventory:write', { branchId: g.branch_id, warehouseId: g.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Receipt not found');
      return reverseReceipt(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, id, b.date, b.reason);
    });
    res.json(out);
  }));

  r.post('/vendor-invoices', wrap(async (req, res) => {
    const b = parse(z.object({ poId: uuid, vendorInvoiceNo: z.string().min(1).max(60), invoiceDate: isoDate, lines: z.array(z.object({ poLineId: uuid, qty: positive(), unitPrice: decimal(6) })).min(1).max(200) }), req.body);
    const out = await tx(pool, async (c) => {
      const po = (await c.query('SELECT branch_id, department_id FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2', [b.poId, req.principal.orgId])).rows[0];
      if (!po || !can(req.principal, 'procurement:write', { branchId: po.branch_id, departmentId: po.department_id })) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
      return recordVendorInvoice(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, b);
    });
    res.status(out.status === 'posted' ? 201 : 202).json(out);   // 202: stored but needs match-exception review
  }));

  r.post('/vendor-payments', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:pay');
    const b = parse(z.object({ vendorId: uuid, date: isoDate, allocations: z.array(z.object({ invoiceId: uuid, amount: positive() })).min(1).max(50) }), req.body);
    const key = parse(idem, req.header('idempotency-key'));
    const out = await tx(pool, async (c) => {
      // Segregation of duties: whoever created the vendor, the PO or the invoice cannot pay it.
      const sod = (await c.query(
        `SELECT 1 FROM procurement.vendor_invoices i JOIN procurement.purchase_orders po ON po.id=i.po_id JOIN procurement.vendors v ON v.id=i.vendor_id
          WHERE i.id = ANY($1) AND $2 IN (i.created_by, po.created_by, v.created_by) LIMIT 1`, [b.allocations.map((a) => a.invoiceId), req.principal.id])).rowCount;
      if (sod) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'You created the vendor, purchase order or invoice and cannot pay it');
      return payVendor(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, { ...b, idempotencyKey: key });
    });
    res.status(out.replayed ? 200 : 201).json(out);
  }));

  r.get('/vendor-invoices', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'procurement:read', { branch: 'po.branch_id', dept: 'po.department_id', wh: 'po.warehouse_id' }, 4);
    const rows = (await pool.query(
      `SELECT i.id, i.number, i.vendor_invoice_no, i.status, i.total::text, i.amount_paid::text, i.due_date, i.vendor_id, v.name AS vendor, po.number AS po_number, i.po_id, (SELECT detail FROM procurement.invoice_matches m WHERE m.invoice_id=i.id ORDER BY m.created_at DESC LIMIT 1) AS match FROM procurement.vendor_invoices i JOIN procurement.purchase_orders po ON po.id=i.po_id JOIN procurement.vendors v ON v.id=i.vendor_id
        WHERE i.org_id=$1 AND ${sp.sql} ORDER BY i.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));

  r.get('/vendor-payments', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'procurement:read', { branch: 'po.branch_id', dept: 'po.department_id', wh: 'po.warehouse_id' }, 4);
    res.json({ data: (await pool.query(`SELECT p.id, p.number, p.status, p.amount::text, p.payment_date, v.name AS vendor FROM procurement.vendor_payments p JOIN procurement.vendors v ON v.id=p.vendor_id
      WHERE p.org_id=$1 AND EXISTS (SELECT 1 FROM procurement.vendor_payment_allocations a JOIN procurement.vendor_invoices i ON i.id=a.invoice_id JOIN procurement.purchase_orders po ON po.id=i.po_id WHERE a.payment_id=p.id AND ${sp.sql})
      ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows, page: { limit, offset } });
  }));
  return r;
}
