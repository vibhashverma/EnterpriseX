import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from '../src/db/migrate';

const ADMIN = process.env.TEST_ADMIN_URL ?? 'postgres://erp_admin@127.0.0.1:5442/postgres';
const DB = 'enterprisex_test_ledger';
const URL = ADMIN.replace(/\/postgres$/, `/${DB}`);
let c: pg.Client; let org: string; let cash: string; let rev: string; let parent: string;

async function entry(date: string, lines: [string, string, string][], src?: string) {
  const e = await c.query(`INSERT INTO finance.journal_entries (org_id, entry_date, description, source_type, source_id)
    VALUES ($1,$2,'t',$3,$4) RETURNING id`, [org, date, src ? 'doc' : 'manual', src ?? null]);
  let n = 1;
  for (const [acct, d, cr] of lines)
    await c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,$2,$3,$4,$5)', [e.rows[0].id, n++, acct, d, cr]);
  return e.rows[0].id as string;
}
const post = (id: string) => c.query("UPDATE finance.journal_entries SET status='posted' WHERE id=$1", [id]);

beforeAll(async () => {
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect();
  await a.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await a.query(`CREATE DATABASE ${DB}`); await a.end();
  await migrate(URL);
  c = new pg.Client({ connectionString: URL }); await c.connect();
  org = (await c.query("INSERT INTO platform.organizations (name) VALUES ('Test Org') RETURNING id")).rows[0].id;
  await c.query("INSERT INTO platform.number_sequences (org_id, doc_type, prefix) VALUES ($1,'JE','JE')", [org]);
  const acc = async (code: string, type: string, postable = true) =>
    (await c.query('INSERT INTO finance.accounts (org_id,code,name,type,is_postable) VALUES ($1,$2,$2,$3,$4) RETURNING id', [org, code, type, postable])).rows[0].id;
  cash = await acc('1000', 'asset'); rev = await acc('4000', 'revenue'); parent = await acc('1', 'asset', false);
  await c.query("INSERT INTO finance.periods (org_id,name,start_date,end_date) VALUES ($1,'2026-01','2026-01-01','2026-01-31')", [org]);
  await c.query("INSERT INTO finance.periods (org_id,name,start_date,end_date,status) VALUES ($1,'2025-12','2025-12-01','2025-12-31','closed')", [org]);
});
afterAll(async () => { await c?.end(); });

