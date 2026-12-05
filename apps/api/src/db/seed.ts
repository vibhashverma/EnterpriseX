import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import pg from 'pg';

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pw, salt, 32).toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [, saltHex, hashHex] = stored.split('$');
  const h = scryptSync(pw, Buffer.from(saltHex, 'hex'), 32);
  const want = Buffer.from(hashHex, 'hex');
  return h.length === want.length && timingSafeEqual(h, want);
}

// Synthetic demo credential. The default is public (it is in the repository), so any reachable deployment must set DEMO_PASSWORD.
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Demo#Pass123';

export const PERMISSIONS: Record<string, string[]> = {
  procurement_officer: ['procurement:read', 'procurement:write', 'inventory:read', 'reporting:read'],
  warehouse_operator: ['inventory:read', 'inventory:write', 'procurement:read', 'sales:read'],   // sales:read: pick lists and shipments for their warehouse
  sales_user: ['sales:read', 'sales:write', 'inventory:read'],
  finance_officer: ['finance:read', 'finance:post', 'procurement:read', 'sales:read', 'inventory:read', 'reporting:read', 'procurement:pay'],
  department_manager: ['approvals:decide', 'procurement:read', 'reporting:read'],
  erp_admin: ['admin:manage', 'procurement:read', 'inventory:read', 'sales:read', 'finance:read', 'reporting:read'],
};

