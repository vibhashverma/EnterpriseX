import type { Pool } from 'pg';
import { AppError, Db, tx } from '../db/pool';

/** Retryable failure (timeout, deadlock, dependency outage). Never used for non-idempotent actions without a key. */
export class TransientError extends Error {}
/** Test hook: simulates the process dying mid-step (transaction is lost, nothing is recorded). */
export class CrashSignal extends Error {}

export interface WfRow { id: string; org_id: string; type: string; subject_id: string; correlation_id: string; state: string; step: string; context: Record<string, any>; attempts: number }
export interface Step {
  name: string;
  /** Runs inside the step transaction; business change + journal + step record commit together. */
  run(c: Db, wf: WfRow): Promise<Record<string, unknown>>;
  /** Reverses this step with compensating documents. Absent => cannot be undone (e.g. external send). */
  compensate?(c: Db, wf: WfRow): Promise<void>;
  /** Steps after money has moved: failures are retried then parked as 'stuck' (never auto-unwound). */
  noAutoCompensate?: boolean;
}
export interface WorkflowDef { type: string; steps: Step[]; maxAttempts?: number }
export interface Hooks { beforeCommit?(step: string, phase: 'run' | 'compensate'): void | Promise<void> }

export async function startWorkflow(pool: Pool, def: WorkflowDef, orgId: string, subjectId: string, input: Record<string, unknown>, correlationId: string) {
  return tx(pool, async (c) => {
    const r = await c.query(
      `INSERT INTO platform.workflows (org_id,type,subject_id,correlation_id,step,context) VALUES ($1,$2,$3,$4,'start',$5)
       ON CONFLICT (type, subject_id) DO NOTHING RETURNING id`, [orgId, def.type, subjectId, correlationId, input]);
    if (r.rows[0]) return { id: r.rows[0].id as string, created: true };
    return { id: (await c.query('SELECT id FROM platform.workflows WHERE type=$1 AND subject_id=$2', [def.type, subjectId])).rows[0].id as string, created: false };
  });
}

const isTransient = (e: unknown) => e instanceof TransientError || ['40001', '40P01', '57014', '08006', 'ECONNRESET'].includes((e as { code?: string }).code ?? '');

async function emit(c: Db, wf: WfRow, topic: string, payload: object) {
  await c.query('INSERT INTO platform.outbox_events (topic,payload,correlation_id) VALUES ($1,$2,$3)', [topic, { workflowId: wf.id, subjectId: wf.subject_id, ...payload }, wf.correlation_id]);
}

/** Advance a workflow until it completes, fails, is parked, or a crash is simulated. Safe to call repeatedly / concurrently. */
export async function advance(pool: Pool, wfId: string, def: WorkflowDef, hooks: Hooks = {}): Promise<string> {
  const max = def.maxAttempts ?? 3;
  for (;;) {
    let failed: { step: Step; err: unknown } | null = null;
    const state = await tx(pool, async (c) => {
      const wf = (await c.query('SELECT * FROM platform.workflows WHERE id=$1 FOR UPDATE', [wfId])).rows[0] as WfRow | undefined;   // serialises concurrent workers
      if (!wf) throw new AppError(404, 'NOT_FOUND', 'Workflow not found');
      if (wf.state !== 'running') return wf.state;
      const done = new Set((await c.query("SELECT step FROM platform.workflow_steps WHERE workflow_id=$1 AND outcome='done'", [wfId])).rows.map((r) => r.step));
      const next = def.steps.find((s) => !done.has(s.name));
      if (!next) {
        await c.query("UPDATE platform.workflows SET state='completed', step='done', updated_at=now() WHERE id=$1", [wfId]);
        await emit(c, wf, `${def.type}.completed`, {}); return 'completed';
      }
      await c.query('SAVEPOINT step');
      try {
        const result = await next.run(c, wf);
        await hooks.beforeCommit?.(next.name, 'run');
        await c.query("INSERT INTO platform.workflow_steps (workflow_id, step, outcome, detail) VALUES ($1,$2,'done',$3)", [wfId, next.name, result]);
        await c.query('UPDATE platform.workflows SET context = context || $2::jsonb, step=$3, attempts=0, last_error=NULL, updated_at=now() WHERE id=$1', [wfId, { [next.name]: result }, next.name]);
        await emit(c, wf, `${def.type}.step_completed`, { step: next.name, result });
        return 'continue';
      } catch (e) {
        if (e instanceof CrashSignal) throw e;
        await c.query('ROLLBACK TO SAVEPOINT step');   // the failed step's partial work is discarded; earlier steps stay committed
        failed = { step: next, err: e };
        return 'failed';
      }
    });
    if (state === 'continue') continue;
    if (state !== 'failed' || !failed) return state;

    const { step, err } = failed as { step: Step; err: unknown };
    const msg = err instanceof AppError || err instanceof TransientError ? err.message : ((err as { message?: string }).message ?? 'error').slice(0, 300);
    const verdict = await tx(pool, async (c) => {
      const wf = (await c.query('SELECT * FROM platform.workflows WHERE id=$1 FOR UPDATE', [wfId])).rows[0] as WfRow;
      const attempts = wf.attempts + 1;
      if (isTransient(err) && attempts < max) {
        await c.query('UPDATE platform.workflows SET attempts=$2, last_error=$3, updated_at=now() WHERE id=$1', [wfId, attempts, msg]);
        return 'retry';
      }
      if (step.noAutoCompensate || isTransient(err)) {   // exhausted retries or post-payment step: park for a human, do not unwind money blindly
        await c.query("UPDATE platform.workflows SET state='stuck', attempts=$2, last_error=$3, step=$4, updated_at=now() WHERE id=$1", [wfId, attempts, msg, step.name]);
        await emit(c, wf, `${def.type}.stuck`, { step: step.name, error: msg }); return 'stuck';
      }
      await c.query("INSERT INTO platform.workflow_steps (workflow_id, step, outcome, detail) VALUES ($1,$2,'failed',$3) ON CONFLICT DO NOTHING", [wfId, step.name, { error: msg }]);
      await c.query("UPDATE platform.workflows SET state='compensating', last_error=$2, step=$3, updated_at=now() WHERE id=$1", [wfId, msg, step.name]);
      return 'compensate';
    });
    if (verdict === 'retry') continue;
    if (verdict === 'stuck') return 'stuck';
    return compensate(pool, wfId, def, hooks);
  }
}

