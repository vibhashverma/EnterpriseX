import { expect, test } from '@playwright/test';
import { as, createPo, login, shot, toast } from './helpers';

test.describe.configure({ mode: 'serial' });

test('login: invalid input, wrong password, then success with role-specific navigation', async ({ page, browser }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Email is required')).toBeVisible(); await expect(page.getByText('Password is required')).toBeVisible();
  await page.getByLabel('Email').fill('proc@acme.test'); await page.getByLabel('Password').fill('wrong-password'); await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Invalid email or password' })).toBeVisible();
  await shot(page, '01-login-error');

  const nav = (p: import('@playwright/test').Page) => p.getByRole('navigation', { name: 'Main' }).getByRole('link').allTextContents();
  const proc = await as(browser, 'proc@acme.test'); expect(await nav(proc.page)).toEqual(['Dashboard', 'Procurement', 'Inventory', 'Reports']); await shot(proc.page, '02-dashboard-procurement-officer');
  const sales = await as(browser, 'sales@acme.test'); expect(await nav(sales.page)).toEqual(['Dashboard', 'Inventory', 'Sales']);
  const admin = await as(browser, 'admin@acme.test'); expect(await nav(admin.page)).toContain('Administration');
  const mgr = await as(browser, 'manager@acme.test'); expect(await nav(mgr.page)).toEqual(['Dashboard', 'Procurement', 'Approvals', 'Reports']);
  // hidden module: direct URL still shows no data, and the API itself refuses
  await sales.page.goto('/finance'); await expect(sales.page.getByText(/do not have access/i)).toBeVisible();
  const status = await sales.page.evaluate(async () => (await fetch('/api/v1/finance/trial-balance', { headers: { authorization: 'Bearer x' } })).status);
  expect(status).toBe(401);
  await shot(mgr.page, '03-dashboard-department-manager'); await shot(admin.page, '04-dashboard-administrator');
  for (const c of [proc, sales, admin, mgr]) await c.ctx.close();
});

test('session survives a page reload (refresh cookie path works through the Next.js proxy) and sign-out ends it', async ({ page }) => {
  await login(page, 'finance@acme.test');
  await page.reload(); await expect(page.getByRole('heading', { level: 1, name: /Welcome/ })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page).toHaveURL(/\/login/);
  await page.goto('/finance'); await expect(page).toHaveURL(/\/login/);
});

