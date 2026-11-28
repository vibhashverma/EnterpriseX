import type { Pool } from 'pg';

export type Handler = (payload: Record<string, any>, job: { id: number; attempts: number }) => Promise<void>;

/** Postgres-backed job queue (Redis/BullMQ unavailable here; see DECISIONS D-03). At-least-once, so handlers must be idempotent. */
export async function enqueue(pool: Pool, queue: string, payload: object, dedupeKey?: string) {
  await pool.query('INSERT INTO platform.jobs (queue,payload,dedupe_key) VALUES ($1,$2,$3) ON CONFLICT (dedupe_key) DO NOTHING', [queue, payload, dedupeKey ?? null]);
}

export async function runJobs(pool: Pool, handlers: Record<string, Handler>, max = 20): Promise<{ done: number; retried: number; dead: number }> {
  const stats = { done: 0, retried: 0, dead: 0 };
  for (let n = 0; n < max; n++) {
    const claimed = (await pool.query(
      `UPDATE platform.jobs SET status='running', attempts=attempts+1, updated_at=now()
        WHERE id = (SELECT id FROM platform.jobs WHERE status='queued' AND run_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows[0];
    if (!claimed) break;
    try {
      const h = handlers[claimed.queue]; if (!h) throw new Error(`no handler for queue ${claimed.queue}`);
      await h(claimed.payload, { id: claimed.id, attempts: claimed.attempts });
      await pool.query("UPDATE platform.jobs SET status='done', last_error=NULL, updated_at=now() WHERE id=$1", [claimed.id]);
      stats.done++;
    } catch (e) {
      const dead = claimed.attempts >= claimed.max_attempts;
      await pool.query(`UPDATE platform.jobs SET status=$2, last_error=$3, run_at = now() + (power(2, attempts) || ' seconds')::interval, updated_at=now() WHERE id=$1`, [claimed.id, dead ? 'dead' : 'queued', String((e as Error).message).slice(0, 300)]);
      dead ? stats.dead++ : stats.retried++;
    }
  }
  return stats;
}

/** Jobs left 'running' by a crashed worker are returned to the queue. */
export async function reapStaleJobs(pool: Pool, olderThanSeconds = 300) {
  return (await pool.query("UPDATE platform.jobs SET status='queued', updated_at=now() WHERE status='running' AND updated_at < now() - ($1 || ' seconds')::interval", [String(olderThanSeconds)])).rowCount;
}

/** Controlled recovery of dead jobs (admin action). */
export async function retryDeadJob(pool: Pool, id: number) {
  return (await pool.query("UPDATE platform.jobs SET status='queued', attempts=0, run_at=now(), updated_at=now() WHERE id=$1 AND status='dead'", [id])).rowCount;
}

export const notificationHandler = (pool: Pool): Handler => async (payload, job) => {
  // SANDBOX email: records the message instead of sending; the unique key makes a re-run harmless.
  await pool.query("INSERT INTO platform.integration_logs (integration,direction,status,external_id,detail) VALUES ('email-sandbox','out','recorded',$1,$2) ON CONFLICT DO NOTHING", [`job-${job.id}`, payload]);
};
