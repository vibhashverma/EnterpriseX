import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, Db, audit, tx } from '../../db/pool';
import { decimal, pageParams, parse, uuid, wrap } from '../../middleware/http';
import { can, needModule, scopePredicate } from '../../auth/security';
import { postJournal } from '../finance/posting';

/** Signed decimal string: "-5", "12.5" (no floats, no exponent). */
const signed = z.string().regex(/^-?\d{1,16}(\.\d{1,4})?$/).refine((v) => Number(v) !== 0, 'must not be zero');

export function adjustmentRoutes(pool: Pool) {
  const r = Router();

  r.get('/', wrap(async (req, res) => {
    needModule(req.principal, 'inventory:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'inventory:read', { branch: 'w.branch_id', wh: 'w.id' }, 4);
    res.json({ data: (await pool.query(`SELECT a.id, a.number, a.status, a.qty::text, a.reason, i.sku, w.code AS warehouse, a.created_by, a.decided_by FROM inventory.adjustments a
      JOIN inventory.items i ON i.id=a.item_id JOIN platform.warehouses w ON w.id=a.warehouse_id WHERE a.org_id=$1 AND ${sp.sql} ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows, page: { limit, offset } });
  }));

  // Request: warehouse operator in scope. Nothing moves until a finance officer (a different person) approves.
  r.post('/', wrap(async (req, res) => {
    const b = parse(z.object({ itemId: uuid, warehouseId: uuid, qty: signed, unitCost: decimal(6).default('0'), reason: z.string().min(5).max(300) }), req.body);
    res.status(201).json(await tx(pool, async (c) => {
      const w = (await c.query('SELECT w.branch_id FROM platform.warehouses w JOIN platform.branches b ON b.id=w.branch_id WHERE w.id=$1 AND b.org_id=$2', [b.warehouseId, req.principal.orgId])).rows[0];
      if (!w || !can(req.principal, 'inventory:write', { branchId: w.branch_id, warehouseId: b.warehouseId })) throw new AppError(403, 'FORBIDDEN', 'You do not have permission for this action or resource');
      const item = (await c.query('SELECT standard_price FROM inventory.items WHERE id=$1 AND org_id=$2', [b.itemId, req.principal.orgId])).rows[0];
      if (!item) throw new AppError(422, 'VALIDATION', 'Unknown item');
      const number = (await c.query("SELECT platform.next_number($1,'SA') n", [req.principal.orgId])).rows[0].n;
      const cost = Number(b.unitCost) > 0 ? b.unitCost : item.standard_price;
      const row = (await c.query('INSERT INTO inventory.adjustments (org_id,number,item_id,warehouse_id,qty,unit_cost,reason,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, number, status',
        [req.principal.orgId, number, b.itemId, b.warehouseId, b.qty, cost, b.reason, req.principal.id])).rows[0];
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'adjustment.request', entity: 'adjustment', entityId: row.id, detail: { qty: b.qty, reason: b.reason } });
      return row;
    }));
  }));

  async function decide(req: import('express').Request, approve: boolean) {
    needModule(req.principal, 'finance:post'); const id = parse(uuid, req.params.id);
    return tx(pool, async (c: Db) => {
      const a = (await c.query('SELECT * FROM inventory.adjustments WHERE id=$1 AND org_id=$2 FOR UPDATE', [id, req.principal.orgId])).rows[0];
      if (!a) throw new AppError(404, 'NOT_FOUND', 'Adjustment not found');
      if (a.status !== 'pending') throw new AppError(409, 'ALREADY_DECIDED', `Adjustment is already ${a.status}`);
      if (a.created_by === req.principal.id) throw new AppError(403, 'SELF_APPROVAL', 'You cannot approve an adjustment you requested');
      if (!approve) {
        await c.query("UPDATE inventory.adjustments SET status='rejected', decided_by=$2, decided_at=now() WHERE id=$1", [id, req.principal.id]);
        await audit(c, { actor: req.principal.id, requestId: req.id, action: 'adjustment.reject', entity: 'adjustment', entityId: id });
        return { status: 'rejected' };
      }
      const wh = (await c.query('SELECT branch_id FROM platform.warehouses WHERE id=$1', [a.warehouse_id])).rows[0];
      const mv = (await c.query(`INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,source_type,source_id,source_line_id,created_by)
        VALUES ($1,$2,$3,'adjustment',$4,$5,'adjustment',$6,$6,$7) RETURNING value::text v`, [req.principal.orgId, a.item_id, a.warehouse_id, a.qty, a.unit_cost, id, req.principal.id])).rows[0];   // trigger: negative stock refused, WAC applied
      const gain = Number(mv.v) > 0; const amt = mv.v.replace('-', '');
      const date = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.body ?? {}).date ?? new Date().toISOString().slice(0, 10);
      await postJournal(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, { date, description: `Stock adjustment ${a.number}`, sourceType: 'adjustment', sourceId: id,
        lines: gain ? [{ account: 'inventory', debit: amt, branchId: wh.branch_id }, { account: 'inventory_adjustment', credit: amt, branchId: wh.branch_id }]
                    : [{ account: 'inventory_adjustment', debit: amt, branchId: wh.branch_id }, { account: 'inventory', credit: amt, branchId: wh.branch_id }] });
      await c.query("UPDATE inventory.adjustments SET status='posted', decided_by=$2, decided_at=now() WHERE id=$1", [id, req.principal.id]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'adjustment.approve', entity: 'adjustment', entityId: id, detail: { value: mv.v } });
      return { status: 'posted', value: mv.v };
    });
  }
  r.post('/:id/approve', wrap(async (req, res) => { res.json(await decide(req, true)); }));
  r.post('/:id/reject', wrap(async (req, res) => { res.json(await decide(req, false)); }));
  return r;
}