let poNumber = '';
test('purchase-to-pay through the UI: PO → approval → receipt → invoice → duplicate rejected → payment → books balance', async ({ browser }) => {
  const proc = await as(browser, 'proc@acme.test');
  poNumber = await createPo(proc.page, '20', '10');
  await expect(proc.page.getByRole('heading', { name: new RegExp(poNumber) })).toBeVisible();
  await proc.page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(proc.page, 'Submitted for approval (total 220.00)');
  await shot(proc.page, '05-purchase-order-submitted');

  const mgr = await as(browser, 'manager@acme.test');
  await mgr.page.goto('/approvals'); await expect(mgr.page.getByText(/approval limit is 10,000\.00/)).toBeVisible();
  await shot(mgr.page, '06-approvals-inbox');
  await mgr.page.getByRole('button', { name: `Approve ${poNumber}` }).click(); await toast(mgr.page, 'Decision recorded');
  await expect(mgr.page.getByRole('button', { name: `Approve ${poNumber}` })).toHaveCount(0);

  const wh = await as(browser, 'warehouse@acme.test');
  await wh.page.goto('/procurement'); await wh.page.getByRole('cell', { name: poNumber }).click();
  await expect(wh.page.getByRole('button', { name: 'Submit for approval' })).toHaveCount(0);       // not the warehouse's action
  await wh.page.getByRole('button', { name: 'Receive goods' }).click();
  await wh.page.getByRole('button', { name: 'Post receipt' }).click(); await toast(wh.page, /Goods receipt GR-\d+ posted \(inventory \+200\.00\)/);
  await shot(wh.page, '07-goods-receipt-posted');
  await wh.page.goto('/inventory'); await expect(wh.page.getByRole('cell', { name: 'WID-001' }).first()).toBeVisible(); await shot(wh.page, '08-stock-levels');

  // invoice with a wrong price first: three-way match exception, nothing posted
  await proc.page.goto('/procurement'); await proc.page.getByRole('cell', { name: poNumber }).click();
  await proc.page.getByRole('button', { name: 'Record vendor invoice' }).click();
  const inv = proc.page.getByRole('form', { name: 'Record vendor invoice' });
  await inv.getByLabel('Vendor invoice number').fill('E2E-INV-1'); await inv.getByLabel('Invoice unit price').fill('11');
  await inv.getByRole('button', { name: 'Match and post' }).click();
  await expect(inv.getByRole('alert').filter({ hasText: 'match exception' })).toBeVisible(); await expect(inv.getByText(/unit price outside tolerance/)).toBeVisible();
  await shot(proc.page, '09-three-way-match-exception');
  // correct invoice, then the same vendor invoice number again is rejected
  await inv.getByLabel('Vendor invoice number').fill('E2E-INV-2'); await inv.getByLabel('Invoice unit price').fill('10');
  await inv.getByRole('button', { name: 'Match and post' }).click(); await expect(inv.getByText(/matched and posted/)).toBeVisible();
  await inv.getByRole('button', { name: 'Match and post' }).click(); await toast(proc.page, /already been recorded/);
  await proc.page.getByRole('tab', { name: 'Invoices & matching' }).click(); await expect(proc.page.getByRole('cell', { name: 'E2E-INV-2' })).toBeVisible(); await shot(proc.page, '10-vendor-invoices');

  // procurement cannot pay; finance can
  await proc.page.goto('/finance'); await expect(proc.page.getByText(/do not have access/i)).toBeVisible();
  const fin = await as(browser, 'finance@acme.test');
  await fin.page.goto('/finance'); await fin.page.getByRole('tab', { name: 'Payments & receipts' }).click();
  await fin.page.getByRole('row', { name: /E2E-INV-2|VI-/ }).filter({ hasText: 'Posted' }).filter({ hasText: '220.00' }).first().click();
  await fin.page.getByRole('button', { name: /^Pay VI-/ }).click(); await toast(fin.page, /Payment VP-\d+ posted/);
  await shot(fin.page, '11-vendor-payment');
  await fin.page.getByRole('tab', { name: 'Trial balance' }).click(); await expect(fin.page.getByText(/— balanced/)).toBeVisible(); await shot(fin.page, '12-trial-balance');
  await fin.page.getByRole('tab', { name: 'Reconciliation' }).click(); await expect(fin.page.getByRole('row', { name: /Accounts payable/ }).getByText('Reconciled')).toBeVisible(); await shot(fin.page, '13-reconciliation');
  for (const c of [proc, mgr, wh, fin]) await c.ctx.close();
});

test('approval limit: manager is refused above 10,000 and the director approves', async ({ browser }) => {
  const proc = await as(browser, 'proc@acme.test'); const po = await createPo(proc.page, '2000', '10');
  await proc.page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(proc.page, /22,000\.00/);
  const mgr = await as(browser, 'manager@acme.test'); await mgr.page.goto('/approvals');
  await mgr.page.getByRole('button', { name: `Approve ${po}` }).click(); await toast(mgr.page, /exceeds your approval limit/);
  await shot(mgr.page, '14-approval-limit-exceeded');
  const dir = await as(browser, 'director@acme.test'); await dir.page.goto('/approvals');
  await dir.page.getByRole('button', { name: `Approve ${po}` }).click(); await toast(dir.page, 'Decision recorded');
  for (const c of [proc, mgr, dir]) await c.ctx.close();
});

