import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PASSWORD = 'Demo#Pass123';
const ROOT = join(__dirname, '../../..');

/** Caption bar injected into every page (persisted across navigations via sessionStorage). Not interactive, hidden from assistive tech. */
async function installCaptions(page: Page) {
  await page.addInitScript(() => {
    const mk = () => {
      if (document.getElementById('__cap')) return;
      const d = document.createElement('div'); d.id = '__cap'; d.setAttribute('aria-hidden', 'true');
      d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;background:rgba(15,23,42,.93);color:#fff;font:600 19px/1.35 system-ui,sans-serif;padding:10px 22px;text-align:center;pointer-events:none;display:none';
      document.documentElement.appendChild(d);
      (window as any).__cap = (t: string) => { d.textContent = t; d.style.display = t ? 'block' : 'none'; };
      (window as any).__cap(sessionStorage.getItem('cap') || '');
    };
    document.addEventListener('DOMContentLoaded', mk); if (document.readyState !== 'loading') mk();
  });
}
const cap = async (page: Page, text: string, ms = 3200) => { await page.evaluate((t) => { sessionStorage.setItem('cap', t); (window as any).__cap?.(t); }, text); await page.waitForTimeout(Math.round(ms * 1.8)); };
const quiet = (page: Page) => expect(page.getByText(/^Loading/)).toHaveCount(0);

async function login(page: Page, email: string) {
  await page.goto('/login'); await page.getByLabel('Email').fill(email); await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('heading', { level: 1, name: /Welcome/ })).toBeVisible(); await quiet(page);
}
async function switchTo(page: Page, email: string) {
  await page.getByRole('button', { name: 'Sign out' }).click(); await expect(page).toHaveURL(/\/login/); await login(page, email);
}
const toast = (page: Page, t: string | RegExp) => expect(page.getByRole('status').or(page.getByRole('alert')).filter({ hasText: t }).first()).toBeVisible();
async function createPo(page: Page, qty: string, price: string) {
  await page.goto('/procurement'); await page.getByRole('button', { name: 'New purchase order' }).click();
  const f = page.getByRole('form', { name: 'New purchase order' });
  await f.getByLabel('Vendor').selectOption({ label: 'V001 — Globex Supplies (Synthetic)' }); await f.getByLabel('Branch').selectOption({ label: 'HQ — Head Office' });
  await f.getByLabel('Department').selectOption({ label: 'OPS — Operations' }); await f.getByLabel('Receiving warehouse').selectOption({ label: 'WH-HQ — HQ Warehouse' });
  await f.getByLabel(/Item \(line 1\)/).selectOption({ label: 'WID-001 — Widget' }); await f.getByLabel('Quantity').fill(qty); await f.getByLabel('Unit price').fill(price); await f.getByLabel('Tax').selectOption({ label: 'VAT10 (10%)' });
  await f.getByRole('button', { name: 'Create draft' }).click();
  const t = page.getByRole('status').filter({ hasText: /Purchase order PO-\d+ created/ }); await expect(t.first()).toBeVisible();
  return ((await t.first().textContent()) ?? '').match(/PO-\d+/)![0];
}

