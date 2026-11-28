import { Router } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { decimal, isoDate, pageParams, parse, uuid, wrap } from '../../middleware/http';
import { Principal, require as need, needModule } from '../../auth/security';
import { reverseJournal } from './posting';
import type { FinanceClient } from '../../integrations/financeClient';

// Accounts controlled by subledgers/stock: manual journals may not touch them (they would drift from their subledger).
const CONTROL_KEYS = ['ar', 'ap', 'grni', 'inventory', 'tax_input', 'tax_output'];

/** Branches a principal may see in branch-granular reports. null = org-wide. Department/warehouse-limited scopes are excluded on purpose. */
export function branchScope(p: Principal, perm: string): string[] | null {
  const ss = p.scopes.filter((s) => s.perms.includes(perm));
  if (ss.some((s) => s.branch === null && s.dept === null && s.wh === null)) return null;
  return [...new Set(ss.filter((s) => s.branch && s.dept === null && s.wh === null).map((s) => s.branch as string))];
}

export function financeRoutes(pool: Pool, fin: FinanceClient) {
  const r = Router();
  const ctx = (req: import('express').Request) => ({ orgId: req.principal.orgId, userId: req.principal.id, requestId: req.id });

  r.get('/accounts', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    res.json({ data: (await pool.query('SELECT id, code, name, type, is_postable, active, system_key FROM finance.accounts WHERE org_id=$1 ORDER BY code', [req.principal.orgId])).rows });
  }));
  r.post('/accounts', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const b = parse(z.object({ code: z.string().regex(/^[\w.-]{1,20}$/), name: z.string().min(1).max(120), type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']), isPostable: z.boolean().default(true) }), req.body);
    res.status(201).json(await tx(pool, async (c) => {
      const row = (await c.query('INSERT INTO finance.accounts (org_id,code,name,type,is_postable) VALUES ($1,$2,$3,$4,$5) RETURNING id, code, name, type', [req.principal.orgId, b.code, b.name, b.type, b.isPostable])).rows[0];
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'account.create', entity: 'account', entityId: row.id, after: row });
      return row;
    }));
  }));
  r.get('/tax-codes', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    res.json({ data: (await pool.query('SELECT id, code, name, rate::text, active FROM finance.tax_codes WHERE org_id=$1 ORDER BY code', [req.principal.orgId])).rows });
  }));

  r.get('/periods', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    res.json({ data: (await pool.query('SELECT id, name, start_date, end_date, status FROM finance.periods WHERE org_id=$1 ORDER BY start_date', [req.principal.orgId])).rows });
  }));
  r.post('/periods/:id/close', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post'); const id = parse(uuid, req.params.id);
    await tx(pool, async (c) => {
      const p = (await c.query('SELECT * FROM finance.periods WHERE id=$1 AND org_id=$2 FOR UPDATE', [id, req.principal.orgId])).rows[0];
      if (!p) throw new AppError(404, 'NOT_FOUND', 'Period not found');
      if (p.status === 'closed') throw new AppError(409, 'INVALID_STATE', 'Period is already closed');
      const drafts = (await c.query("SELECT count(*)::int n FROM finance.journal_entries WHERE org_id=$1 AND status='draft' AND entry_date BETWEEN $2 AND $3", [req.principal.orgId, p.start_date, p.end_date])).rows[0].n;
      if (drafts) throw new AppError(409, 'OPEN_DRAFTS', `${drafts} draft journal entries must be posted or discarded first`);
      await c.query("UPDATE finance.periods SET status='closed' WHERE id=$1", [id]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'period.close', entity: 'period', entityId: id, before: { status: 'open' }, after: { status: 'closed' } });
    });
    res.json({ status: 'closed' });
  }));
  r.post('/periods/:id/reopen', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post'); const id = parse(uuid, req.params.id);
    const b = parse(z.object({ reason: z.string().min(10).max(300) }), req.body);
    await tx(pool, async (c) => {
      const p = (await c.query('SELECT * FROM finance.periods WHERE id=$1 AND org_id=$2 FOR UPDATE', [id, req.principal.orgId])).rows[0];
      if (!p) throw new AppError(404, 'NOT_FOUND', 'Period not found');
      if (p.status !== 'closed') throw new AppError(409, 'INVALID_STATE', 'Period is not closed');
      await c.query("UPDATE finance.periods SET status='open' WHERE id=$1", [id]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'period.reopen', entity: 'period', entityId: id, detail: { reason: b.reason } });
    });
    res.json({ status: 'open' });
  }));

  r.get('/journal-entries/:id', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read'); const id = parse(uuid, req.params.id);
    const e = (await pool.query('SELECT * FROM finance.journal_entries WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
    if (!e) throw new AppError(404, 'NOT_FOUND', 'Journal entry not found');
    const lines = (await pool.query('SELECT l.line_no, a.code AS account, a.name, l.debit::text, l.credit::text, l.branch_id, l.memo FROM finance.journal_lines l JOIN finance.accounts a ON a.id=l.account_id WHERE l.entry_id=$1 ORDER BY l.line_no', [id])).rows;
    res.json({ ...e, lines });   // source_type/source_id give the drill-down link to the originating document
  }));

  r.post('/journal-entries', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const b = parse(z.object({ date: isoDate, description: z.string().min(3).max(200),
      lines: z.array(z.object({ account: z.string().max(20), debit: decimal().default('0'), credit: decimal().default('0'), branchId: uuid.optional(), memo: z.string().max(200).optional() })).min(2).max(200) }), req.body);
    const out = await tx(pool, async (c) => {
      const codes = [...new Set(b.lines.map((l) => l.account))];
      const accs = (await c.query('SELECT id, code, type, is_postable, active, system_key FROM finance.accounts WHERE org_id=$1 AND code = ANY($2)', [req.principal.orgId, codes])).rows;
      const byCode = new Map(accs.map((a) => [a.code, a]));
      const missing = codes.filter((k) => !byCode.has(k));
      if (missing.length) throw new AppError(422, 'UNKNOWN_ACCOUNT', 'Unknown account code(s)', { accounts: missing });
      const ctrl = accs.filter((a) => a.system_key && CONTROL_KEYS.includes(a.system_key)).map((a) => a.code);
      if (ctrl.length) throw new AppError(422, 'CONTROL_ACCOUNT', 'Control accounts cannot be posted manually; use the subledger document', { accounts: ctrl });
      // Friendly, itemised validation by the finance service when reachable; PostgreSQL remains the final enforcer.
      let validatedBy = 'database';
      try {
        const periods = (await c.query('SELECT name, start_date::text AS start, end_date::text AS "end", status FROM finance.periods WHERE org_id=$1', [req.principal.orgId])).rows;
        const v = await fin.call('/v1/journal/validate', { date: b.date, source: 'manual', lines: b.lines.map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })),
          accounts: Object.fromEntries(accs.map((a) => [a.code, { type: a.type, postable: a.is_postable, active: a.active }])), periods }, req.id);
        validatedBy = 'finance-service';
        if (!v.valid) throw new AppError(422, 'JOURNAL_INVALID', 'Journal failed validation', v.issues);
      } catch (e) { if (e instanceof AppError && e.code === 'JOURNAL_INVALID') throw e; /* service down: fall through to DB rules */ }
      const id = (await c.query("INSERT INTO finance.journal_entries (org_id,entry_date,description,source_type,created_by) VALUES ($1,$2,$3,'manual',$4) RETURNING id", [req.principal.orgId, b.date, b.description, req.principal.id])).rows[0].id;
      let n = 1;
      for (const l of b.lines) await c.query('INSERT INTO finance.journal_lines (entry_id,line_no,account_id,debit,credit,branch_id,memo) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, n++, byCode.get(l.account).id, l.debit, l.credit, l.branchId ?? null, l.memo ?? null]);
      await c.query("UPDATE finance.journal_entries SET status='posted', posted_by=$2 WHERE id=$1", [id, req.principal.id]);
      const number = (await c.query('SELECT number FROM finance.journal_entries WHERE id=$1', [id])).rows[0].number;
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'journal.post_manual', entity: 'journal_entry', entityId: id, detail: { number } });
      return { id: id as string, number: number as string, validatedBy };
    });
    res.status(201).json(out);
  }));

  r.post('/journal-entries/:id/reverse', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post'); const id = parse(uuid, req.params.id);
    const b = parse(z.object({ date: isoDate, reason: z.string().min(3).max(300) }), req.body);
    const out = await tx(pool, async (c) => {
      const e = (await c.query('SELECT source_type, reversed_by_id FROM finance.journal_entries WHERE id=$1 AND org_id=$2', [id, req.principal.orgId])).rows[0];
      if (!e) throw new AppError(404, 'NOT_FOUND', 'Journal entry not found');
      if (e.source_type !== 'manual') throw new AppError(409, 'USE_SOURCE_DOCUMENT', 'System-posted entries are reversed by reversing their source document');
      if (e.reversed_by_id) throw new AppError(409, 'INVALID_STATE', 'Entry is already reversed');
      const rid = await reverseJournal(c, ctx(req), id, b.date, b.reason);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'journal.reverse', entity: 'journal_entry', entityId: id, detail: { reversal: rid, reason: b.reason } });
      return { reversalId: rid };
    });
    res.status(201).json(out);
  }));

  r.get('/general-ledger', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    const q = parse(z.object({ account: z.string().max(20), from: isoDate.optional(), to: isoDate.optional() }), req.query);
    const { limit, offset } = pageParams(req.query);
    const acct = (await pool.query('SELECT id, code, name, type FROM finance.accounts WHERE org_id=$1 AND code=$2', [req.principal.orgId, q.account])).rows[0];
    if (!acct) throw new AppError(404, 'NOT_FOUND', 'Account not found');
    const rows = (await pool.query(
      `SELECT * FROM (SELECT e.id AS entry_id, e.number, e.entry_date, e.description, e.source_type, e.source_id, l.debit::text, l.credit::text,
              sum(l.debit - l.credit) OVER (ORDER BY e.entry_date, e.number, l.line_no)::text AS running_balance
         FROM finance.journal_lines l JOIN finance.journal_entries e ON e.id=l.entry_id AND e.status='posted' WHERE l.account_id=$1) t
        WHERE ($2::date IS NULL OR entry_date >= $2) AND ($3::date IS NULL OR entry_date <= $3) ORDER BY entry_date, number LIMIT $4 OFFSET $5`,
      [acct.id, q.from ?? null, q.to ?? null, limit, offset])).rows;
    res.json({ account: acct, data: rows, page: { limit, offset } });
  }));

  // ---- reports (computed by the finance-service from ledger lines the caller is allowed to see) ----
  async function ledgerPayload(req: import('express').Request) {
    // Ledger lines carry a branch only, so only branch-wide (or org-wide) scopes may see them; department/warehouse-limited users get nothing here.
    const scope = branchScope(req.principal, 'reporting:read');
    const lines = (await pool.query(
      `SELECT a.code AS account, e.entry_date::text AS date, l.debit::text, l.credit::text, l.branch_id::text AS branch FROM finance.journal_lines l
         JOIN finance.journal_entries e ON e.id=l.entry_id AND e.status='posted' JOIN finance.accounts a ON a.id=l.account_id
        WHERE a.org_id=$1 AND ($2::boolean OR l.branch_id = ANY($3::uuid[]))`, [req.principal.orgId, scope === null, scope ?? []])).rows;
    if (lines.length > 200000) throw new AppError(413, 'TOO_LARGE', 'Report too large; narrow the scope');
    const accounts = Object.fromEntries((await pool.query('SELECT code, name, type FROM finance.accounts WHERE org_id=$1', [req.principal.orgId])).rows.map((a) => [a.code, { name: a.name, type: a.type }]));
    return { accounts, lines };
  }
  r.get('/reports/:name', wrap(async (req, res) => {
    needModule(req.principal, 'reporting:read');
    const name = parse(z.enum(['trial-balance', 'profit-loss', 'balance-sheet']), req.params.name);
    const q = parse(z.object({ asOf: isoDate.optional(), from: isoDate.optional(), to: isoDate.optional() }), req.query);
    if (name === 'profit-loss' && !(q.from && q.to)) throw new AppError(422, 'VALIDATION', 'from and to are required');
    if (name === 'balance-sheet' && !q.asOf) throw new AppError(422, 'VALIDATION', 'asOf is required');
    res.json(await fin.call(`/v1/reports/${name}`, { ...(await ledgerPayload(req)), as_of: q.asOf, date_from: q.from, date_to: q.to }, req.id));
  }));
  r.get('/analytics/:domain', wrap(async (req, res) => {
    needModule(req.principal, 'reporting:read');
    const domain = parse(z.enum(['finance', 'inventory', 'procurement', 'sales']), req.params.domain);
    const q = parse(z.object({ from: isoDate, to: isoDate }), req.query);
    // Scope comes from the verified token on the server, never from client-supplied branch ids.
    res.json(await fin.call(`/v1/analytics/${domain}`, { org_id: req.principal.orgId, branch_ids: branchScope(req.principal, 'reporting:read'), date_from: q.from, date_to: q.to }, req.id));
  }));
  return r;
}
