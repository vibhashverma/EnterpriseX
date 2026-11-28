# Assessment 12: ERP end-to-end testing

**Status:** completed and verified. Real browser (Chromium via Playwright) against the real stack (Next.js → Express → FastAPI → PostgreSQL) on a freshly rebuilt synthetic database.

## What is covered
Purchase requisition → approval → conversion to a draft PO; purchase-to-pay (PO → approval → receipt → invoice → match exception → duplicate rejected → payment), order-to-cash across three roles (sales → warehouse → finance), approval-limit escalation, closed-period block, journal balance, subledger reconciliation, inventory valuation views, role-based navigation, session survival across reload, reports scope and deterministic checksum, admin monitor/audit/integrity, accessibility and mobile.
Below the UI: concurrency (parallel receipts, payments, stock issues, approvals, duplicate invoices), invariants after every scenario (`assertInvariants`), failure-injection and incident tests (`../capstone`, `../assessment-15-incidents`).

## Evidence
`playwright-e2e-results.txt` / `.json` (10 browser tests), `order-to-cash-api-tests.txt`, `../screenshots/` (26 images captured after data loaded), `../assessment-02-backend/full-test-run.txt`.

## Limitations
E2E runs only locally (not in CI). Single browser (Chromium). The E2E suite is order-dependent by design (later tests assert the effects of earlier ones). The real-time date matters: demo periods are 2026-10/11/12.