test('EnterpriseX final demo', async ({ page }) => {
  await installCaptions(page);

  // 1. Introduction
  await page.setContent(`<body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;background:#172554;color:#fff;font-family:system-ui;text-align:center">
    <h1 style="font-size:64px;margin:0">EnterpriseX</h1><p style="font-size:28px;margin:12px 0">Integrated Finance, Procurement, Inventory &amp; Sales ERP</p>
    <p style="font-size:20px;max-width:900px;color:#bfdbfe">Real running application: Next.js → Express → FastAPI → PostgreSQL. Synthetic data only. Mocked integrations are labelled as such.</p></body>`);
  await page.waitForTimeout(6000);

  // 2-3. Homepage, login, validation, role-based dashboard
  await page.goto('/login'); await cap(page, 'EnterpriseX login. Demo environment: synthetic users and data only.');
  await page.getByRole('button', { name: 'Sign in' }).click(); await cap(page, 'Invalid input is rejected with visible, accessible messages (and again on the server).');
  await page.getByLabel('Email').fill('proc@acme.test'); await page.getByLabel('Password').fill('wrong-password'); await page.getByRole('button', { name: 'Sign in' }).click();
  await cap(page, 'Wrong password: a generic message (no user enumeration); 5 failures lock the account.');
  await page.getByLabel('Password').fill(PASSWORD); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByRole('heading', { level: 1, name: /Welcome/ })).toBeVisible(); await quiet(page);
  await cap(page, 'Procurement Officer: permission-aware navigation shows only Procurement, Inventory and Reports. The server enforces this too.', 4500);

  // 6. Vendors / master data
  await page.goto('/procurement'); await page.getByRole('tab', { name: 'Vendors' }).click(); await quiet(page); await cap(page, 'Vendors: master data with search and pagination. Vendor bank details are never returned by the API.');
  await page.getByRole('tab', { name: 'Purchase orders' }).click(); await quiet(page);

  // 7. Purchase orders, requisitions and approval limits
  const big = await createPo(page, '2000', '10'); await cap(page, `${big}: 2,000 widgets at 10.00 plus 10% tax = 22,000.00`);
  await page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(page, /22,000\.00/); await cap(page, 'Submitted. Totals are computed on the server. 22,000 is above the department manager’s 10,000 limit.');
  await page.getByRole('tab', { name: 'Requisitions' }).click(); await page.getByRole('button', { name: 'New requisition' }).click(); await cap(page, 'Purchase requisition: a department asks for goods before any PO exists.');
  const rf = page.getByRole('form', { name: 'New purchase requisition' });
  await rf.getByLabel('Department').selectOption({ label: 'HQ / OPS — Operations' }); await rf.getByLabel(/Item \(line 1\)/).selectOption({ label: 'WID-001 — Widget' }); await rf.getByLabel('Quantity').fill('20'); await rf.getByLabel('Estimated unit price').fill('10');
  await rf.getByRole('button', { name: 'Create draft' }).click(); const prToast = page.getByRole('status').filter({ hasText: /Requisition PR-\d+ created/ }); await expect(prToast.first()).toBeVisible();
  const pr = ((await prToast.first().textContent()) ?? '').match(/PR-\d+/)![0];
  await page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(page, /Submitted for approval \(estimated 200\.00\)/); await cap(page, `${pr} (200.00) submitted for approval. Requisitions follow the same limits and segregation-of-duties rules.`);

  // 7-8. Approvals: limit and escalation
  await switchTo(page, 'manager@acme.test'); await page.goto('/approvals'); await quiet(page); await cap(page, 'Department Manager inbox: purchase orders and requisitions. Approval limit 10,000: scope and limits come from the server.');
  await page.getByRole('button', { name: `Approve ${big}` }).click(); await toast(page, /exceeds your approval limit/); await cap(page, 'Above the limit the server refuses: escalate to a higher approver. (Self-approval and creator-approval are also blocked.)', 4500);
  await page.getByRole('button', { name: `Approve ${pr}` }).click(); await toast(page, 'Decision recorded'); await cap(page, `${pr} approved within the limit.`);
  await switchTo(page, 'director@acme.test'); await page.goto('/approvals'); await quiet(page); await page.getByRole('button', { name: `Approve ${big}` }).click(); await toast(page, 'Decision recorded'); await cap(page, `Director (limit 1,000,000) approves the escalated ${big}.`);
  await switchTo(page, 'proc@acme.test'); await page.goto('/procurement'); await page.getByRole('tab', { name: 'Requisitions' }).click(); await page.getByRole('cell', { name: pr }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Convert to purchase order' }).click(); const cf = page.getByRole('form', { name: 'Convert requisition' });
  await cf.getByLabel('Vendor').selectOption({ label: 'V001 — Globex Supplies (Synthetic)' }); await cf.getByLabel('Receiving warehouse').selectOption({ label: 'WH-HQ — HQ Warehouse' });
  await cf.getByRole('button', { name: 'Create draft PO' }).click(); const poToast = page.getByRole('status').filter({ hasText: /Draft purchase order PO-\d+ created/ }); await expect(poToast.first()).toBeVisible();
  const small = ((await poToast.first().textContent()) ?? '').match(/PO-\d+/)![0]; await cap(page, `Approved requisition converted into draft ${small}; the PO has its own approval.`);
  await page.getByRole('tab', { name: 'Purchase orders' }).click(); await page.getByRole('cell', { name: small }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Submit for approval' }).click(); await toast(page, /200\.00/);   // requisition lines carry no tax code, so the PO is 20 x 10.00 = 200.00
  await switchTo(page, 'manager@acme.test'); await page.goto('/approvals'); await quiet(page); await page.getByRole('button', { name: `Approve ${small}` }).click(); await toast(page, 'Decision recorded'); await cap(page, `${small} (200.00) approved by the manager within the limit.`);

  // 9-10. Goods receipt, stock posting, ledger and valuation
  await switchTo(page, 'warehouse@acme.test'); await cap(page, 'Warehouse Operator: sees Procurement (read), Inventory and Sales (for shipments). Not Finance or Admin.');
  await page.goto('/procurement'); await page.getByRole('cell', { name: small }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Receive goods' }).click(); await cap(page, 'Goods receipt posts the stock movement and the journal in one transaction: Dr Inventory / Cr GRNI.');
  await page.getByRole('button', { name: 'Post receipt' }).click(); await toast(page, /Goods receipt GR-\d+ posted/);
  await page.goto('/inventory'); await quiet(page); await cap(page, 'Stock levels by warehouse: on hand, reserved-aware availability, weighted-average value.');
  await page.getByRole('tab', { name: 'Stock ledger' }).click(); await quiet(page); await cap(page, 'The stock ledger is append-only and carries the valuation of every movement.');

  // 11-12. Vendor invoice and three-way match, duplicate rejection
  await switchTo(page, 'proc@acme.test'); await page.goto('/procurement'); await page.getByRole('cell', { name: small }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Record vendor invoice' }).click(); const inv = page.getByRole('form', { name: 'Record vendor invoice' });
  await inv.getByLabel('Vendor invoice number').fill('GLX-DEMO-1'); await inv.getByLabel('Invoice unit price').fill('11'); await inv.getByRole('button', { name: 'Match and post' }).click();
  await expect(inv.getByRole('alert').filter({ hasText: 'match exception' })).toBeVisible(); await cap(page, 'Three-way match (PO ↔ receipt ↔ invoice): the price is outside tolerance, so the invoice is held and nothing is posted.', 4500);
  await inv.getByLabel('Vendor invoice number').fill('GLX-DEMO-2'); await inv.getByLabel('Invoice unit price').fill('10'); await inv.getByRole('button', { name: 'Match and post' }).click(); await expect(inv.getByText(/matched and posted/)).toBeVisible();
  await cap(page, 'Corrected invoice matches and posts: Dr GRNI + tax / Cr Accounts payable.');
  await inv.getByLabel('Vendor invoice number').fill('glx demo 2'); await inv.getByRole('button', { name: 'Match and post' }).click(); await toast(page, /already been recorded/);
  await cap(page, 'Duplicate vendor invoice rejected, even with different case/spacing (database-level normalised uniqueness; also under concurrency).', 4500);

  // 13. Payment and journals
  await switchTo(page, 'finance@acme.test'); await page.goto('/finance'); await quiet(page); await cap(page, 'Finance Officer: full finance module. Trial balance is generated from the ledger.');
  await page.getByRole('tab', { name: 'Payments & receipts' }).click(); await quiet(page);
  await page.getByRole('row', { name: /^VI-\d+ .*Posted.* 200\.00 / }).first().click(); await cap(page, 'Pay the matched invoice. Segregation of duties: the creator of the vendor, PO or invoice can never pay it.');
  await page.getByRole('button', { name: /^Pay VI-/ }).click(); await toast(page, /Payment VP-\d+ posted/);
  await page.getByRole('tab', { name: 'Journals' }).click(); await quiet(page); await cap(page, 'Journal entries posted automatically by each document, with drill-down to the source document.');
  await page.getByRole('row').nth(1).click(); await quiet(page); await cap(page, 'An entry with its debit and credit lines and its source. Posted entries are immutable; corrections are reversals.');
  await page.getByRole('tab', { name: 'General ledger' }).click(); await quiet(page); await cap(page, 'General ledger with running balance for the selected account.');
  await page.getByRole('tab', { name: 'Trial balance' }).click(); await quiet(page); await cap(page, 'Trial balance: debits equal credits, enforced by the database on every posting.');
  await page.getByRole('tab', { name: 'Chart of accounts' }).click(); await quiet(page); await cap(page, 'Chart of accounts with control accounts (AR, AP, GRNI, Inventory, tax) that cannot be posted manually.');

  // 15-16. Order to cash
  await switchTo(page, 'sales@acme.test'); await page.goto('/sales'); await page.getByRole('button', { name: 'New sales order' }).click();
  await cap(page, 'Sales User: create a sales order. Customer credit limits are enforced when invoicing.');
  const f = page.getByRole('form', { name: 'New sales order' });
  await f.getByLabel('Customer').selectOption({ label: 'C001 — Initech Customer (Synthetic)' }); await f.getByLabel('Branch').selectOption({ label: 'HQ' }); await f.getByLabel('Department').selectOption({ label: 'SAL — Sales' }); await f.getByLabel('Shipping warehouse').selectOption({ label: 'WH-HQ' });
  await f.getByLabel(/Item \(line 1\)/).selectOption({ label: 'GAD-001 — Gadget' }); await f.getByLabel('Quantity').fill('5'); await f.getByLabel('Unit price').fill('50'); await f.getByRole('button', { name: 'Create draft' }).click();
  const so = (((await page.getByRole('status').filter({ hasText: /Sales order SO-\d+ created/ }).first().textContent()) ?? '').match(/SO-\d+/) ?? [''])[0];
  await page.getByRole('button', { name: /Confirm & reserve/ }).click(); await toast(page, 'Order confirmed and stock reserved'); await cap(page, 'Confirm reserves stock (all-or-nothing). Two orders racing for the same stock cannot oversell.');
  await switchTo(page, 'warehouse@acme.test'); await page.goto('/sales'); await page.getByRole('cell', { name: so }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Ship', exact: true }).click(); await page.getByRole('button', { name: 'Post shipment' }).click(); await toast(page, /Shipment SH-\d+ posted/); await cap(page, 'Warehouse ships: stock issued at weighted-average cost, Dr COGS / Cr Inventory.');
  await switchTo(page, 'finance@acme.test'); await page.goto('/sales'); await page.getByRole('cell', { name: so }).click(); await quiet(page);
  await page.getByRole('button', { name: 'Invoice', exact: true }).click(); await page.getByRole('button', { name: 'Post invoice' }).click(); await toast(page, /Invoice CI-\d+ posted/); await cap(page, 'Customer invoice: Dr Receivables / Cr Revenue + Output tax.');
  await page.goto('/finance'); await page.getByRole('tab', { name: 'Payments & receipts' }).click(); await quiet(page);
  await page.getByRole('row', { name: /^CI-\d+ .* 250\.00 / }).first().click(); await page.getByRole('button', { name: /^Receive for CI-/ }).click(); await toast(page, /Receipt CR-\d+ posted/); await cap(page, 'Customer receipt: Dr Bank / Cr Receivables.');

  // 18. Reconciliation
  await page.getByRole('tab', { name: 'Reconciliation' }).click(); await quiet(page); await cap(page, 'Reconciliation: subledgers tie to their control accounts in the general ledger.', 4000);
  const vp = ((await page.getByRole('tab', { name: 'Payments & receipts' }).click(), await page.getByRole('row', { name: /^VP-\d+ / }).first().innerText()).match(/VP-\d+/) ?? ['VP-000001'])[0];
  await page.getByRole('tab', { name: 'Reconciliation' }).click();
  await page.getByLabel(/Statement CSV/).fill(`date,amount,reference\n2026-11-28,-200.0000,${vp}\n2026-11-28,-9.99,UNKNOWN BANK FEE\nnot-a-date,5,BAD ROW\n`);
  await page.getByRole('button', { name: 'Import statement' }).click(); await cap(page, 'Bank statement import validates every row and reports row-level errors without losing the good rows.', 4500);
  await page.getByRole('button', { name: 'Run reconciliation' }).click(); await toast(page, /Matched/); await cap(page, 'Matching is deterministic (reference + amount, then amount + date); ambiguity is reported, never guessed.', 4500);

  // 19. Period close
  await page.getByRole('tab', { name: 'Periods' }).click(); await quiet(page); await page.getByRole('button', { name: 'Close 2026-12' }).click(); await toast(page, /Period closed/);
  await page.getByRole('tab', { name: 'Journals' }).click(); await page.getByRole('button', { name: 'New manual journal' }).click(); const j = page.getByRole('form', { name: 'New manual journal' });
  await j.getByLabel('Date').fill('2026-12-05'); await j.getByLabel('Description').fill('Bank fee (synthetic)'); await j.getByLabel('Account (line 1)').selectOption({ label: '5200 — Inventory Adjustments' }); await j.getByLabel('Debit').first().fill('25');
  await j.getByLabel('Account (line 2)').selectOption({ label: '1000 — Bank' }); await j.getByLabel('Credit').nth(1).fill('25'); await j.getByRole('button', { name: 'Post journal' }).click();
  await toast(page, /Journal invalid: .*closed/); await cap(page, 'Posting into a closed period is blocked, with an itemised reason. Re-opening needs a reason and is audited.', 4500);
  await page.getByRole('tab', { name: 'Periods' }).click(); await page.getByRole('button', { name: 'Reopen 2026-12' }).click(); await toast(page, /re-opened/);

  // 20. Reporting
  await page.goto('/reports'); await quiet(page); await cap(page, 'Consolidated analytics across branches with written metric definitions. Scope is applied server-side from the user’s role.', 4500);
  await page.getByRole('tab', { name: 'Financial statements' }).click(); await quiet(page); await cap(page, 'Deterministic statements from the Python finance service: identical input gives an identical checksum.');

  // 21-24. Integrations, workflow monitor, audit, admin
  await switchTo(page, 'proc@acme.test'); await page.goto('/procurement'); await page.getByRole('cell', { name: small }).click(); await quiet(page);
  await page.locator('input[type=file]').setInputFiles({ name: 'vendor-quote.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic quotation') }); await toast(page, 'Document attached'); await cap(page, 'Document storage: attachments are type- and size-checked, stored under server-generated names, and follow the PO’s access scope.');
  await switchTo(page, 'admin@acme.test'); await page.goto('/admin'); await quiet(page); await cap(page, 'ERP Administrator overview: system health and the cross-module integrity checks (ledger, stock, subledgers, GRNI, duplicates, workflows).', 5000);
  await page.getByRole('tab', { name: 'Organization' }).click(); await quiet(page); await cap(page, 'Organization structure: branches, departments and warehouses.');
  await page.getByRole('tab', { name: 'Workflow monitor' }).click(); await quiet(page); await cap(page, 'Capstone failure handling. One run failed the three-way match after receiving goods and was automatically compensated; another is stuck after payment.', 5500);
  await page.getByRole('row', { name: /compensated/i }).first().click(); await quiet(page); await cap(page, 'Compensated run: the receipt was reversed with compensating documents (not deleted); steps show done, failed and compensated.', 5000);
  await page.getByRole('row', { name: /stuck/i }).first().click(); await quiet(page); await cap(page, 'Stuck run: the payment is kept (never unwound blindly) and the bank export (mock) failed. An operator can resume it.', 5000);
  await page.getByRole('button', { name: /Resume workflow/ }).first().click(); await toast(page, /Workflow is now completed/); await cap(page, 'Controlled recovery: resume is idempotent: one export, no duplicate payment.');
  await page.getByRole('tab', { name: 'Audit trail' }).click(); await quiet(page); await cap(page, 'Append-only audit trail: who did what, when, with request ids for tracing.');
  await page.getByRole('tab', { name: 'Users & limits' }).click(); await quiet(page); await cap(page, 'Users, roles, scopes and approval limits.');
  await page.getByRole('tab', { name: 'Integrations' }).click(); await quiet(page); await cap(page, 'Integration log: email is recorded not sent; vendor API and bank export are mocks. Nothing leaves the system.', 4500);

  // 25. API documentation
  await page.goto('/api/docs'); await expect(page.getByText('EnterpriseX ERP API')).toBeVisible(); await cap(page, 'API documentation: Swagger UI generated from the live routes, with state transitions and posting effects.', 4500);
  await page.getByRole('button', { name: /POST.*vendor-payments/ }).first().click().catch(() => {}); await page.waitForTimeout(2500);

  // 26-27. Tests and closing
  await page.goto(pathToFileURL(join(ROOT, 'videos/final-demo/test-summary.html')).href); await cap(page, 'Automated tests (counts parsed from the real result files). Anything not executed here is stated in the final report.', 6000);
  await page.setContent(`<body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;background:#172554;color:#fff;font-family:system-ui;text-align:center;padding:0 80px">
    <h1 style="font-size:52px">EnterpriseX: status</h1><p style="font-size:24px;max-width:1000px;line-height:1.5">Working: purchase-to-pay and order-to-cash across six roles, approvals with limits and segregation of duties, double-entry ledger with database-enforced integrity, three-way match, reconciliation, reporting, workflow compensation and recovery, audit trail, API docs.</p>
    <p style="font-size:22px;max-width:1000px;color:#fecaca;line-height:1.5">Not done / not verified: Docker and CI runs, cloud deployment and HTTPS, Redis/BullMQ (Postgres queue used), credit notes, multi-currency, live third-party integrations (all mocked).</p></body>`);
  await page.waitForTimeout(8000);
});