test('order-to-cash through the UI: order → reserve → ship (warehouse) → invoice (finance) → receipt', async ({ browser }) => {
  const sales = await as(browser, 'sales@acme.test'); await sales.page.goto('/sales');
  await sales.page.getByRole('button', { name: 'New sales order' }).click();
  const f = sales.page.getByRole('form', { name: 'New sales order' });
  await f.getByLabel('Customer').selectOption({ label: 'C001 — Initech Customer (Synthetic)' }); await f.getByLabel('Branch').selectOption({ label: 'HQ' });
  await f.getByLabel('Department').selectOption({ label: 'SAL — Sales' }); await f.getByLabel('Shipping warehouse').selectOption({ label: 'WH-HQ' });
  await f.getByLabel(/Item \(line 1\)/).selectOption({ label: 'GAD-001 — Gadget' }); await f.getByLabel('Quantity').fill('5'); await f.getByLabel('Unit price').fill('50');
  await f.getByRole('button', { name: 'Create draft' }).click();
  const t = sales.page.getByRole('status').filter({ hasText: /Sales order SO-\d+ created/ }); await expect(t.first()).toBeVisible();
  const so = ((await t.first().textContent()) ?? '').match(/SO-\d+/)![0];
  await sales.page.getByRole('button', { name: /Confirm & reserve/ }).click(); await toast(sales.page, 'Order confirmed and stock reserved');
  await shot(sales.page, '15-sales-order-reserved');
  await expect(sales.page.getByRole('button', { name: 'Ship' })).toHaveCount(0);                              // sales cannot ship

  const wh = await as(browser, 'warehouse@acme.test'); await wh.page.goto('/sales'); await wh.page.getByRole('cell', { name: so }).click();
  await expect(wh.page.getByRole('button', { name: 'New sales order' })).toHaveCount(0); await expect(wh.page.getByRole('button', { name: 'Invoice' })).toHaveCount(0);   // warehouse: no order creation, no invoicing
  await wh.page.getByRole('button', { name: 'Ship', exact: true }).click(); await wh.page.getByRole('button', { name: 'Post shipment' }).click();
  await toast(wh.page, /Shipment SH-\d+ posted \(COGS [\d,.]+\)/); await shot(wh.page, '23-shipment-posted');

  const fin = await as(browser, 'finance@acme.test'); await fin.page.goto('/sales'); await fin.page.getByRole('cell', { name: so }).click();
  await expect(fin.page.getByRole('button', { name: 'Ship', exact: true })).toHaveCount(0);                    // finance cannot ship
  await fin.page.getByRole('button', { name: 'Invoice', exact: true }).click(); await fin.page.getByRole('button', { name: 'Post invoice' }).click(); await toast(fin.page, /Invoice CI-\d+ posted \(250\.00\)/);
  await fin.page.goto('/finance'); await fin.page.getByRole('tab', { name: 'Payments & receipts' }).click();
  await fin.page.getByRole('row', { name: /^CI-\d+ .* 250\.00 / }).filter({ hasText: 'Posted' }).first().click();
  await fin.page.getByRole('button', { name: /^Receive for CI-/ }).click(); await toast(fin.page, /Receipt CR-\d+ posted/); await shot(fin.page, '24-customer-receipt');
  await fin.page.getByRole('tab', { name: 'Trial balance' }).click(); await expect(fin.page.getByText(/— balanced/)).toBeVisible();
  for (const c of [sales, wh, fin]) await c.ctx.close();
});

