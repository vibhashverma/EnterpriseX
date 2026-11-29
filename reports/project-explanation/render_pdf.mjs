// Renders an HTML file to PDF with Chromium (Playwright), adding a header and "Page X of Y" footer.
// Usage (from apps/web, where @playwright/test is installed): node ../../reports/project-explanation/render_pdf.mjs <in.html> <out.pdf>
import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [, , input, output] = process.argv;
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(pathToFileURL(resolve(input)).href, { waitUntil: 'load' });
await page.evaluate(async () => { await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))); });
const fontCss = 'font-family: Segoe UI, Calibri, Arial, sans-serif; font-size: 8px; color: #64748b; width: 100%; padding: 0 15mm;';
await page.pdf({
  path: resolve(output), format: 'A4', printBackground: true, displayHeaderFooter: true, preferCSSPageSize: true,
  headerTemplate: `<div style="${fontCss} display:flex; justify-content:space-between;"><span>EnterpriseX · Complete Project Explanation</span><span>Synthetic data only</span></div>`,
  footerTemplate: `<div style="${fontCss} display:flex; justify-content:space-between;"><span>Integrated Finance, Procurement, Inventory &amp; Sales ERP</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
});
await browser.close();
