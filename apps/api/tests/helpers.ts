import pg from 'pg';
import { migrate } from '../src/db/migrate';
import { seedDemo } from '../src/db/seed';
import { createPool } from '../src/db/pool';
import { Ctx } from '../src/modules/finance/posting';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://erp_admin@127.0.0.1:5442/postgres';

/** Fresh migrated + seeded database per test file. */
export async function freshDb(name: string) {
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await a.query(`CREATE DATABASE ${name}`); await a.end();
  const url = ADMIN.replace(/\/postgres$/, `/${name}`);
  await migrate(url);
  const pool = createPool(url);
  const c = await pool.connect();
  await c.query('BEGIN'); const s = await seedDemo(c); await c.query('COMMIT'); c.release();
  const ctx = (userId: string): Ctx => ({ orgId: s.org, userId });
  return { pool, s, url, ctx };
}

/** Global invariants that must hold after every scenario. */
export async function assertInvariants(pool: pg.Pool, org: string) {
  const out: string[] = [];
  const tb = (await pool.query('SELECT coalesce(sum(debit),0) d, coalesce(sum(credit),0) c FROM finance.account_balances WHERE org_id=$1', [org])).rows[0];
  if (tb.d !== tb.c) out.push(`trial balance out of balance: ${tb.d} vs ${tb.c}`);
  const inv = (await pool.query(`SELECT (SELECT coalesce(sum(value),0) FROM inventory.stock_balances)::text AS stock,
      (SELECT coalesce(sum(value),0) FROM inventory.stock_movements)::text AS ledger,
      (SELECT balance::text FROM finance.account_balances WHERE org_id=$1 AND code='1200') AS gl`, [org])).rows[0];
  if (inv.stock !== inv.ledger) out.push(`stock balances ${inv.stock} != movement ledger ${inv.ledger}`);
  if (Number(inv.stock) !== Number(inv.gl)) out.push(`stock value ${inv.stock} != inventory GL ${inv.gl}`);
  const ap = (await pool.query(`SELECT (SELECT coalesce(sum(total - amount_paid),0) FROM procurement.vendor_invoices WHERE status IN ('posted','partially_paid'))::text AS sub,
      (SELECT (-balance)::text FROM finance.account_balances WHERE org_id=$1 AND code='2000') AS gl`, [org])).rows[0];
  if (Number(ap.sub) !== Number(ap.gl)) out.push(`AP subledger ${ap.sub} != AP GL ${ap.gl}`);
  const orphan = (await pool.query("SELECT count(*)::int n FROM platform.workflows WHERE state IN ('running','compensating') AND updated_at < now() - interval '1 hour'")).rows[0].n;
  if (orphan) out.push(`${orphan} stuck workflows`);
  return out;
}