test('closing a period blocks posting into it, with an itemised message; reopening is audited', async ({ browser }) => {
  const fin = await as(browser, 'finance@acme.test'); await fin.page.goto('/finance'); await fin.page.getByRole('tab', { name: 'Periods' }).click();
  await fin.page.getByRole('button', { name: 'Close 2026-12' }).click(); await toast(fin.page, /Period closed/);
  await fin.page.getByRole('tab', { name: 'Journals' }).click(); await fin.page.getByRole('button', { name: 'New manual journal' }).click();
  const f = fin.page.getByRole('form', { name: 'New manual journal' });
  await f.getByLabel('Date').fill('2026-12-05'); await f.getByLabel('Description').fill('Bank fee (synthetic)');
  await f.getByLabel('Account (line 1)').selectOption({ label: '5200 — Inventory Adjustments' }); await f.getByLabel('Debit').first().fill('25');
  await f.getByLabel('Account (line 2)').selectOption({ label: '1000 — Bank' }); await f.getByLabel('Credit').nth(1).fill('25');
  await expect(f.getByText(/— balanced/)).toBeVisible();
  await f.getByRole('button', { name: 'Post journal' }).click(); await toast(fin.page, /Journal invalid: .*closed/);
  await shot(fin.page, '16-closed-period-blocked');
  // an unbalanced journal is stopped in the browser; control accounts are not even offered
  await f.getByLabel('Credit').nth(1).fill('24'); await expect(f.getByText(/— not balanced/)).toBeVisible();
  await expect(f.getByLabel('Account (line 1)').locator('option', { hasText: 'Accounts Payable' })).toHaveCount(0);
  await fin.page.getByRole('tab', { name: 'Periods' }).click(); await fin.page.getByRole('button', { name: 'Reopen 2026-12' }).click(); await toast(fin.page, /re-opened/);
  await fin.ctx.close();
});

test('reports and analytics respect scope; statements are deterministic', async ({ browser }) => {
  const fin = await as(browser, 'finance@acme.test'); await fin.page.goto('/reports');
  await expect(fin.page.getByRole('group', { name: 'Revenue' })).toContainText('6,360.00');   // 6,110.00 seeded + the 250.00 invoice posted by the order-to-cash test above
  const byBranch = fin.page.getByRole('table', { name: 'By branch' }); await expect(byBranch.getByRole('cell', { name: 'HQ', exact: true })).toBeVisible(); await expect(byBranch.getByRole('cell', { name: 'WEST', exact: true })).toBeVisible();   // rows are labelled
  await shot(fin.page, '17-analytics-finance');
  await fin.page.getByRole('tab', { name: 'Financial statements' }).click();
  await expect(fin.page.getByText(/checksum [0-9a-f]{16}/)).toBeVisible(); const c1 = await fin.page.getByText(/checksum [0-9a-f]{16}/).textContent();
  await fin.page.getByLabel('Statement', { exact: true }).selectOption('balance-sheet'); await fin.page.getByLabel('Statement', { exact: true }).selectOption('trial-balance');
  await expect(fin.page.getByText(/checksum [0-9a-f]{16}/)).toHaveText(c1!); await shot(fin.page, '18-financial-statements');
  const mgr = await as(browser, 'manager@acme.test'); await expect(mgr.page.getByText(/No consolidated branch-wide data/)).toBeVisible();
  await fin.ctx.close(); await mgr.ctx.close();
});

test('administration: workflow monitor, audit trail with the approvals made above, integrations are labelled mock', async ({ browser }) => {
  const admin = await as(browser, 'admin@acme.test'); await admin.page.goto('/admin');
  await expect(admin.page.getByRole('group', { name: 'Stuck workflows' })).toBeVisible();
  await expect(admin.page.getByRole('row', { name: /^I1 .*Every posted journal entry balances/ })).toContainText('Passed');            // integrity checks are green after all flows above
  await expect(admin.page.getByRole('row', { name: /^I12 / })).toContainText('Passed'); await expect(admin.page.getByText('Failed')).toHaveCount(0);
  await shot(admin.page, '19-admin-overview');
  await admin.page.getByRole('tab', { name: 'Workflow monitor' }).click(); await expect(admin.page.getByRole('heading', { name: /Workflow monitor/ })).toBeVisible(); await shot(admin.page, '20-workflow-monitor');
  await admin.page.getByRole('tab', { name: 'Audit trail' }).click(); await admin.page.getByLabel('Action').fill('approval.approved');
  await expect(admin.page.getByRole('row', { name: /approval\.approved/ }).first()).toBeVisible(); await expect(admin.page.getByRole('row', { name: /approval\.approved/ }).first()).toContainText('director@acme.test'); await shot(admin.page, '21-audit-trail');
  await admin.page.getByRole('tab', { name: 'Integrations' }).click(); await expect(admin.page.getByText(/sandbox\/MOCK adapters/)).toBeVisible();
  await admin.page.getByRole('tab', { name: 'Users & limits' }).click(); await expect(admin.page.getByRole('row', { name: /manager@acme.test/ })).toContainText('10,000.00');
  await admin.ctx.close();
});

