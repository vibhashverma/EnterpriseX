import express from 'express';
import type { Pool } from 'pg';
import { authenticate, errorHandler, pageParams, requestId, wrap } from './middleware/http';
import { needModule } from './auth/security';
import { authRoutes } from './modules/auth/routes';
import { procurementRoutes } from './modules/procurement/routes';
import { salesRoutes } from './modules/sales/routes';
import { financeRoutes } from './modules/finance/routes';
import { adminRoutes } from './modules/admin/routes';
import { createFinanceClient, FinanceClient } from './integrations/financeClient';
import { Exporter, p2pWorkflow } from './workflows/p2p';
import swaggerUi from 'swagger-ui-dist';
import { buildOpenApi } from './docs/openapi';
import { listRoutes } from './docs/routes';
import { adjustmentRoutes } from './modules/inventory/adjustments';
import { revaluationRoutes } from './modules/inventory/revaluation';
import { integrationRoutes, vendorWebhookRoute } from './modules/integrations/routes';
import { VendorApi, createMockVendorApi } from './modules/integrations/vendorApi';
import { scopePredicate } from './auth/security';

export interface AppDeps { fin?: FinanceClient; exporter?: Exporter; vendorApi?: VendorApi }

export function createApp(pool: Pool, deps: AppDeps = {}) {
  const fin = deps.fin ?? createFinanceClient();
  const exporter: Exporter = deps.exporter ?? { async send() { /* bank export is a labelled MOCK: nothing leaves the system */ } };
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  // keep the raw body: webhook signatures are computed over the exact bytes received
  app.use(express.json({ limit: '4mb', verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));
  app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'no-store'); next(); });

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/ready', wrap(async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', db: 'up' }); }
    catch { res.status(503).json({ status: 'not_ready', db: 'down' }); }
  }));

  // Prometheus-style gauges for stuck workflows, dead jobs and outbox lag. Guarded by the service token.
  app.get('/metrics', wrap(async (req, res) => {
    if (req.header('x-service-token') !== (process.env.SERVICE_TOKEN ?? 'change-me-service-to-service-token')) return void res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Service token required' } });
    const m = (await pool.query(`SELECT (SELECT count(*) FROM platform.workflows WHERE state='stuck') stuck, (SELECT count(*) FROM platform.workflows WHERE state IN ('running','compensating')) active,
      (SELECT count(*) FROM platform.jobs WHERE status='dead') dead, (SELECT count(*) FROM platform.outbox_events WHERE dispatched_at IS NULL) outbox,
      (SELECT coalesce(extract(epoch FROM now() - min(created_at)),0) FROM platform.outbox_events WHERE dispatched_at IS NULL) outbox_lag,
      (SELECT count(*) FROM procurement.vendor_invoices WHERE status='match_exception') exceptions`)).rows[0];
    const body = Object.entries({ erp_workflows_stuck: m.stuck, erp_workflows_active: m.active, erp_jobs_dead: m.dead, erp_outbox_pending: m.outbox, erp_outbox_lag_seconds: Math.round(Number(m.outbox_lag)), erp_invoice_match_exceptions: m.exceptions })
      .map(([k, v]) => ['# TYPE ' + k + ' gauge', k + ' ' + v].join(String.fromCharCode(10))).join(String.fromCharCode(10));
    res.type('text/plain').send(body + String.fromCharCode(10));
  }));

  const v1 = express.Router();
  v1.use('/auth', authRoutes(pool));
  v1.use('/integrations', vendorWebhookRoute(pool));   // HMAC-authenticated, before the JWT gate
  const secured = express.Router();
  secured.use(authenticate(pool));
  secured.use('/procurement', procurementRoutes(pool));
  secured.use('/sales', salesRoutes(pool));
  secured.use('/inventory/adjustments', adjustmentRoutes(pool));
  secured.use('/inventory/revaluations', revaluationRoutes(pool));
  secured.use('/integrations', integrationRoutes(pool, fin, deps.vendorApi ?? createMockVendorApi()));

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
    needModule(req.principal, 'finance:read');
    const rows = (await pool.query('SELECT code, name, type, debit::text, credit::text, balance::text FROM finance.account_balances WHERE org_id=$1 ORDER BY code', [req.principal.orgId])).rows;
    const t = (await pool.query('SELECT coalesce(sum(debit),0)::text d, coalesce(sum(credit),0)::text c FROM finance.account_balances WHERE org_id=$1', [req.principal.orgId])).rows[0];
    res.json({ data: rows, totals: { debit: t.d, credit: t.c, balanced: t.d === t.c } });
  }));
  secured.get('/finance/journal-entries', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    const { limit, offset } = pageParams(req.query);
    const rows = (await pool.query(
      `SELECT e.id, e.number, e.entry_date, e.description, e.source_type, e.source_id, e.reversed_by_id,
              (SELECT sum(debit)::text FROM finance.journal_lines WHERE entry_id=e.id) AS amount
         FROM finance.journal_entries e WHERE e.org_id=$1 AND e.status='posted' ORDER BY e.posted_at DESC LIMIT $2 OFFSET $3`, [req.principal.orgId, limit, offset])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));
  // Reference data for forms/filters (non-sensitive, org-scoped). Authorization of the *documents* created from it is still enforced per request.
  secured.get('/lookups', wrap(async (req, res) => {
    const org = req.principal.orgId;
    const [branches, departments, warehouses, items, taxCodes] = await Promise.all([
      pool.query('SELECT id, code, name FROM platform.branches WHERE org_id=$1 ORDER BY code', [org]),
      pool.query('SELECT d.id, d.branch_id, d.code, d.name FROM platform.departments d JOIN platform.branches b ON b.id=d.branch_id WHERE b.org_id=$1 ORDER BY d.code', [org]),
      pool.query('SELECT w.id, w.branch_id, w.code, w.name FROM platform.warehouses w JOIN platform.branches b ON b.id=w.branch_id WHERE b.org_id=$1 ORDER BY w.code', [org]),
      pool.query('SELECT id, sku, name, uom, standard_price::text FROM inventory.items WHERE org_id=$1 AND active ORDER BY sku', [org]),
      pool.query('SELECT id, code, name, rate::text FROM finance.tax_codes WHERE org_id=$1 AND active ORDER BY code', [org]),
    ]);
    res.json({ branches: branches.rows, departments: departments.rows, warehouses: warehouses.rows, items: items.rows, taxCodes: taxCodes.rows });
  }));
  secured.use('/finance', financeRoutes(pool, fin));
  secured.use('/admin', adminRoutes(pool, { purchase_to_pay: p2pWorkflow(pool, exporter) }));
  v1.use(secured);
  app.use('/api/v1', v1);
  // Interactive API documentation (Swagger UI, vendored so it works offline). The spec is generated from the routes actually mounted above.
  const spec = buildOpenApi(listRoutes(app).filter((r) => !r.path.startsWith('/api/docs')));
  app.get('/api/docs/openapi.json', (_req, res) => { res.json(spec); });
  app.use('/api/docs/assets', express.static(swaggerUi.getAbsoluteFSPath(), { index: false }));
  app.get('/api/docs', (_req, res) => {
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>EnterpriseX API</title><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/api/docs/assets/swagger-ui.css"></head><body><div id="ui"></div>
<script src="/api/docs/assets/swagger-ui-bundle.js"></script><script src="/api/docs/assets/docs-init.js"></script></body></html>`);
  });
  app.get('/api/docs/assets/docs-init.js', (_req, res) => { res.type('application/javascript').send("window.ui = SwaggerUIBundle({ url: '/api/docs/openapi.json', dom_id: '#ui', deepLinking: true, tryItOutEnabled: false, docExpansion: 'list' });"); });
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: req.id } }));
  app.use(errorHandler);
  return app;
}
