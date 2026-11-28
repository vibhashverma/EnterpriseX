import pg from 'pg';
import { migrate } from './migrate';
import { createPool, tx } from './pool';
import { seedDemo } from './seed';
import { postJournal } from '../modules/finance/posting';
import { receiveGoods, recordVendorInvoice, payVendor } from '../modules/procurement/service';
import { confirmSalesOrder, invoiceOrder, receivePayment, shipOrder } from '../modules/sales/service';

type Seed = Awaited<ReturnType<typeof seedDemo>>;

/** Synthetic demo activity across both branches (all through the real services, so every ledger is consistent). */
export async function loadDemoActivity(pool: pg.Pool, s: Seed) {
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;
  const ctx = (u: string) => ({ orgId: s.org, userId: u });
  const { proc, wh, sales, fin, admin } = s.users;

  await tx(pool, (c) => postJournal(c, ctx(fin), { date: '2026-11-01', description: 'Opening capital (synthetic)', sourceType: 'opening', sourceId: crypto.randomUUID(),
    lines: [{ account: 'bank', debit: '250000' }, { account: 'equity', credit: '250000' }] }));
  const v2 = (await q("INSERT INTO procurement.vendors (org_id,code,name,email,created_by) VALUES ($1,'V002','Hooli Parts (Synthetic)','ap@hooli.test',$2) RETURNING id", [s.org, admin]))[0].id;
  const c2 = (await q("INSERT INTO sales.customers (org_id,code,name,credit_limit) VALUES ($1,'C002','Umbrella Retail (Synthetic)',50000) RETURNING id", [s.org]))[0].id;

  async function po(vendor: string, branch: string, dept: string, warehouse: string, lines: [string, string, string][]) {
    const n = (await q("SELECT platform.next_number($1,'PO') n", [s.org]))[0].n;
    const id = (await q(`INSERT INTO procurement.purchase_orders (org_id,number,vendor_id,branch_id,department_id,warehouse_id,status,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,'approved',$7) RETURNING id`, [s.org, n, vendor, branch, dept, warehouse, proc]))[0].id;
    const ids: string[] = []; let k = 1;
    for (const [item, qty, price] of lines)
      ids.push((await q('INSERT INTO procurement.po_lines (po_id,line_no,item_id,qty,unit_price,tax_code_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [id, k++, item, qty, price, s.tax]))[0].id);
    const total = (await q(`SELECT sum(round(qty*unit_price,4)*1.1)::text t FROM procurement.po_lines WHERE po_id=$1`, [id]))[0].t;
    await q('UPDATE procurement.purchase_orders SET subtotal=$2, total=$3 WHERE id=$1', [id, total, total]);
    return { id: id as string, lines: ids };
  }
  const recv = (p: { id: string; lines: string[] }, date: string, qtys: string[], user = wh) =>
    tx(pool, (c) => receiveGoods(c, ctx(user), { poId: p.id, date, lines: qtys.map((qty, i) => ({ poLineId: p.lines[i], qty })) }));
  const bill = (p: { id: string; lines: string[] }, no: string, date: string, rows: [string, string][]) =>
    tx(pool, (c) => recordVendorInvoice(c, ctx(proc), { poId: p.id, vendorInvoiceNo: no, invoiceDate: date, lines: rows.map(([qty, price], i) => ({ poLineId: p.lines[i], qty, unitPrice: price })) }));
  const pay = (vendor: string, inv: string, amount: string, date: string) =>
    tx(pool, (c) => payVendor(c, ctx(fin), { vendorId: vendor, date, allocations: [{ invoiceId: inv, amount }] }));

  // procurement: HQ
  const p1 = await po(s.vendor, s.hq, s.opsHq, s.whHq, [[s.items.widget, '500', '10'], [s.items.gadget, '100', '25']]);
  await recv(p1, '2026-11-03', ['500', '100']);
  const i1 = (await bill(p1, 'GLX-1001', '2026-11-05', [['500', '10'], ['100', '25']])) as { invoiceId: string; total: string };
  await pay(s.vendor, i1.invoiceId, i1.total, '2026-11-12');
  const p2 = await po(v2, s.hq, s.opsHq, s.whHq, [[s.items.widget, '300', '11']]);
  await recv(p2, '2026-11-08', ['200']);                                                    // partially received
  const i2 = (await bill(p2, 'HLI-77', '2026-11-10', [['200', '11']])) as { invoiceId: string; total: string };
  await pay(s.vendor === v2 ? s.vendor : v2, i2.invoiceId, '1000', '2026-11-15');           // partially paid
  const p3 = await po(s.vendor, s.hq, s.opsHq, s.whHq, [[s.items.gadget, '50', '26']]);
  await recv(p3, '2026-11-14', ['50']);
  await bill(p3, 'GLX-1002', '2026-11-15', [['50', '30']]);                                 // price outside tolerance → match exception
  // procurement: West
  const p4 = await po(s.vendor, s.west, s.opsWest, s.whWest, [[s.items.widget, '200', '10.5']]);
  await recv(p4, '2026-11-04', ['200'], wh);
  const i4 = (await bill(p4, 'GLX-2001', '2026-11-06', [['200', '10.5']])) as { invoiceId: string; total: string };

  // sales
  async function so(customer: string, branch: string, dept: string, warehouse: string, lines: [string, string, string][]) {
    const n = (await q("SELECT platform.next_number($1,'SO') n", [s.org]))[0].n;
    const id = (await q('INSERT INTO sales.sales_orders (org_id,number,customer_id,branch_id,department_id,warehouse_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [s.org, n, customer, branch, dept, warehouse, sales]))[0].id;
    const ids: string[] = []; let k = 1;
    for (const [item, qty, price] of lines) ids.push((await q('INSERT INTO sales.so_lines (so_id,line_no,item_id,qty,unit_price,tax_code_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [id, k++, item, qty, price, s.tax]))[0].id);
    await q(`UPDATE sales.sales_orders SET total=(SELECT sum(round(qty*unit_price,4)*1.1) FROM sales.so_lines WHERE so_id=$1) WHERE id=$1`, [id]);
    return { id: id as string, lines: ids };
  }
  const ship = (o: { id: string; lines: string[] }, date: string, qtys: string[]) => tx(pool, (c) => shipOrder(c, ctx(wh), { soId: o.id, date, lines: qtys.map((qty, i) => ({ soLineId: o.lines[i], qty })) }));
  const invc = (o: { id: string; lines: string[] }, date: string, qtys: string[]) => tx(pool, (c) => invoiceOrder(c, ctx(fin), { soId: o.id, date, lines: qtys.map((qty, i) => ({ soLineId: o.lines[i], qty })) }));
  const conf = (o: { id: string }) => tx(pool, (c) => confirmSalesOrder(c, ctx(sales), o.id));

  const s1 = await so(s.customer, s.hq, s.salesHq, s.whHq, [[s.items.widget, '120', '18'], [s.items.gadget, '40', '45']]);
  await conf(s1); await ship(s1, '2026-11-16', ['120', '40']);
  const ci1 = (await invc(s1, '2026-11-17', ['120', '40'])) as { invoiceId: string; total: string };
  await tx(pool, (c) => receivePayment(c, ctx(fin), { customerId: s.customer, date: '2026-11-24', allocations: [{ invoiceId: ci1.invoiceId, amount: '3000' }] }));   // partially paid
  const s2 = await so(c2, s.hq, s.salesHq, s.whHq, [[s.items.widget, '80', '19']]);
  await conf(s2); await ship(s2, '2026-11-18', ['50']); await invc(s2, '2026-11-19', ['50']);                                                                      // partial ship
  const s3 = await so(s.customer, s.hq, s.salesHq, s.whHq, [[s.items.gadget, '30', '44']]);
  await conf(s3);                                                                                                                                                  // reserved, not shipped
  const s4 = await so(c2, s.west, s.salesHq, s.whWest, [[s.items.widget, '60', '20']]);
  await q("UPDATE sales.sales_orders SET department_id=$2 WHERE id=$1", [s4.id, s.opsWest]);
  await conf(s4); await ship(s4, '2026-11-20', ['60']); await invc(s4, '2026-11-21', ['60']);
  return { vendor2: v2, customer2: c2, unpaidInvoice: i4.invoiceId };
}

if (process.argv[1]?.endsWith('demo.ts')) {
  const dbName = process.argv[2] ?? 'enterprisex';
  const adminUrl = process.env.DEMO_ADMIN_URL ?? 'postgres://erp_admin@127.0.0.1:5442/postgres';
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  if (process.argv.includes('--reset')) await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName])).rowCount) await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const url = adminUrl.replace(/\/postgres$/, `/${dbName}`);
  await migrate(url);
  const pool = createPool(url);
  const has = (await pool.query("SELECT count(*)::int n FROM platform.organizations")).rows[0].n;
  if (has) console.log('database already seeded; use --reset to rebuild');
  else {
    const c = await pool.connect(); await c.query('BEGIN'); const s = await seedDemo(c); await c.query('COMMIT'); c.release();
    await loadDemoActivity(pool, s);
    console.log(`demo data loaded into ${dbName} (org ${s.org})`);
  }
  await pool.end();
}
