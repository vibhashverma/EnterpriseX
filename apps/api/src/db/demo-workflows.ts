/**
 * Creates two real purchase-to-pay workflow runs in a demo database so the Workflow monitor has genuine content to show:
 *   1. a run whose three-way match fails after the goods receipt  -> automatically COMPENSATED (receipt reversed)
 *   2. a run whose bank export (mock) is down after payment        -> parked as STUCK (payment kept), recoverable from the admin UI
 * Usage: tsx src/db/demo-workflows.ts <database>
 */
import pg from 'pg';
import { createPool } from './pool';
import { advance, startWorkflow } from '../workflows/engine';
import { p2pWorkflow } from '../workflows/p2p';

const dbName = process.argv[2] ?? 'enterprisex';
const adminUrl = process.env.DEMO_ADMIN_URL ?? 'postgres://erp_admin@127.0.0.1:5442/postgres';
const pool = createPool(adminUrl.replace(/\/postgres$/, `/${dbName}`));
const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;

const org = (await q('SELECT id FROM platform.organizations LIMIT 1'))[0].id;
const user = async (email: string) => (await q('SELECT id FROM platform.users WHERE email=$1', [email]))[0].id;
const [proc, wh, fin] = [await user('proc@acme.test'), await user('warehouse@acme.test'), await user('finance@acme.test')];
const ref = (await q(`SELECT (SELECT id FROM procurement.vendors WHERE code='V001') vendor, (SELECT id FROM platform.branches WHERE code='HQ') branch,
  (SELECT d.id FROM platform.departments d JOIN platform.branches b ON b.id=d.branch_id WHERE b.code='HQ' AND d.code='OPS') dept, (SELECT w.id FROM platform.warehouses w WHERE w.code='WH-HQ') wh,
  (SELECT id FROM inventory.items WHERE sku='WID-001') item`))[0];

async function approvedPo(qty: string, price: string) {
  const n = (await q("SELECT platform.next_number($1,'PO') n", [org]))[0].n;
  const po = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [org, n, ref.vendor, ref.branch, ref.dept, ref.wh, proc]))[0].id;
  const line = (await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price) VALUES ($1,1,$2,$3,$4) RETURNING id', [po, ref.item, qty, price]))[0].id;
  return { po, line, n };
}
const input = (p: { po: string; line: string }, no: string, price: string) => ({ poId: p.po, date: '2026-11-20', compensationDate: '2026-11-21', receipt: { lines: [{ poLineId: p.line, qty: '10' }] },
  invoice: { vendorInvoiceNo: no, lines: [{ poLineId: p.line, qty: '10', unitPrice: price }] }, actors: { receiver: wh, invoicer: proc, payer: fin } });

let exporterDown = false;
const def = p2pWorkflow(pool, { async send() { if (exporterDown) throw new Error('bank gateway timeout'); } });

const a = await approvedPo('10', '10');
const wa = await startWorkflow(pool, def, org, a.po, input(a, 'DEMO-MISMATCH-1', '13'), 'demo-compensated');          // price 13 vs PO 10 -> match exception
console.log(a.n, 'workflow ->', await advance(pool, wa.id, def));
const b = await approvedPo('10', '10');
exporterDown = true;
const wb = await startWorkflow(pool, def, org, b.po, input(b, 'DEMO-EXPORT-1', '10'), 'demo-stuck');
console.log(b.n, 'workflow ->', await advance(pool, wb.id, def));
await pool.end(); void pg;
