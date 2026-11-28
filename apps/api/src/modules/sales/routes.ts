import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { decimal, isoDate, pageParams, parse, positive, uuid, wrap } from '../../middleware/http';
import { can, require as need, needModule, scopePredicate } from '../../auth/security';
import { cancelSalesOrder, confirmSalesOrder, invoiceOrder, receivePayment, shipOrder } from './service';

const idem = z.string().regex(/^[\w-]{8,100}$/).optional();

export function salesRoutes(pool: Pool) {
  const r = Router();
  const ctx = (req: import('express').Request) => ({ orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id });

  r.get('/customers', wrap(async (req, res) => {
    needModule(req.principal, 'sales:read');
    const { limit, offset } = pageParams(req.query);
    res.json({ data: (await pool.query('SELECT id, code, name, email, credit_limit::text, active FROM sales.customers WHERE org_id=$1 ORDER BY code LIMIT $2 OFFSET $3', [req.principal.orgId, limit, offset])).rows, page: { limit, offset } });
  }));
  r.post('/customers', wrap(async (req, res) => {
    needModule(req.principal, 'sales:write');
    const b = parse(z.object({ code: z.string().min(1).max(20), name: z.string().min(1).max(200), email: z.string().email().optional(), creditLimit: decimal().default('0') }), req.body);
    res.status(201).json(await tx(pool, async (c) => {
      const row = (await c.query('INSERT INTO sales.customers (org_id,code,name,email,credit_limit) VALUES ($1,$2,$3,$4,$5) RETURNING id, code, name', [req.principal.orgId, b.code, b.name, b.email ?? null, b.creditLimit])).rows[0];
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'customer.create', entity: 'customer', entityId: row.id });
      return row;
    }));
  }));

  r.post('/orders', wrap(async (req, res) => {
    const b = parse(z.object({ customerId: uuid, branchId: uuid, departmentId: uuid, warehouseId: uuid,
      lines: z.array(z.object({ itemId: uuid, qty: positive(), unitPrice: decimal(6), taxCodeId: uuid.optional() })).min(1).max(200) }), req.body);
    need(req.principal, 'sales:write', { branchId: b.branchId, departmentId: b.departmentId, warehouseId: b.warehouseId });
    res.status(201).json(await tx(pool, async (c) => {
      const ok = (await c.query(`SELECT 1 FROM platform.departments d JOIN platform.warehouses w ON w.branch_id=d.branch_id JOIN platform.branches br ON br.id=d.branch_id AND br.org_id=$4
        JOIN sales.customers cu ON cu.org_id=br.org_id AND cu.active WHERE d.id=$1 AND w.id=$2 AND br.id=$3 AND cu.id=$5`, [b.departmentId, b.warehouseId, b.branchId, req.principal.orgId, b.customerId])).rowCount;
      if (!ok) throw new AppError(422, 'VALIDATION', 'Branch, department, warehouse or customer is inconsistent');
      const number = (await c.query('SELECT platform.next_number($1,$2) n', [req.principal.orgId, 'SO'])).rows[0].n;
      const so = (await c.query('INSERT INTO sales.sales_orders (org_id,number,customer_id,branch_id,department_id,warehouse_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [req.principal.orgId, number, b.customerId, b.branchId, b.departmentId, b.warehouseId, req.principal.id])).rows[0].id;
      let n = 1;
      for (const l of b.lines) await c.query('INSERT INTO sales.so_lines (so_id,line_no,item_id,qty,unit_price,tax_code_id) VALUES ($1,$2,$3,$4,$5,$6)', [so, n++, l.itemId, l.qty, l.unitPrice, l.taxCodeId ?? null]);
      await c.query(`UPDATE sales.sales_orders SET total = (SELECT sum(round(l.qty*l.unit_price,4) + round(round(l.qty*l.unit_price,4)*coalesce(t.rate,0)/100,4)) FROM sales.so_lines l LEFT JOIN finance.tax_codes t ON t.id=l.tax_code_id WHERE l.so_id=$1) WHERE id=$1`, [so]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'sales_order.create', entity: 'sales_order', entityId: so });
      return { id: so as string, number: number as string, status: 'draft' };
    }));
  }));

  r.get('/orders', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'sales:read', { branch: 'so.branch_id', dept: 'so.department_id', wh: 'so.warehouse_id' }, 4);
    const rows = (await pool.query(`SELECT so.id, so.number, so.status, so.total::text, so.customer_id, so.branch_id, so.warehouse_id FROM sales.sales_orders so
      WHERE so.org_id=$1 AND ${sp.sql} ORDER BY so.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));

  const orderRes = async (req: import('express').Request, id: string) => {
    const so = (await pool.query('SELECT * FROM sales.sales_orders WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
    return so as { branch_id: string; department_id: string; warehouse_id: string } | undefined;
  };
  r.get('/orders/:id', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const so = await orderRes(req, id);
    if (!so || !can(req.principal, 'sales:read', { branchId: so.branch_id, departmentId: so.department_id, warehouseId: so.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Sales order not found');
    const lines = (await pool.query('SELECT id,line_no,item_id,qty::text,unit_price::text,shipped_qty::text,invoiced_qty::text FROM sales.so_lines WHERE so_id=$1 ORDER BY line_no', [id])).rows;
    res.json({ ...so, lines });
  }));
  r.post('/orders/:id/confirm', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const so = await orderRes(req, id);
    if (!so || !can(req.principal, 'sales:write', { branchId: so.branch_id, departmentId: so.department_id, warehouseId: so.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Sales order not found');
    await tx(pool, (c) => confirmSalesOrder(c, ctx(req), id)); res.json({ status: 'confirmed' });
  }));
  r.post('/orders/:id/cancel', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const so = await orderRes(req, id);
    if (!so || !can(req.principal, 'sales:write', { branchId: so.branch_id, departmentId: so.department_id, warehouseId: so.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Sales order not found');
    await tx(pool, (c) => cancelSalesOrder(c, ctx(req), id)); res.json({ status: 'cancelled' });
  }));
  r.post('/orders/:id/shipments', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const so = await orderRes(req, id);
    if (!so || !can(req.principal, 'inventory:write', { branchId: so.branch_id, warehouseId: so.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Sales order not found');
    const b = parse(z.object({ date: isoDate, lines: z.array(z.object({ soLineId: uuid, qty: positive() })).min(1).max(200) }), req.body);
    const out = await tx(pool, (c) => shipOrder(c, ctx(req), { soId: id, ...b, idempotencyKey: parse(idem, req.header('idempotency-key')) }));
    res.status(out.replayed ? 200 : 201).json(out);
  }));
  r.post('/orders/:id/invoices', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const so = await orderRes(req, id);
    if (!so || !can(req.principal, 'finance:post', {})) throw new AppError(so ? 403 : 404, so ? 'FORBIDDEN' : 'NOT_FOUND', so ? 'You do not have permission for this action or resource' : 'Sales order not found');
    const b = parse(z.object({ date: isoDate, lines: z.array(z.object({ soLineId: uuid, qty: positive() })).min(1).max(200) }), req.body);
    res.status(201).json(await tx(pool, (c) => invoiceOrder(c, ctx(req), { soId: id, ...b })));
  }));
  r.post('/customer-receipts', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const b = parse(z.object({ customerId: uuid, date: isoDate, allocations: z.array(z.object({ invoiceId: uuid, amount: positive() })).min(1).max(50) }), req.body);
    const out = await tx(pool, (c) => receivePayment(c, ctx(req), { ...b, idempotencyKey: parse(idem, req.header('idempotency-key')) }));
    res.status(out.replayed ? 200 : 201).json(out);
  }));

  r.get('/invoices', wrap(async (req, res) => {
    needModule(req.principal, 'sales:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'sales:read', { branch: 'so.branch_id', dept: 'so.department_id', wh: 'so.warehouse_id' }, 4);
    res.json({ data: (await pool.query(`SELECT i.id, i.number, i.status, i.total::text, i.amount_paid::text, i.due_date, i.customer_id, c.name AS customer, so.number AS order_number, i.so_id
      FROM sales.customer_invoices i JOIN sales.sales_orders so ON so.id=i.so_id JOIN sales.customers c ON c.id=i.customer_id
      WHERE i.org_id=$1 AND ${sp.sql} ORDER BY i.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows, page: { limit, offset } });
  }));
  r.get('/customer-receipts', wrap(async (req, res) => {
    needModule(req.principal, 'sales:read');
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'sales:read', { branch: 'so.branch_id', dept: 'so.department_id', wh: 'so.warehouse_id' }, 4);
    res.json({ data: (await pool.query(`SELECT cr.id, cr.number, cr.status, cr.amount::text, cr.receipt_date, c.name AS customer FROM sales.customer_receipts cr JOIN sales.customers c ON c.id=cr.customer_id
      WHERE cr.org_id=$1 AND EXISTS (SELECT 1 FROM sales.customer_receipt_allocations a JOIN sales.customer_invoices i ON i.id=a.invoice_id JOIN sales.sales_orders so ON so.id=i.so_id WHERE a.receipt_id=cr.id AND ${sp.sql})
      ORDER BY cr.created_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows, page: { limit, offset } });
  }));
  return r;
}
