import pg from 'pg';

// Dates stay as 'YYYY-MM-DD' strings; NUMERIC stays a string (pg default). Never parse money to float.
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.PoolClient;
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

export function createPool(url = process.env.DATABASE_URL ?? 'postgres://erp_admin@127.0.0.1:5442/enterprisex') {
  return new pg.Pool({ connectionString: url, max: 20, statement_timeout: 15000, idle_in_transaction_session_timeout: 30000 });
}

/** Run fn in one transaction. Rolls back on any error. */
export async function tx<T>(pool: pg.Pool, fn: (c: Db) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw translate(e);
  } finally { c.release(); }
}

/** Translate database errors into safe, typed application errors (no SQL, no stack). */
export function translate(e: unknown): unknown {
  if (e instanceof AppError) return e;
  const err = e as { code?: string; constraint?: string; message?: string };
  switch (err.code) {
    case '23505': return new AppError(409, 'DUPLICATE', 'A record with the same unique key already exists', { constraint: err.constraint });
    case '23514': return new AppError(422, 'CONSTRAINT_VIOLATION', 'A business rule was violated', { constraint: err.constraint });
    case '23503': return new AppError(422, 'INVALID_REFERENCE', 'Referenced record does not exist');
    case 'P0001': return new AppError(409, 'RULE_VIOLATION', err.message ?? 'Business rule violated'); // messages are our own, safe
    case 'P0002': return new AppError(500, 'CONFIG_ERROR', 'Missing configuration');
    default: return e;
  }
}

export async function audit(c: Db, a: { actor?: string | null; requestId?: string; action: string; entity: string; entityId?: string; before?: unknown; after?: unknown; detail?: unknown }) {
  await c.query(
    'INSERT INTO platform.audit_logs (actor_id, request_id, action, entity, entity_id, before, after, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [a.actor ?? null, a.requestId ?? null, a.action, a.entity, a.entityId ?? null, a.before ?? null, a.after ?? null, a.detail ?? null]);
}