/** Undo completed steps in reverse order, each in its own transaction, using compensating documents only. */
export async function compensate(pool: Pool, wfId: string, def: WorkflowDef, hooks: Hooks = {}): Promise<string> {
  for (;;) {
    const r = await tx(pool, async (c) => {
      const wf = (await c.query('SELECT * FROM platform.workflows WHERE id=$1 FOR UPDATE', [wfId])).rows[0] as WfRow;
      if (!['compensating'].includes(wf.state)) return wf.state;
      const rows = (await c.query('SELECT step, outcome FROM platform.workflow_steps WHERE workflow_id=$1', [wfId])).rows;
      const done = rows.filter((x) => x.outcome === 'done').map((x) => x.step as string);
      const undone = new Set(rows.filter((x) => x.outcome === 'compensated').map((x) => x.step as string));
      const target = [...def.steps].reverse().find((s) => done.includes(s.name) && !undone.has(s.name));
      if (!target) { await c.query("UPDATE platform.workflows SET state='compensated', updated_at=now() WHERE id=$1", [wfId]); await emit(c, wf, `${def.type}.compensated`, {}); return 'compensated'; }
      if (!target.compensate) { await c.query("UPDATE platform.workflows SET state='stuck', last_error=$2, updated_at=now() WHERE id=$1", [wfId, `step '${target.name}' cannot be compensated automatically`]); return 'stuck'; }
      await target.compensate(c, wf);
      await hooks.beforeCommit?.(target.name, 'compensate');
      await c.query("INSERT INTO platform.workflow_steps (workflow_id, step, outcome) VALUES ($1,$2,'compensated')", [wfId, target.name]);
      await emit(c, wf, `${def.type}.step_compensated`, { step: target.name });
      return 'continue';
    }).catch(async (e) => {
      if (e instanceof CrashSignal) throw e;
      await pool.query("UPDATE platform.workflows SET state='stuck', last_error=$2, updated_at=now() WHERE id=$1", [wfId, String((e as Error).message).slice(0, 300)]);
      return 'stuck';
    });
    if (r !== 'continue') return r;
  }
}

/** Controlled recovery: an operator (or the watchdog) re-opens a stuck/failed workflow for another run. */
export async function resume(pool: Pool, wfId: string, def: WorkflowDef, hooks: Hooks = {}) {
  const st = await tx(pool, async (c) => {
    const wf = (await c.query('SELECT * FROM platform.workflows WHERE id=$1 FOR UPDATE', [wfId])).rows[0];
    if (!wf) throw new AppError(404, 'NOT_FOUND', 'Workflow not found');
    if (wf.state === 'stuck') {
      const comp = (await c.query("SELECT 1 FROM platform.workflow_steps WHERE workflow_id=$1 AND outcome='failed'", [wfId])).rowCount;
      await c.query('UPDATE platform.workflows SET state=$2, attempts=0, updated_at=now() WHERE id=$1', [wfId, comp ? 'compensating' : 'running']);
    }
    return (await c.query('SELECT state FROM platform.workflows WHERE id=$1', [wfId])).rows[0].state as string;
  });
  if (st === 'compensating') return compensate(pool, wfId, def, hooks);
  return advance(pool, wfId, def, hooks);
}

/** Watchdog: re-drive workflows that were left 'running' (e.g. worker crashed) for longer than staleSeconds. */
export async function resumeStale(pool: Pool, defs: Record<string, WorkflowDef>, staleSeconds = 60) {
  const rows = (await pool.query("SELECT id, type, state FROM platform.workflows WHERE state IN ('running','compensating') AND updated_at < now() - ($1 || ' seconds')::interval", [String(staleSeconds)])).rows;
  const out: Record<string, string> = {};
  for (const w of rows) { const d = defs[w.type]; if (d) out[w.id] = w.state === 'compensating' ? await compensate(pool, w.id, d) : await advance(pool, w.id, d); }
  return out;
}
