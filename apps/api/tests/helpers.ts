import pg from 'pg';
import { migrate } from '../src/db/migrate';
import { seedDemo } from '../src/db/seed';
import { createPool } from '../src/db/pool';
import { Ctx } from '../src/modules/finance/posting';
import { tx } from '../src/db/pool';
import { receiveGoods } from '../src/modules/procurement/service';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://erp_admin@127.0.0.1:5442/postgres';

/** Fresh migrated + seeded database per test file. */
export async function freshDb(name: string) {
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  // CREATE DATABASE copies template1 and fails if another session is using it: serialise creation across parallel test files.
  await a.query('SELECT pg_advisory_lock(424242)');
  try { await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await a.query(`CREATE DATABASE ${name}`); }
  finally { await a.query('SELECT pg_advisory_unlock(424242)'); await a.end(); }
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
  const ar = (await pool.query(`SELECT (SELECT coalesce(sum(total - amount_paid),0) FROM sales.customer_invoices WHERE status IN ('posted','partially_paid'))::text AS sub,
      (SELECT balance::text FROM finance.account_balances WHERE org_id=$1 AND code='1100') AS gl`, [org])).rows[0];
  if (Number(ar.sub) !== Number(ar.gl)) out.push(`AR subledger ${ar.sub} != AR GL ${ar.gl}`);
  const res = (await pool.query(`SELECT count(*)::int n FROM inventory.stock_balances b WHERE b.qty < (SELECT coalesce(sum(r.qty),0) FROM inventory.reservations r WHERE r.item_id=b.item_id AND r.warehouse_id=b.warehouse_id AND r.status='active')`)).rows[0].n;
  if (res) out.push(`${res} item/warehouse pairs have more reserved than on hand`);
  const orphan = (await pool.query("SELECT count(*)::int n FROM platform.workflows WHERE state IN ('running','compensating') AND updated_at < now() - interval '1 hour'")).rows[0].n;
  if (orphan) out.push(`${orphan} stuck workflows`);
  return out;
}

/** Put stock on hand through the real P2P receipt path (so ledger, GL and stock all agree). */
export async function stockUp(env: Awaited<ReturnType<typeof freshDb>>, qty: string, price: string, item = env.s.items.widget) {
  const { s, pool } = env;
  const n = (await pool.query("SELECT platform.next_number($1,'PO') n", [s.org])).rows[0].n;
  const po = (await pool.query(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [s.org, n, s.vendor, s.hq, s.opsHq, s.whHq, s.users.proc])).rows[0].id;
  const line = (await pool.query('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,$3,$4) RETURNING id', [po, item, qty, price])).rows[0].id;
  return tx(pool, (c) => receiveGoods(c, env.ctx(s.users.wh), { poId: po, date: '2026-11-05', lines: [{ poLineId: line, qty }] }));
}
