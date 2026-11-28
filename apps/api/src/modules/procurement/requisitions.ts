import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { decimal, pageParams, parse, positive, uuid, wrap } from '../../middleware/http';
import { can, needModule, scopePredicate } from '../../auth/security';

const NOT_FOUND = () => new AppError(404, 'NOT_FOUND', 'Requisition not found');
const FORBIDDEN = () => new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');

/**
 * Purchase requisitions: department request → approval (limits, scope, no self-approval; see approvals service) → conversion to a draft PO.
 * States: draft → submitted → approved | rejected → converted.
 */
export function requisitionRoutes(pool: Pool) {
  const r = Router();

  const load = async (id: string, orgId: string, lock = false) => (await pool.query(
    `SELECT r.*, d.branch_id FROM procurement.requisitions r JOIN platform.departments d ON d.id=r.department_id JOIN platform.branches b ON b.id=d.branch_id
      WHERE r.id=$1 AND r.org_id=$2${lock ? ' FOR UPDATE OF r' : ''}`, [id, orgId])).rows[0] as { id: string; number: string; status: string; total: string; department_id: string; branch_id: string; requested_by: string } | undefined;

  r.post('/', wrap(async (req, res) => {
    const b = parse(z.object({ departmentId: uuid, lines: z.array(z.object({ itemId: uuid, qty: positive(), estUnitPrice: decimal(6) })).min(1).max(200) }), req.body);
    const out = await tx(pool, async (c) => {
      const d = (await c.query('SELECT d.branch_id FROM platform.departments d JOIN platform.branches b ON b.id=d.branch_id WHERE d.id=$1 AND b.org_id=$2', [b.departmentId, req.principal.orgId])).rows[0];
      if (!d || !can(req.principal, 'procurement:write', { branchId: d.branch_id, departmentId: b.departmentId })) throw FORBIDDEN();
      const items = (await c.query('SELECT count(*)::int n FROM inventory.items WHERE org_id=$1 AND active AND id = ANY($2)', [req.principal.orgId, b.lines.map((l) => l.itemId)])).rows[0].n;
      if (items !== new Set(b.lines.map((l) => l.itemId)).size) throw new AppError(422, 'VALIDATION', 'Unknown item');
      const number = (await c.query("SELECT platform.next_number($1,'PR') n", [req.principal.orgId])).rows[0].n;
      const id = (await c.query('INSERT INTO procurement.requisitions (org_id,number,department_id,requested_by) VALUES ($1,$2,$3,$4) RETURNING id', [req.principal.orgId, number, b.departmentId, req.principal.id])).rows[0].id;
      for (const l of b.lines) await c.query('INSERT INTO procurement.requisition_lines (requisition_id,item_id,qty,est_unit_price) VALUES ($1,$2,$3,$4)', [id, l.itemId, l.qty, l.estUnitPrice]);
      await c.query('UPDATE procurement.requisitions SET total=(SELECT sum(round(qty*est_unit_price,4)) FROM procurement.requisition_lines WHERE requisition_id=$1) WHERE id=$1', [id]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'requisition.create', entity: 'requisition', entityId: id });
      return { id: id as string, number: number as string, status: 'draft' };
    });
    res.status(201).json(out);
  }));

  r.get('/', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'procurement:read', { branch: 'd.branch_id', dept: 'r.department_id' }, 4);
    res.json({ data: (await pool.query(
      `SELECT r.id, r.number, r.status, r.total::text, r.department_id, d.name AS department, u.full_name AS requested_by_name, r.created_at FROM procurement.requisitions r
         JOIN platform.departments d ON d.id=r.department_id JOIN platform.users u ON u.id=r.requested_by WHERE r.org_id=$1 AND ${sp.sql} ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows, page: { limit, offset } });
  }));

  r.get('/:id', wrap(async (req, res) => {
    const rq = await load(parse(uuid, req.params.id), req.principal.orgId);
    if (!rq || !can(req.principal, 'procurement:read', { branchId: rq.branch_id, departmentId: rq.department_id })) throw NOT_FOUND();
    const lines = (await pool.query('SELECT l.id, l.item_id, i.sku, i.name, l.qty::text, l.est_unit_price::text FROM procurement.requisition_lines l JOIN inventory.items i ON i.id=l.item_id WHERE l.requisition_id=$1 ORDER BY l.id', [rq.id])).rows;
    res.json({ ...rq, total: rq.total, lines });
  }));

  r.post('/:id/submit', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    res.json(await tx(pool, async (c) => {
      const rq = (await c.query('SELECT r.*, d.branch_id FROM procurement.requisitions r JOIN platform.departments d ON d.id=r.department_id WHERE r.id=$1 AND r.org_id=$2 FOR UPDATE OF r', [id, req.principal.orgId])).rows[0];
      if (!rq) throw NOT_FOUND();
      if (!can(req.principal, 'procurement:write', { branchId: rq.branch_id, departmentId: rq.department_id })) throw FORBIDDEN();
      if (rq.status !== 'draft') throw new AppError(409, 'INVALID_STATE', `Requisition is '${rq.status}', only drafts can be submitted`);
      await c.query("UPDATE procurement.requisitions SET status='submitted', version=version+1 WHERE id=$1", [id]);
      const a = (await c.query("INSERT INTO platform.approval_requests (org_id,doc_type,doc_id,amount,department_id,requested_by) VALUES ($1,'requisition',$2,$3,$4,$5) RETURNING id", [req.principal.orgId, id, rq.total, rq.department_id, req.principal.id])).rows[0].id;
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'requisition.submit', entity: 'requisition', entityId: id, detail: { total: rq.total } });
      return { approvalId: a as string, total: rq.total as string };
    }));
  }));

  // Convert an approved requisition into a DRAFT purchase order (which then follows its own submit/approve path).
  r.post('/:id/convert', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const b = parse(z.object({ vendorId: uuid, branchId: uuid, warehouseId: uuid }), req.body);
    res.status(201).json(await tx(pool, async (c) => {
      const rq = (await c.query('SELECT r.*, d.branch_id FROM procurement.requisitions r JOIN platform.departments d ON d.id=r.department_id WHERE r.id=$1 AND r.org_id=$2 FOR UPDATE OF r', [id, req.principal.orgId])).rows[0];
      if (!rq) throw NOT_FOUND();
      if (!can(req.principal, 'procurement:write', { branchId: rq.branch_id, departmentId: rq.department_id })) throw FORBIDDEN();
      if (rq.status !== 'approved') throw new AppError(409, 'INVALID_STATE', `Only approved requisitions can be converted (this one is '${rq.status}')`);
      if (b.branchId !== rq.branch_id) throw new AppError(422, 'VALIDATION', 'The purchase order must be for the requisition’s branch');
      const ok = (await c.query(`SELECT 1 FROM platform.warehouses w JOIN procurement.vendors v ON v.org_id=$4 AND v.active WHERE w.id=$1 AND w.branch_id=$2 AND v.id=$3`, [b.warehouseId, b.branchId, b.vendorId, req.principal.orgId])).rowCount;
      if (!ok) throw new AppError(422, 'VALIDATION', 'Warehouse or vendor is inconsistent');
      const number = (await c.query("SELECT platform.next_number($1,'PO') n", [req.principal.orgId])).rows[0].n;
      const po = (await c.query('INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,requisition_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
        [req.principal.orgId, number, b.vendorId, b.branchId, rq.department_id, b.warehouseId, id, req.principal.id])).rows[0].id;
      await c.query(`INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price)
                     SELECT $1, row_number() OVER (ORDER BY id), item_id, qty, est_unit_price FROM procurement.requisition_lines WHERE requisition_id=$2`, [po, id]);
      await c.query("UPDATE procurement.requisitions SET status='converted', version=version+1 WHERE id=$1", [id]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'requisition.convert', entity: 'requisition', entityId: id, detail: { purchaseOrder: number } });
      return { purchaseOrderId: po as string, number: number as string, status: 'draft' };
    }));
  }));
  return r;
}
