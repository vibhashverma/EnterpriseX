import { Router } from 'express';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { AppError, audit, tx } from '../../db/pool';
import { isoDate, pageParams, parse, uuid, wrap } from '../../middleware/http';
import { can, needModule } from '../../auth/security';
import type { FinanceClient } from '../../integrations/financeClient';
import { enqueue } from '../../outbox/queue';
import { VendorApi, verifyWebhook } from './vendorApi';

const ALLOWED: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/csv': 'csv', 'text/plain': 'txt' };
const MAX_BYTES = 2 * 1024 * 1024;
const ENTITIES = { purchase_order: 'procurement.purchase_orders', vendor_invoice: 'procurement.vendor_invoices', goods_receipt: 'procurement.goods_receipts' } as const;

export function storageDir() { const d = resolve(process.env.STORAGE_DIR ?? '.storage'); mkdirSync(d, { recursive: true }); return d; }

/** Resolve the branch/department of the entity a document hangs off, so access follows the parent document's scope. */
async function parentScope(pool: Pool, orgId: string, entity: keyof typeof ENTITIES, id: string) {
  const sql = entity === 'purchase_order' ? 'SELECT branch_id, department_id, warehouse_id FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2'
    : entity === 'vendor_invoice' ? 'SELECT po.branch_id, po.department_id, po.warehouse_id FROM procurement.vendor_invoices i JOIN procurement.purchase_orders po ON po.id=i.po_id WHERE i.id=$1 AND i.org_id=$2'
    : 'SELECT po.branch_id, po.department_id, po.warehouse_id FROM procurement.goods_receipts g JOIN procurement.purchase_orders po ON po.id=g.po_id WHERE g.id=$1 AND g.org_id=$2';
  return (await pool.query(sql, [id, orgId])).rows[0] as { branch_id: string; department_id: string; warehouse_id: string } | undefined;
}

/** Rows of a CSV import: header-driven, per-row validation, never aborts the batch for one bad row. */
function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const rows: string[][] = []; let cur: string[] = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { cur.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; cur.push(f); f = ''; if (cur.some((x) => x.trim() !== '')) rows.push(cur); cur = []; }
    else f += ch;
  }
  cur.push(f); if (cur.some((x) => x.trim() !== '')) rows.push(cur);
  return { header: (rows.shift() ?? []).map((h) => h.trim().toLowerCase()), rows };
}

