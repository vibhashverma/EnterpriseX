import { AppError, Db } from '../../db/pool';

export interface JLine { account: string; debit?: string; credit?: string; branchId?: string | null; departmentId?: string | null; memo?: string }
export interface Ctx { orgId: string; userId: string; requestId?: string }

/** Resolve a system account (inventory, grni, ap, bank, ...) by its system_key. */
export async function sysAccount(c: Db, orgId: string, key: string): Promise<string> {
  const r = await c.query('SELECT id FROM finance.accounts WHERE org_id=$1 AND system_key=$2', [orgId, key]);
  if (!r.rows[0]) throw new AppError(500, 'CONFIG_ERROR', `System account '${key}' is not configured`);
  return r.rows[0].id;
}

/**
 * Create and post a journal entry inside the caller's transaction.
 * `account` is a system key. Zero-value lines are dropped. Balance, period and
 * duplicate-source rules are enforced by PostgreSQL, not here.
 */
export async function postJournal(c: Db, ctx: Ctx, e: { date: string; description: string; sourceType: string; sourceId: string; lines: JLine[] }): Promise<string> {
  const lines = e.lines.filter((l) => Number(l.debit ?? 0) > 0 || Number(l.credit ?? 0) > 0);
  const id = (await c.query(
    `INSERT INTO finance.journal_entries (org_id, entry_date, description, source_type, source_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [ctx.orgId, e.date, e.description, e.sourceType, e.sourceId, ctx.userId])).rows[0].id;
  let n = 1;
  for (const l of lines) {
    await c.query(
      'INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit,branch_id,department_id,memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, n++, await sysAccount(c, ctx.orgId, l.account), l.debit ?? '0', l.credit ?? '0', l.branchId ?? null, l.departmentId ?? null, l.memo ?? null]);
  }
  await c.query("UPDATE finance.journal_entries SET status='posted', posted_by=$2 WHERE id=$1", [id, ctx.userId]);
  return id;
}

/** Reverse a posted entry with a mirrored entry (never edits or deletes the original). */
export async function reverseJournal(c: Db, ctx: Ctx, originalId: string, date: string, why: string): Promise<string> {
  const o = (await c.query("SELECT * FROM finance.journal_entries WHERE id=$1 AND org_id=$2 AND status='posted' FOR UPDATE", [originalId, ctx.orgId])).rows[0];
  if (!o) throw new AppError(404, 'NOT_FOUND', 'Posted journal entry not found');
  const id = (await c.query(
    `INSERT INTO finance.journal_entries (org_id, entry_date, description, source_type, reverses_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [ctx.orgId, date, `Reversal of ${o.number}: ${why}`, 'reversal', originalId, ctx.userId])).rows[0].id;
  await c.query(
    `INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit,branch_id,department_id,memo)
     SELECT $1,line_no,account_id,credit,debit,branch_id,department_id,memo FROM finance.journal_lines WHERE entry_id=$2`, [id, originalId]);
  await c.query("UPDATE finance.journal_entries SET status='posted', posted_by=$2 WHERE id=$1", [id, ctx.userId]);
  await c.query('UPDATE finance.journal_entries SET reversed_by_id=$2 WHERE id=$1', [originalId, id]);
  return id;
}

export async function journalIdFor(c: Db, orgId: string, sourceType: string, sourceId: string): Promise<string> {
  const r = await c.query('SELECT id FROM finance.journal_entries WHERE org_id=$1 AND source_type=$2 AND source_id=$3 AND reverses_id IS NULL', [orgId, sourceType, sourceId]);
  if (!r.rows[0]) throw new AppError(409, 'NO_JOURNAL', 'No journal entry exists for this document');
  return r.rows[0].id;
}
