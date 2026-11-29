import { expect, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const PASSWORD = 'Demo#Pass123';
export const SHOTS = join(__dirname, '../../../evidence/screenshots');
mkdirSync(SHOTS, { recursive: true });

export async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Welcome/ })).toBeVisible();
}
export async function as(browser: Browser, email: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage(); await login(page, email); return { ctx, page };
}
/** Screenshot after data has loaded (no "Loading…" placeholders left), so evidence shows real content. */
export async function shot(page: Page, name: string) {
  await expect(page.getByText(/^(Loading|Checking your session)/)).toHaveCount(0);
  await expect(page.locator('div.fixed.bottom-4.right-4 > div')).toHaveCount(0, { timeout: 10_000 }).catch(() => {});   // toasts must not cover the content being evidenced
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}
export const toast = (page: Page, text: string | RegExp) => expect(page.getByRole('status').or(page.getByRole('alert')).filter({ hasText: text }).first()).toBeVisible();

/** Fill and submit the "New purchase order" form (HQ / Operations / WH-HQ). */
export async function createPo(page: Page, qty: string, price: string) {
  await page.goto('/procurement');
  await page.getByRole('button', { name: 'New purchase order' }).click();
  const f = page.getByRole('form', { name: 'New purchase order' });
  await f.getByLabel('Vendor').selectOption({ label: 'V001 — Globex Supplies (Synthetic)' });
  await f.getByLabel('Branch').selectOption({ label: 'HQ — Head Office' });
  await f.getByLabel('Department').selectOption({ label: 'OPS — Operations' });
  await f.getByLabel('Receiving warehouse').selectOption({ label: 'WH-HQ — HQ Warehouse' });
  await f.getByLabel(/Item \(line 1\)/).selectOption({ label: 'WID-001 — Widget' });
  await f.getByLabel('Quantity').fill(qty);
  await f.getByLabel('Unit price').fill(price);
  await f.getByLabel('Tax').selectOption({ label: 'VAT10 (10%)' });
  await f.getByRole('button', { name: 'Create draft' }).click();
  const t = page.getByRole('status').filter({ hasText: /Purchase order PO-\d+ created/ });
  await expect(t.first()).toBeVisible();
  return ((await t.first().textContent()) ?? '').match(/PO-\d+/)![0];
}
