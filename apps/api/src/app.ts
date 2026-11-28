import express from 'express';
import type { Pool } from 'pg';
import { authenticate, errorHandler, pageParams, requestId, wrap } from './middleware/http';
import { require as need } from './auth/security';
import { authRoutes } from './modules/auth/routes';
import { procurementRoutes } from './modules/procurement/routes';
import { salesRoutes } from './modules/sales/routes';
import { scopePredicate } from './auth/security';

export function createApp(pool: Pool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.use(express.json({ limit: '1mb' }));
  app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); next(); });

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', wrap(async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', db: 'up' }); }
    catch { res.status(503).json({ status: 'not_ready', db: 'down' }); }
  }));

  const v1 = express.Router();
  v1.use('/auth', authRoutes(pool));
  const secured = express.Router();
  secured.use(authenticate(pool));
  secured.use('/procurement', procurementRoutes(pool));
  secured.use('/sales', salesRoutes(pool));

  secured.get('/inventory/stock-levels', wrap(async (req, res) => {
    const sp = scopePredicate(req.principal, 'inventory:read', { branch: 'w.branch_id', wh: 'w.id' }, 2);
    const rows = (await pool.query(
      `SELECT i.sku, i.name, w.code AS warehouse, b.qty::text, b.value::text,
              (b.qty - coalesce((SELECT sum(r.qty) FROM inventory.reservations r WHERE r.item_id=b.item_id AND r.warehouse_id=b.warehouse_id AND r.status='active'),0))::text AS available
         FROM inventory.stock_balances b JOIN inventory.items i ON i.id=b.item_id JOIN platform.warehouses w ON w.id=b.warehouse_id
        WHERE i.org_id=$1 AND ${sp.sql} ORDER BY i.sku, w.code`, [req.principal.orgId, ...sp.params])).rows;
    res.json({ data: rows });
  }));
  secured.get('/inventory/stock-ledger', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query);
    const sp = scopePredicate(req.principal, 'inventory:read', { branch: 'w.branch_id', wh: 'w.id' }, 4);
    const rows = (await pool.query(
      `SELECT m.id, m.created_at, i.sku, w.code AS warehouse, m.movement_type, m.qty::text, m.unit_cost::text, m.value::text, m.source_type, m.source_id
         FROM inventory.stock_movements m JOIN inventory.items i ON i.id=m.item_id JOIN platform.warehouses w ON w.id=m.warehouse_id
        WHERE m.org_id=$1 AND ${sp.sql} ORDER BY m.created_at DESC, m.id LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset, ...sp.params])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));

  secured.get('/finance/trial-balance', wrap(async (req, res) => {
    need(req.principal, 'finance:read');
    const rows = (await pool.query('SELECT code, name, type, debit::text, credit::text, balance::text FROM finance.account_balances WHERE org_id=$1 ORDER BY code', [req.principal.orgId])).rows;
    const t = (await pool.query('SELECT coalesce(sum(debit),0)::text d, coalesce(sum(credit),0)::text c FROM finance.account_balances WHERE org_id=$1', [req.principal.orgId])).rows[0];
    res.json({ data: rows, totals: { debit: t.d, credit: t.c, balanced: t.d === t.c } });
  }));
  secured.get('/finance/journal-entries', wrap(async (req, res) => {
    need(req.principal, 'finance:read');
    const { limit, offset } = pageParams(req.query);
    const rows = (await pool.query(
      `SELECT e.id, e.number, e.entry_date, e.description, e.source_type, e.source_id, e.reversed_by_id,
              (SELECT sum(debit)::text FROM finance.journal_lines WHERE entry_id=e.id) AS amount
         FROM finance.journal_entries e WHERE e.org_id=$1 AND e.status='posted' ORDER BY e.posted_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));
  v1.use(secured);
  app.use('/api/v1', v1);
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.id } }));
  app.use(errorHandler);
  return app;
}