test('accessibility and responsiveness: skip link, keyboard-only tabs, labelled forms, mobile menu', async ({ browser }) => {
  const { ctx, page } = await as(browser, 'finance@acme.test');
  await page.keyboard.press('Tab'); await expect(page.getByRole('link', { name: /skip to main content/i })).toBeFocused();
  await page.goto('/finance'); const tabs = page.getByRole('tablist'); await tabs.getByRole('tab', { name: 'Trial balance' }).focus(); await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Journals' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'New manual journal' }).click(); await page.getByRole('button', { name: 'Post journal' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();                                                                 // visible validation, not a silent failure
  await ctx.close();
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } }); const mp = await m.newPage(); await login(mp, 'proc@acme.test');
  await expect(mp.getByRole('navigation', { name: 'Main' })).toBeHidden(); await mp.getByRole('button', { name: 'Menu' }).click(); await expect(mp.getByRole('navigation', { name: 'Main' })).toBeVisible(); await shot(mp, '22-mobile-navigation');
  await m.close();
});

test('purchase requisition through the UI: request → manager approval → conversion to a draft PO', async ({ browser }) => {
  const proc = await as(browser, 'proc@acme.test'); await proc.page.goto('/procurement');
  await proc.page.getByRole('tab', { name: 'Requisitions' }).click(); await proc.page.getByRole('button', { name: 'New requisition' }).click();
  const f = proc.page.getByRole('form', { name: 'New purchase requisition' });
  await f.getByRole('button', { name: 'Create draft' }).click();                                              // empty form: visible validation, nothing sent
  await expect(f.getByText('Department is required')).toBeVisible();
  await f.getByLabel('Department').selectOption({ label: 'HQ / OPS — Operations' }); await f.getByLabel(/Item \(line 1\)/).selectOption({ label: 'WID-001 — Widget' });
  await f.getByLabel('Quantity').fill('30'); await f.getByLabel('Estimated unit price').fill('10');
  await f.getByRole('button', { name: 'Create draft' }).click();
  const t = proc.page.getByRole('status').filter({ hasText: /Requisition PR-\d+ created/ }); await expect(t.first()).toBeVisible();
  const pr = ((await t.first().textContent()) ?? '').match(/PR-\d+/)![0];
  await expect(proc.page.getByRole('button', { name: 'Convert to purchase order' })).toHaveCount(0);            // not approved yet
  await proc.page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(proc.page, /Submitted for approval \(estimated 300\.00\)/);
  await shot(proc.page, '25-requisition-submitted');

  const mgr = await as(browser, 'manager@acme.test'); await mgr.page.goto('/approvals');
  await expect(mgr.page.getByRole('row', { name: new RegExp(pr) })).toContainText('requisition');
  await mgr.page.getByRole('button', { name: `Approve ${pr}` }).click(); await toast(mgr.page, 'Decision recorded');

  await proc.page.goto('/procurement'); await proc.page.getByRole('tab', { name: 'Requisitions' }).click(); await proc.page.getByRole('cell', { name: pr }).click();
  await expect(proc.page.getByText('Approved').first()).toBeVisible();
  await proc.page.getByRole('button', { name: 'Convert to purchase order' }).click();
  const cf = proc.page.getByRole('form', { name: 'Convert requisition' });
  await cf.getByLabel('Vendor').selectOption({ label: 'V001 — Globex Supplies (Synthetic)' }); await cf.getByLabel('Receiving warehouse').selectOption({ label: 'WH-HQ — HQ Warehouse' });
  await cf.getByRole('button', { name: 'Create draft PO' }).click(); await toast(proc.page, /Draft purchase order PO-\d+ created/); await shot(proc.page, '26-requisition-converted');
  await expect(proc.page.getByText('Converted').first()).toBeVisible();
  for (const c of [proc, mgr]) await c.ctx.close();
});
