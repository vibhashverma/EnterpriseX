import express from 'express';
import type { Pool } from 'pg';
import { authenticate, errorHandler, pageParams, requestId, wrap } from './middleware/http';
import { require as need } from './auth/security';
import { authRoutes } from './modules/auth/routes';
import { procurementRoutes } from './modules/procurement/routes';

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
