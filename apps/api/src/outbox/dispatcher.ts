import type { Pool } from 'pg';
import { Db, tx } from '../db/pool';

export type Consumer = (c: Db, e: { eventId: string; topic: string; payload: Record<string, any>; correlationId: string | null }) => Promise<void>;

/**
 * Transactional-outbox relay. Rows are claimed with SKIP LOCKED so several workers can run;
 * each consumer's effect and its dedupe marker commit together => duplicate delivery has no extra effect.
 */
export async function dispatchOutbox(pool: Pool, consumers: Record<string, Consumer>, batch = 50): Promise<number> {
  return tx(pool, async (c) => {
    const rows = (await c.query('SELECT * FROM platform.outbox_events WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED', [batch])).rows;
    for (const e of rows) {
      for (const [name, fn] of Object.entries(consumers)) {
        const first = await c.query('INSERT INTO platform.processed_events (consumer, event_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING 1', [name, e.event_id]);
        if (first.rowCount) await fn(c, { eventId: e.event_id, topic: e.topic, payload: e.payload, correlationId: e.correlation_id });
      }
      await c.query('UPDATE platform.outbox_events SET dispatched_at = now() WHERE id=$1', [e.id]);
    }
    return rows.length;
  });
}

/** Default consumer: turns workflow events into sandbox notification jobs (dedupe by event id). */
export const notifyConsumer: Consumer = async (c, e) => {
  if (!/\.(completed|stuck|compensated)$/.test(e.topic)) return;
  await c.query("INSERT INTO platform.jobs (queue,payload,dedupe_key) VALUES ('notification',$1,$2) ON CONFLICT (dedupe_key) DO NOTHING", [{ topic: e.topic, workflowId: e.payload.workflowId, correlationId: e.correlationId }, `notif:${e.eventId}`]);
};
