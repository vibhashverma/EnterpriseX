import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit } from '../../db/pool';
import { pageParams, parse, uuid, wrap } from '../../middleware/http';
import { needModule } from '../../auth/security';
import { resume } from '../../workflows/engine';
import { retryDeadJob } from '../../outbox/queue';
import type { WorkflowDef } from '../../workflows/engine';
import { runIntegrityChecks } from '../../ops/integrity';

export function adminRoutes(pool: Pool, defs: Record<string, WorkflowDef>) {
  const r = Router();
  r.use((req, _res, next) => { try { needModule(req.principal, 'admin:manage'); next(); } catch (e) { next(e); } });

  r.get('/overview', wrap(async (req, res) => {
    const o = (await pool.query(`SELECT
      (SELECT count(*)::int FROM platform.workflows WHERE org_id=$1 AND state='stuck') stuck_workflows,
      (SELECT count(*)::int FROM platform.workflows WHERE org_id=$1 AND state IN ('running','compensating')) active_workflows,
      (SELECT count(*)::int FROM platform.jobs WHERE status='dead') dead_jobs,
      (SELECT count(*)::int FROM platform.jobs WHERE status='queued') queued_jobs,
      (SELECT count(*)::int FROM platform.outbox_events WHERE dispatched_at IS NULL) outbox_pending,
      (SELECT count(*)::int FROM platform.users WHERE org_id=$1 AND active) active_users,
      (SELECT count(*)::int FROM procurement.vendor_invoices WHERE org_id=$1 AND status='match_exception') match_exceptions`, [req.principal.orgId])).rows[0];
    res.json(o);
  }));

  // Read-only cross-module invariants (ledger, stock, subledgers, GRNI, duplicates, derived quantities, orphans). Any failure is CRITICAL.
  r.get('/integrity', wrap(async (req, res) => {
    const checks = await runIntegrityChecks(pool, req.principal.orgId);
    res.json({ healthy: checks.every((c) => c.ok), failing: checks.filter((c) => !c.ok).length, checks });
  }));

  r.get('/users', wrap(async (req, res) => {
    const rows = (await pool.query(`SELECT u.id, u.email, u.full_name, u.active, u.locked_until,
        coalesce(json_agg(json_build_object('role', s.role_code, 'branchId', s.branch_id, 'departmentId', s.department_id, 'warehouseId', s.warehouse_id, 'approvalLimit', s.approval_limit::text)) FILTER (WHERE s.id IS NOT NULL), '[]') AS scopes
      FROM platform.users u LEFT JOIN platform.user_scopes s ON s.user_id=u.id WHERE u.org_id=$1 GROUP BY u.id ORDER BY u.email`, [req.principal.orgId])).rows;
    res.json({ data: rows });                       // password hashes are never selected
  }));
  r.post('/users/:id/active', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id); const b = parse(z.object({ active: z.boolean() }), req.body);
    if (id === req.principal.id) throw new AppError(409, 'INVALID_STATE', 'You cannot change your own status');
    const n = (await pool.query('UPDATE platform.users SET active=$2 WHERE id=$1 AND org_id=$3', [id, b.active, req.principal.orgId])).rowCount;
    if (!n) throw new AppError(404, 'NOT_FOUND', 'User not found');
    if (!b.active) await pool.query('UPDATE platform.refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    const c = await pool.connect(); try { await audit(c, { actor: req.principal.id, requestId: req.id, action: b.active ? 'user.activate' : 'user.deactivate', entity: 'user', entityId: id }); } finally { c.release(); }
    res.json({ active: b.active });
  }));

  r.get('/workflows', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query); const state = req.query.state ? String(req.query.state) : null;
    res.json({ data: (await pool.query('SELECT id, type, subject_id, state, step, attempts, last_error, correlation_id, created_at, updated_at FROM platform.workflows WHERE org_id=$1 AND ($2::text IS NULL OR state=$2) ORDER BY updated_at DESC LIMIT $3 OFFSET $4', [req.principal.orgId, state, limit, offset])).rows, page: { limit, offset } });
  }));
  r.get('/workflows/:id', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const w = (await pool.query('SELECT * FROM platform.workflows WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
    if (!w) throw new AppError(404, 'NOT_FOUND', 'Workflow not found');
    res.json({ ...w, steps: (await pool.query('SELECT step, outcome, detail, at FROM platform.workflow_steps WHERE workflow_id=$1 ORDER BY id', [id])).rows });
  }));
  // Controlled recovery: re-drives a stuck workflow (retry the failed step or finish compensation). Idempotent by construction.
  r.post('/workflows/:id/resume', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const w = (await pool.query('SELECT type, state FROM platform.workflows WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
    if (!w) throw new AppError(404, 'NOT_FOUND', 'Workflow not found');
    const def = defs[w.type]; if (!def) throw new AppError(409, 'UNKNOWN_WORKFLOW', 'No definition registered for this workflow type');
    const c = await pool.connect(); try { await audit(c, { actor: req.principal.id, requestId: req.id, action: 'workflow.resume', entity: 'workflow', entityId: id, detail: { from: w.state } }); } finally { c.release(); }
    res.json({ state: await resume(pool, id, def) });
  }));

  r.get('/jobs', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query); const status = req.query.status ? String(req.query.status) : null;
    res.json({ data: (await pool.query('SELECT id, queue, status, attempts, max_attempts, last_error, run_at, updated_at FROM platform.jobs WHERE ($1::text IS NULL OR status=$1) ORDER BY id DESC LIMIT $2 OFFSET $3', [status, limit, offset])).rows, page: { limit, offset } });
  }));
  r.post('/jobs/:id/retry', wrap(async (req, res) => {
    const id = Number(req.params.id); if (!Number.isInteger(id)) throw new AppError(422, 'VALIDATION', 'Invalid job id');
    if (!(await retryDeadJob(pool, id))) throw new AppError(409, 'INVALID_STATE', 'Only dead jobs can be retried');
    const c = await pool.connect(); try { await audit(c, { actor: req.principal.id, requestId: req.id, action: 'job.retry', entity: 'job', entityId: String(id) }); } finally { c.release(); }
    res.json({ status: 'queued' });
  }));

  r.get('/audit-logs', wrap(async (req, res) => {
    const { limit, offset } = pageParams(req.query);
    const q = parse(z.object({ entity: z.string().max(60).optional(), entityId: z.string().max(60).optional(), action: z.string().max(60).optional(), actor: uuid.optional() }), req.query);
    const rows = (await pool.query(`SELECT a.id, a.at, a.actor_id, u.email AS actor, a.request_id, a.action, a.entity, a.entity_id, a.detail FROM platform.audit_logs a LEFT JOIN platform.users u ON u.id=a.actor_id
      WHERE ($1::text IS NULL OR a.entity=$1) AND ($2::text IS NULL OR a.entity_id=$2) AND ($3::text IS NULL OR a.action=$3) AND ($4::uuid IS NULL OR a.actor_id=$4) ORDER BY a.id DESC LIMIT $5 OFFSET $6`,
      [q.entity ?? null, q.entityId ?? null, q.action ?? null, q.actor ?? null, limit, offset])).rows;
    res.json({ data: rows, page: { limit, offset } });
  }));
  return r;
}