export function integrationRoutes(pool: Pool, fin: FinanceClient, vendorApi: VendorApi) {
  const r = Router();
  const org = (req: Request) => req.principal.orgId;

  // ---------------- documents (attachments) ----------------
  r.post('/documents', wrap(async (req, res) => {
    const b = parse(z.object({ entity: z.enum(['purchase_order', 'vendor_invoice', 'goods_receipt']), entityId: uuid, filename: z.string().min(1).max(120), contentType: z.string().max(60), contentBase64: z.string().max(3_000_000) }), req.body);
    const ext = ALLOWED[b.contentType]; if (!ext) throw new AppError(415, 'UNSUPPORTED_TYPE', 'Allowed types: pdf, png, jpeg, csv, txt');
    const buf = Buffer.from(b.contentBase64, 'base64');
    if (buf.length === 0) throw new AppError(422, 'VALIDATION', 'File is empty');
    if (buf.length > MAX_BYTES) throw new AppError(413, 'TOO_LARGE', `File must not exceed ${MAX_BYTES} bytes`);
    const sc = await parentScope(pool, org(req), b.entity, b.entityId);
    if (!sc || !can(req.principal, 'procurement:write', { branchId: sc.branch_id, departmentId: sc.department_id, warehouseId: sc.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Parent document not found');
    const sha = createHash('sha256').update(buf).digest('hex');
    const out = await tx(pool, async (c) => {
      const dup = (await c.query('SELECT id FROM platform.documents WHERE entity=$1 AND entity_id=$2 AND sha256=$3', [b.entity, b.entityId, sha])).rows[0];
      if (dup) return { id: dup.id as string, duplicate: true };
      const key = `${randomBytes(16).toString('hex')}.${ext}`;           // server-chosen name: the client filename never touches the filesystem
      writeFileSync(join(storageDir(), key), buf);
      const safeName = b.filename.replace(/[^\w.\- ]/g, '_');
      const id = (await c.query('INSERT INTO platform.documents (org_id,entity,entity_id,filename,content_type,size_bytes,sha256,storage_key,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
        [org(req), b.entity, b.entityId, safeName, b.contentType, buf.length, sha, key, req.principal.id])).rows[0].id;
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'document.upload', entity: b.entity, entityId: b.entityId, detail: { documentId: id, sha256: sha } });
      return { id: id as string, duplicate: false };
    });
    res.status(out.duplicate ? 200 : 201).json(out);
  }));
  const loadDoc = async (req: Request) => {
    const id = parse(uuid, req.params.id);
    const d = (await pool.query('SELECT * FROM platform.documents WHERE id=$1 AND org_id=$2', [id, org(req)])).rows[0];
    const sc = d && await parentScope(pool, org(req), d.entity, d.entity_id);
    if (!d || !sc || !can(req.principal, 'procurement:read', { branchId: sc.branch_id, departmentId: sc.department_id, warehouseId: sc.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Document not found');
    return d;
  };
  r.get('/documents/:id/download', wrap(async (req, res) => {
    const d = await loadDoc(req);
    const path = resolve(storageDir(), d.storage_key);
    if (!path.startsWith(storageDir() + sep)) throw new AppError(404, 'NOT_FOUND', 'Document not found');   // defence in depth against path tricks
    res.setHeader('Content-Type', d.content_type); res.setHeader('Content-Disposition', `attachment; filename="${d.filename}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(readFileSync(path));
  }));
  r.get('/documents', wrap(async (req, res) => {
    const q = parse(z.object({ entity: z.enum(['purchase_order', 'vendor_invoice', 'goods_receipt']), entityId: uuid }), req.query);
    const sc = await parentScope(pool, org(req), q.entity, q.entityId);
    if (!sc || !can(req.principal, 'procurement:read', { branchId: sc.branch_id, departmentId: sc.department_id, warehouseId: sc.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Parent document not found');
    res.json({ data: (await pool.query('SELECT id, filename, content_type, size_bytes, sha256, created_at FROM platform.documents WHERE entity=$1 AND entity_id=$2 ORDER BY created_at', [q.entity, q.entityId])).rows });
  }));

  // ---------------- vendor API (MOCK) ----------------
  r.get('/vendor-catalog/:vendorId', wrap(async (req, res) => {
    needModule(req.principal, 'procurement:read');
    const v = (await pool.query('SELECT code FROM procurement.vendors WHERE id=$1 AND org_id=$2', [parse(uuid, req.params.vendorId), org(req)])).rows[0];
    if (!v) throw new AppError(404, 'NOT_FOUND', 'Vendor not found');
    res.json({ mock: vendorApi.mocked, data: await vendorApi.catalog(v.code) });
  }));
  // Queue a send; the job is deduplicated per PO version and uses an idempotency key, so a retry can never create a second vendor order.
  r.post('/purchase-orders/:id/send', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const po = (await pool.query('SELECT * FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2', [id, org(req)])).rows[0];
    if (!po || !can(req.principal, 'procurement:write', { branchId: po.branch_id, departmentId: po.department_id })) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
    if (!['approved', 'partially_received'].includes(po.status)) throw new AppError(409, 'INVALID_STATE', 'Only approved purchase orders can be sent to the vendor');
    await enqueue(pool, 'vendor_po_send', { poId: id, requestId: req.id }, `vendor-send:${id}:v${po.version}`);
    res.status(202).json({ queued: true, mock: vendorApi.mocked });
  }));
  r.get('/purchase-orders/:id/acknowledgement', wrap(async (req, res) => {
    const id = parse(uuid, req.params.id);
    const po = (await pool.query('SELECT branch_id, department_id, warehouse_id FROM procurement.purchase_orders WHERE id=$1 AND org_id=$2', [id, org(req)])).rows[0];
    if (!po || !can(req.principal, 'procurement:read', { branchId: po.branch_id, departmentId: po.department_id, warehouseId: po.warehouse_id })) throw new AppError(404, 'NOT_FOUND', 'Purchase order not found');
    res.json({ mock: vendorApi.mocked, acknowledgement: (await pool.query('SELECT vendor_ref, status, updated_at FROM procurement.po_acknowledgements WHERE po_id=$1', [id])).rows[0] ?? null });
  }));

  // ---------------- accounting export / import ----------------
  r.get('/export/journal', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    const q = parse(z.object({ from: isoDate, to: isoDate, format: z.enum(['csv', 'json']).default('csv') }), req.query);
    const rows = (await pool.query(`SELECT e.number, e.entry_date::text AS date, e.description, a.code AS account, l.debit::text, l.credit::text
      FROM finance.journal_entries e JOIN finance.journal_lines l ON l.entry_id=e.id JOIN finance.accounts a ON a.id=l.account_id
      WHERE e.org_id=$1 AND e.status='posted' AND e.entry_date BETWEEN $2 AND $3 ORDER BY e.entry_date, e.number, l.line_no`, [org(req), q.from, q.to])).rows;
    const byNum = new Map<string, any>();
    for (const x of rows) { if (!byNum.has(x.number)) byNum.set(x.number, { number: x.number, date: x.date, description: x.description, lines: [] }); byNum.get(x.number).lines.push({ account: x.account, debit: x.debit, credit: x.credit }); }
    const body = await fin.call('/v1/export/journal', { entries: [...byNum.values()], format: q.format }, req.id);
    res.type(q.format === 'csv' ? 'text/csv' : 'application/json').send(typeof body === 'string' ? body : JSON.stringify(body));
  }));

  r.post('/import/bank-statement', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const b = parse(z.object({ csv: z.string().min(1).max(2_000_000) }), req.body);
    const parsed = await fin.call('/v1/import/bank-csv', { text: b.csv }, req.id);   // pure validation: safe to retry
    const batch = (await pool.query('SELECT gen_random_uuid() id')).rows[0].id; const errors = [...parsed.errors]; let inserted = 0;
    await tx(pool, async (c) => {
      for (const row of parsed.rows as { date: string; amount: string; reference: string }[]) {
        const r1 = await c.query('INSERT INTO finance.bank_statement_lines (org_id,batch_id,line_date,amount,reference) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [org(req), batch, row.date, row.amount, row.reference]);
        if (r1.rowCount) inserted++; else errors.push({ row: 0, field: 'row', message: `already imported: ${row.reference} ${row.date} ${row.amount}` });
      }
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'bank_statement.import', entity: 'bank_statement', entityId: batch, detail: { inserted, rejected: errors.length } });
    });
    res.status(errors.length && !inserted ? 422 : 201).json({ batchId: batch, inserted, rejected: errors.length, errors });
  }));

  r.post('/reconcile/bank', wrap(async (req, res) => {
    needModule(req.principal, 'finance:post');
    const bank = (await pool.query('SELECT id::text, line_date::text AS date, amount::text, reference FROM finance.bank_statement_lines WHERE org_id=$1 AND matched_doc_id IS NULL', [org(req)])).rows;
    const pays = (await pool.query(`SELECT id::text, payment_date::text AS date, (-amount)::text AS amount, number AS reference, 'vendor_payment' AS kind FROM procurement.vendor_payments WHERE org_id=$1 AND status='posted'
      AND id NOT IN (SELECT matched_doc_id FROM finance.bank_statement_lines WHERE matched_doc_id IS NOT NULL)
      UNION ALL SELECT id::text, receipt_date::text, amount::text, number, 'customer_receipt' FROM sales.customer_receipts WHERE org_id=$1 AND status='posted'
      AND id NOT IN (SELECT matched_doc_id FROM finance.bank_statement_lines WHERE matched_doc_id IS NOT NULL)`, [org(req)])).rows;
    const kind = new Map(pays.map((p) => [p.id, p.kind]));
    const result = await fin.call('/v1/reconcile/bank', { bank, payments: pays.map(({ kind: _k, ...p }) => p) }, req.id);
    await tx(pool, async (c) => {
      for (const m of result.matches) await c.query('UPDATE finance.bank_statement_lines SET matched_doc_type=$2, matched_doc_id=$3, matched_rule=$4 WHERE id=$1 AND matched_doc_id IS NULL', [m.bank_id, kind.get(m.payment_id), m.payment_id, m.rule]);
      await audit(c, { actor: req.principal.id, requestId: req.id, action: 'bank_reconciliation.run', entity: 'bank_statement', detail: { matched: result.matches.length, ambiguous: result.ambiguous.length } });
    });
    res.json({ matched: result.matches.length, ...result });
  }));
  r.get('/reconcile/subledgers', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read');
    const q = async (sub: string, gl: string, sign: string) => fin.call('/v1/reconcile/subledger', { subledger_total: (await pool.query(sub, [org(req)])).rows[0].s, gl_balance: (await pool.query(gl, [org(req)])).rows[0].s }, req.id);
    res.json({
      accounts_payable: await q("SELECT coalesce(sum(total-amount_paid),0)::text s FROM procurement.vendor_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid')", "SELECT (-balance)::text s FROM finance.account_balances WHERE org_id=$1 AND code='2000'", '-'),
      accounts_receivable: await q("SELECT coalesce(sum(total-amount_paid),0)::text s FROM sales.customer_invoices WHERE org_id=$1 AND status IN ('posted','partially_paid')", "SELECT balance::text s FROM finance.account_balances WHERE org_id=$1 AND code='1100'", '+'),
      inventory: await q("SELECT coalesce(sum(b.value),0)::text s FROM inventory.stock_balances b JOIN inventory.items i ON i.id=b.item_id WHERE i.org_id=$1", "SELECT balance::text s FROM finance.account_balances WHERE org_id=$1 AND code='1200'", '+'),
    });
  }));
  r.get('/bank-statement-lines', wrap(async (req, res) => {
    needModule(req.principal, 'finance:read'); const { limit, offset } = pageParams(req.query);
    res.json({ data: (await pool.query('SELECT id, line_date, amount::text, reference, matched_doc_type, matched_doc_id, matched_rule FROM finance.bank_statement_lines WHERE org_id=$1 ORDER BY line_date, id LIMIT $2 OFFSET $3', [org(req), limit, offset])).rows, page: { limit, offset } });
  }));

  // Master-data imports with row-level error reports. Valid rows are committed together; invalid/duplicate rows are reported, not fatal.
  const importer = async (req: Request, kind: 'vendors' | 'items') => {
    needModule(req.principal, kind === 'vendors' ? 'procurement:write' : 'inventory:write');
    const b = parse(z.object({ csv: z.string().min(1).max(1_000_000) }), req.body);
    const { header, rows } = parseCsv(b.csv);
    const need = kind === 'vendors' ? ['code', 'name'] : ['sku', 'name', 'uom'];
    if (need.some((h) => !header.includes(h))) throw new AppError(422, 'BAD_HEADER', `Header must include: ${need.join(', ')}`);
    if (rows.length > 5000) throw new AppError(413, 'TOO_LARGE', 'At most 5000 rows per import');
    const errors: { row: number; field: string; message: string }[] = []; let inserted = 0;
    await tx(pool, async (c) => {
      for (let i = 0; i < rows.length; i++) {
        const row = Object.fromEntries(header.map((h, k) => [h, (rows[i][k] ?? '').trim()])); const n = i + 2;
        const schema = kind === 'vendors'
          ? z.object({ code: z.string().min(1).max(20), name: z.string().min(1).max(200), email: z.string().email().or(z.literal('')).optional(), payment_terms_days: z.string().regex(/^\d{1,3}$/).optional().or(z.literal('')) })
          : z.object({ sku: z.string().min(1).max(40), name: z.string().min(1).max(200), uom: z.string().min(1).max(10), standard_price: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/).optional().or(z.literal('')) });
        const v = schema.safeParse(row);
        if (!v.success) { for (const is of v.error.issues) errors.push({ row: n, field: String(is.path[0]), message: is.message }); continue; }
        await c.query('SAVEPOINT r');
        try {
          if (kind === 'vendors') await c.query('INSERT INTO procurement.vendors (org_id,code,name,email,payment_terms_days,created_by) VALUES ($1,$2,$3,$4,$5,$6)', [org(req), row.code, row.name, row.email || null, row.payment_terms_days || 30, req.principal.id]);
          else await c.query('INSERT INTO inventory.items (org_id,sku,name,uom,standard_price) VALUES ($1,$2,$3,$4,$5)', [org(req), row.sku, row.name, row.uom, row.standard_price || 0]);
          inserted++;
        } catch (e) {
          await c.query('ROLLBACK TO SAVEPOINT r');
          const code = (e as { code?: string }).code;
          errors.push({ row: n, field: kind === 'vendors' ? 'code' : 'sku', message: code === '23505' ? 'duplicate' : code === '23503' ? 'unknown reference (e.g. uom)' : 'rejected' });
        }
      }
      await audit(c, { actor: req.principal.id, requestId: req.id, action: `import.${kind}`, entity: kind, detail: { inserted, rejected: errors.length } });
    });
    return { inserted, rejected: errors.length, errors };
  };
  r.post('/import/vendors', wrap(async (req, res) => { res.status(201).json(await importer(req, 'vendors')); }));
  r.post('/import/items', wrap(async (req, res) => { res.status(201).json(await importer(req, 'items')); }));

  r.get('/logs', wrap(async (req, res) => {
    needModule(req.principal, 'admin:manage'); const { limit, offset } = pageParams(req.query);
    res.json({ data: (await pool.query('SELECT id, integration, direction, status, external_id, at FROM platform.integration_logs ORDER BY id DESC LIMIT $1 OFFSET $2', [limit, offset])).rows, page: { limit, offset } });
  }));
  return r;
}

/** Unauthenticated-by-JWT inbound webhook; authenticated solely by HMAC signature. Idempotent per event id. */
export function vendorWebhookRoute(pool: Pool) {
  const r = Router();
  r.post('/vendor-webhook', wrap(async (req, res) => {
    const raw: string = (req as any).rawBody?.toString('utf8') ?? '';
    verifyWebhook(process.env.WEBHOOK_SECRET ?? 'change-me-webhook-secret', { signature: req.header('x-signature'), timestamp: req.header('x-timestamp') }, raw);
    const b = parse(z.object({ eventId: z.string().min(8).max(80), type: z.enum(['po.acknowledged', 'po.rejected', 'po.shipped']), poNumber: z.string().max(40), vendorRef: z.string().max(60) }), req.body);
    const out = await tx(pool, async (c) => {
      const first = await c.query("INSERT INTO platform.integration_logs (integration,direction,status,external_id,detail) VALUES ('vendor-webhook','in','processed',$1,$2) ON CONFLICT DO NOTHING RETURNING 1", [b.eventId, { type: b.type, po: b.poNumber }]);
      if (!first.rowCount) return { duplicate: true };                     // same event delivered again: no further effect
      const po = (await c.query('SELECT id FROM procurement.purchase_orders WHERE number=$1', [b.poNumber])).rows[0];
      if (!po) throw new AppError(404, 'NOT_FOUND', 'Unknown purchase order');
      const status = b.type === 'po.acknowledged' ? 'acknowledged' : b.type === 'po.rejected' ? 'rejected' : 'shipped';
      await c.query('INSERT INTO procurement.po_acknowledgements (po_id,vendor_ref,status) VALUES ($1,$2,$3) ON CONFLICT (po_id) DO UPDATE SET status=EXCLUDED.status, vendor_ref=EXCLUDED.vendor_ref, updated_at=now()', [po.id, b.vendorRef, status]);
      await audit(c, { action: `vendor_webhook.${b.type}`, entity: 'purchase_order', entityId: po.id, detail: { eventId: b.eventId } });
      return { duplicate: false, status };
    });
    res.json(out);
  }));
  return r;
}