describe('ledger guarantees enforced by PostgreSQL', () => {
  it('posts a balanced entry and assigns a number', async () => {
    const id = await entry('2026-01-10', [[cash, '100.0000', '0'], [rev, '0', '100.0000']]);
    await post(id);
    const r = await c.query('SELECT status, number FROM finance.journal_entries WHERE id=$1', [id]);
    expect(r.rows[0]).toMatchObject({ status: 'posted', number: 'JE-000001' });
  });
  it('rejects an unbalanced entry', async () => {
    const id = await entry('2026-01-10', [[cash, '100', '0'], [rev, '0', '99.9999']]);
    await expect(post(id)).rejects.toThrow(/unbalanced/);
  });
  it('rejects fewer than two lines and invalid line shapes', async () => {
    const id = await entry('2026-01-10', [[cash, '5', '0']]);
    await expect(post(id)).rejects.toThrow(/at least two/);
    await expect(c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,9,$2,1,1)', [id, cash])).rejects.toThrow(/check/);
    await expect(c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,9,$2,-1,0)', [id, cash])).rejects.toThrow(/check/);
  });
  it('rejects posting into a closed period and into a missing period', async () => {
    const closed = await entry('2025-12-15', [[cash, '1', '0'], [rev, '0', '1']]);
    await expect(post(closed)).rejects.toThrow(/closed/);
    const none = await entry('2030-01-15', [[cash, '1', '0'], [rev, '0', '1']]);
    await expect(post(none)).rejects.toThrow(/no financial period/);
  });
  it('rejects non-postable (header) accounts', async () => {
    const id = await entry('2026-01-11', [[parent, '1', '0'], [rev, '0', '1']]);
    await expect(post(id)).rejects.toThrow(/non-postable/);
  });
  it('makes posted entries and their lines immutable', async () => {
    const id = await entry('2026-01-12', [[cash, '10', '0'], [rev, '0', '10']]); await post(id);
    await expect(c.query("UPDATE finance.journal_entries SET description='x' WHERE id=$1", [id])).rejects.toThrow(/immutable/);
    await expect(c.query('DELETE FROM finance.journal_entries WHERE id=$1', [id])).rejects.toThrow(/cannot be deleted/);
    await expect(c.query('UPDATE finance.journal_lines SET debit=99 WHERE entry_id=$1 AND line_no=1', [id])).rejects.toThrow(/immutable/);
    await expect(c.query('DELETE FROM finance.journal_lines WHERE entry_id=$1', [id])).rejects.toThrow(/immutable/);
    await expect(c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,3,$2,1,0)', [id, cash])).rejects.toThrow(/immutable/);
  });
  it('cannot create an entry directly as posted (bypass attempt)', async () => {
    await expect(c.query("INSERT INTO finance.journal_entries (org_id,entry_date,description,status) VALUES ($1,'2026-01-12','x','posted')", [org])).rejects.toThrow(/draft/);
  });
  it('prevents duplicate posting of the same source document', async () => {
    const src = '11111111-1111-1111-1111-111111111111';
    await entry('2026-01-13', [[cash, '1', '0'], [rev, '0', '1']], src);
    await expect(entry('2026-01-13', [[cash, '1', '0'], [rev, '0', '1']], src)).rejects.toThrow(/journal_one_per_source/);
  });
  it('allows a single reversal linked back to the original', async () => {
    const id = await entry('2026-01-14', [[cash, '7', '0'], [rev, '0', '7']]); await post(id);
    const rv = await c.query(`INSERT INTO finance.journal_entries (org_id,entry_date,description,reverses_id) VALUES ($1,'2026-01-14','rev',$2) RETURNING id`, [org, id]);
    await c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit) VALUES ($1,1,$2,0,7),($1,2,$3,7,0)', [rv.rows[0].id, cash, rev]);
    await post(rv.rows[0].id);
    await c.query('UPDATE finance.journal_entries SET reversed_by_id=$2 WHERE id=$1', [id, rv.rows[0].id]);
    await expect(c.query(`INSERT INTO finance.journal_entries (org_id,entry_date,description,reverses_id) VALUES ($1,'2026-01-14','rev2',$2)`, [org, id])).rejects.toThrow(/journal_one_reversal/);
  });
  it('trial balance always balances', async () => {
    const r = await c.query('SELECT sum(debit) d, sum(credit) c FROM finance.account_balances WHERE org_id=$1', [org]);
    expect(r.rows[0].d).toBe(r.rows[0].c);
    expect(Number(r.rows[0].d)).toBeGreaterThan(0);
  });
  it('audit log is append-only', async () => {
    await c.query("INSERT INTO platform.audit_logs (action, entity) VALUES ('t','t')");
    await expect(c.query("UPDATE platform.audit_logs SET action='x'")).rejects.toThrow(/not allowed/);
    await expect(c.query('DELETE FROM platform.audit_logs')).rejects.toThrow(/not allowed/);
  });
});

describe('migration runner', () => {
  it('is idempotent and rejects modified applied migrations and gaps', async () => {
    expect(await migrate(URL)).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    for (const f of ['001_platform.sql', '002_finance.sql'])
      writeFileSync(join(dir, f), readFileSync(join(__dirname, '../../../database/migrations', f), 'utf8') + (f.startsWith('002') ? '\n-- edited' : ''));
    await expect(migrate(URL, dir)).rejects.toThrow(/modified/);
    const gap = mkdtempSync(join(tmpdir(), 'gap-'));
    writeFileSync(join(gap, '001_a.sql'), 'select 1'); writeFileSync(join(gap, '003_c.sql'), 'select 1');
    await expect(migrate(URL, gap)).rejects.toThrow(/sequence/);
  });
});
