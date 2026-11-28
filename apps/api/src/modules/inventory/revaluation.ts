import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, Db, audit, tx } from '../../db/pool';
import { isoDate, parse, uuid, wrap } from '../../middleware/http';
import { needModule } from '../../auth/security';
import { Ctx, postJournal } from '../finance/posting';

const signedValue = z.string().regex(/^-?\d{1,16}(\.\d{1,4})?$/).refine((v) => Number(v) !== 0, 'must not be zero');

/**
 * Value-only correction of stock cost (no quantity moves). Used when stock was valued wrongly, e.g. an issue was costed
 * at the wrong average. Posts a `revaluation` stock movement and a balanced journal in one transaction:
 *   value < 0 (stock was overvalued):  Dr <counter account> / Cr Inventory
 *   value > 0 (stock was undervalued): Dr Inventory / Cr <counter account>
 */
export async function revalueStock(c: Db, ctx: Ctx, i: { itemId: string; warehouseId: string; value: string; counter: 'cogs' | 'inventory_adjustment'; reason: string; date: string; correctsMovementId?: string }) {
  const wh = (await c.query('SELECT w.branch_id FROM platform.warehouses w JOIN platform.branches b ON b.id=w.branch_id WHERE w.id=$1 AND b.org_id=$2', [i.warehouseId, ctx.orgId])).rows[0];
  if (!wh) throw new AppError(422, 'VALIDATION', 'Unknown warehouse');
  const id = (await c.query('SELECT gen_random_uuid() id')).rows[0].id as string;
  await c.query(`INSERT INTO inventory.stock_movements (org_id,item_id,warehouse_id,movement_type,qty,unit_cost,value,source_type,source_id,source_line_id,created_by,corrects_id)
                 VALUES ($1,$2,$3,'revaluation',0,0,$4,'revaluation',$5,$5,$6,$7)`, [ctx.orgId, i.itemId, i.warehouseId, i.value, id, ctx.userId, i.correctsMovementId ?? null]);   // trigger: needs stock on hand, value may not go negative
  const gain = Number(i.value) > 0; const amt = i.value.replace('-', '');
  const jid = await postJournal(c, ctx, { date: i.date, description: `Stock revaluation: ${i.reason}`.slice(0, 200), sourceType: 'revaluation', sourceId: id,
    lines: gain ? [{ account: 'inventory', debit: amt, branchId: wh.branch_id }, { account: i.counter, credit: amt, branchId: wh.branch_id }]
                : [{ account: i.counter, debit: amt, branchId: wh.branch_id }, { account: 'inventory', credit: amt, branchId: wh.branch_id }] });
  await audit(c, { actor: ctx.userId, requestId: ctx.requestId, action: 'stock.revalue', entity: 'stock', entityId: id, detail: { item: i.itemId, warehouse: i.warehouseId, value: i.value, reason: i.reason } });
  return { id, journalId: jid };
}

export function revaluationRoutes(pool: Pool) {
  const r = Router();
  r.post('/', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const b = parse(z.object({ itemId: uuid, warehouseId: uuid, value: signedValue, counter: z.enum(['cogs', 'inventory_adjustment']).default('inventory_adjustment'), reason: z.string().min(10).max(200), date: isoDate, correctsMovementId: uuid.optional() }), req.body);
    res.status(201).json(await tx(pool, (c) => revalueStock(c, { orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id }, b)));
  }));
  return r;
}