/** Synthetic demo / test data: 1 org, 2 branches, 4 departments, 2 warehouses, 6 users (one per role), chart of accounts, periods. */
export async function seedDemo(c: pg.ClientBase) {
  const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, p)).rows;
  const org = (await q("INSERT INTO platform.organizations (name) VALUES ('Acme Trading (Synthetic)') RETURNING id"))[0].id;
  const br = async (code: string, name: string) => (await q('INSERT INTO platform.branches (org_id,code,name) VALUES ($1,$2,$3) RETURNING id', [org, code, name]))[0].id;
  const hq = await br('HQ', 'Head Office'), west = await br('WEST', 'West Branch');
  const dep = async (b: string, code: string, name: string, budget: string) => (await q('INSERT INTO platform.departments (branch_id,code,name,budget) VALUES ($1,$2,$3,$4) RETURNING id', [b, code, name, budget]))[0].id;
  const opsHq = await dep(hq, 'OPS', 'Operations', '500000'), salesHq = await dep(hq, 'SAL', 'Sales', '200000'), opsWest = await dep(west, 'OPS', 'Operations', '300000');
  const wh = async (b: string, code: string, name: string) => (await q('INSERT INTO platform.warehouses (branch_id,code,name) VALUES ($1,$2,$3) RETURNING id', [b, code, name]))[0].id;
  const whHq = await wh(hq, 'WH-HQ', 'HQ Warehouse'), whWest = await wh(west, 'WH-W', 'West Warehouse');

  for (const [code, name] of [['procurement_officer', 'Procurement Officer'], ['warehouse_operator', 'Warehouse Operator'], ['sales_user', 'Sales User'],
    ['finance_officer', 'Finance Officer'], ['department_manager', 'Department Manager'], ['erp_admin', 'ERP Administrator']])
    await q('INSERT INTO platform.roles VALUES ($1,$2)', [code, name]);
  for (const [r, ps] of Object.entries(PERMISSIONS)) for (const p of ps) await q('INSERT INTO platform.role_permissions VALUES ($1,$2)', [r, p]);

  const user = async (email: string, name: string) => (await q('INSERT INTO platform.users (org_id,email,full_name,password_hash) VALUES ($1,$2,$3,$4) RETURNING id', [org, email, name, hashPassword(DEMO_PASSWORD)]))[0].id;
  const u = {
    proc: await user('proc@acme.test', 'Priya Procure'), wh: await user('warehouse@acme.test', 'Wes Warehouse'), sales: await user('sales@acme.test', 'Sam Sales'),
    fin: await user('finance@acme.test', 'Fiona Finance'), mgr: await user('manager@acme.test', 'Max Manager'), admin: await user('admin@acme.test', 'Ada Admin'),
    mgr2: await user('director@acme.test', 'Dana Director'),
  };
  const scope = (uid: string, role: string, b: string | null, d: string | null, w: string | null, lim: string | null) =>
    q('INSERT INTO platform.user_scopes (user_id,role_code,branch_id,department_id,warehouse_id,approval_limit) VALUES ($1,$2,$3,$4,$5,$6)', [uid, role, b, d, w, lim]);
  await scope(u.proc, 'procurement_officer', hq, opsHq, null, null);
  await scope(u.wh, 'warehouse_operator', hq, null, whHq, null);
  await scope(u.sales, 'sales_user', hq, salesHq, whHq, null);
  await scope(u.fin, 'finance_officer', null, null, null, null);
  await scope(u.mgr, 'department_manager', hq, opsHq, null, '10000');       // manager limit 10,000
  await scope(u.mgr2, 'department_manager', null, null, null, '1000000');   // director limit 1,000,000
  await scope(u.admin, 'erp_admin', null, null, null, null);
  await q("INSERT INTO platform.approval_rules (org_id,doc_type,min_amount,required_role) VALUES ($1,'purchase_order',0,'department_manager')", [org]);

  const acct = async (code: string, name: string, type: string, key: string | null = null) =>
    (await q('INSERT INTO finance.accounts (org_id,code,name,type,system_key) VALUES ($1,$2,$3,$4,$5) RETURNING id', [org, code, name, type, key]))[0].id;
  const a = {
    bank: await acct('1000', 'Bank', 'asset', 'bank'), ar: await acct('1100', 'Accounts Receivable', 'asset', 'ar'),
    inventory: await acct('1200', 'Inventory', 'asset', 'inventory'), taxIn: await acct('1300', 'Input Tax', 'asset', 'tax_input'),
    ap: await acct('2000', 'Accounts Payable', 'liability', 'ap'), grni: await acct('2100', 'Goods Received Not Invoiced', 'liability', 'grni'),
    taxOut: await acct('2200', 'Output Tax', 'liability', 'tax_output'), equity: await acct('3000', 'Owner Equity', 'equity', 'equity'),
    revenue: await acct('4000', 'Sales Revenue', 'revenue', 'sales_revenue'), cogs: await acct('5000', 'Cost of Goods Sold', 'expense', 'cogs'),
    ppv: await acct('5100', 'Purchase Price Variance', 'expense', 'ppv'), adj: await acct('5200', 'Inventory Adjustments', 'expense', 'inventory_adjustment'),
  };
  await q("INSERT INTO finance.periods (org_id,name,start_date,end_date,status) VALUES ($1,'2026-10','2026-10-01','2026-10-31','closed'),($1,'2026-11','2026-11-01','2026-11-30','open'),($1,'2026-12','2026-12-01','2026-12-31','open')", [org]);
  for (const [t, p] of [['JE', 'JE'], ['GR', 'GR'], ['VI', 'VI'], ['VP', 'VP'], ['PO', 'PO'], ['PR', 'PR'], ['SO', 'SO'], ['SH', 'SH'], ['CI', 'CI'], ['CR', 'CR'], ['SA', 'SA']])
    await q('INSERT INTO platform.number_sequences (org_id,doc_type,prefix) VALUES ($1,$2,$3)', [org, t, p]);
  const tax = (await q("INSERT INTO finance.tax_codes (org_id,code,name,rate) VALUES ($1,'VAT10','Synthetic VAT 10%',10) RETURNING id", [org]))[0].id;
  for (const x of ['EA', 'BOX', 'KG']) await q('INSERT INTO inventory.uoms VALUES ($1,$1) ON CONFLICT DO NOTHING', [x]);
  const item = async (sku: string, name: string, price: string) => (await q("INSERT INTO inventory.items (org_id,sku,name,uom,standard_price) VALUES ($1,$2,$3,'EA',$4) RETURNING id", [org, sku, name, price]))[0].id;
  const items = { widget: await item('WID-001', 'Widget', '12.50'), gadget: await item('GAD-001', 'Gadget', '40.00') };
  const vendor = (await q("INSERT INTO procurement.vendors (org_id,code,name,email,created_by) VALUES ($1,'V001','Globex Supplies (Synthetic)','ap@globex.test',$2) RETURNING id", [org, u.admin]))[0].id;
  const customer = (await q("INSERT INTO sales.customers (org_id,code,name,credit_limit) VALUES ($1,'C001','Initech Customer (Synthetic)',100000) RETURNING id", [org]))[0].id;
  return { org, hq, west, opsHq, salesHq, opsWest, whHq, whWest, users: u, accounts: a, items, vendor, customer, tax };
}

if (process.argv[1]?.endsWith('seed.ts')) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://erp_admin@127.0.0.1:5442/enterprisex' });
  await c.connect();
  try { await c.query('BEGIN'); const s = await seedDemo(c); await c.query('COMMIT'); console.log('seeded org', s.org); }
  catch (e) { await c.query('ROLLBACK'); console.error((e as Error).message); process.exitCode = 1; }
  finally { await c.end(); }
}
