# 9. Frontend

The UI (`apps/web`) is a Next.js App Router application in TypeScript, styled with Tailwind, using TanStack Query for server state and Zod for form validation. It talks to the real API only; there are no static mock screens.

**Shared shell.** One layout provides the skip link, header (user, roles), a navigation list **derived from the permissions returned by `/auth/me`**, and a route guard that shows "no access" for modules the role lacks. This is a usability hint: the server enforces every permission again (tests prove the API refuses what the UI hides).

<table class="grid">
<tr><th>Role</th><th>Navigation (verified in the browser)</th></tr>
<tr><td>Procurement Officer</td><td>Dashboard · Procurement · Inventory · Reports</td></tr>
<tr><td>Warehouse Operator</td><td>Dashboard · Procurement · Inventory · Sales</td></tr>
<tr><td>Sales User</td><td>Dashboard · Inventory · Sales</td></tr>
<tr><td>Finance Officer</td><td>Dashboard · Procurement · Inventory · Sales · Finance · Reports</td></tr>
<tr><td>Department Manager</td><td>Dashboard · Procurement · Approvals · Reports</td></tr>
<tr><td>ERP Administrator</td><td>Dashboard · Procurement · Inventory · Sales · Finance · Reports · Administration</td></tr>
</table>

**Feature modules.** Procurement (requisitions, purchase orders with receive / invoice / three-way-match views, vendors, invoices, payments, attachments), Approvals inbox (shows the approver's limit), Inventory (stock levels, append-only stock ledger, approval-controlled adjustments), Sales (orders with reserve / ship / invoice, customers, invoices and payment status), Finance (trial balance, manual journals, drill-down, general ledger, chart of accounts, payments and receipts, reconciliation, periods, export), Reports (consolidated analytics with metric definitions, deterministic statements with checksum), Administration (system overview and integrity checks, organization, workflow monitor with controlled resume, jobs, users and limits, audit trail, integrations log).

**Money and validation.** Amounts are decimal **strings** end to end; running totals use exact BigInt arithmetic (`0.1 + 0.2` shows `0.3000`). Forms validate with Zod for fast feedback, show visible errors tied to fields with `aria-invalid` / `aria-describedby`, and the server re-validates everything.

**Accessibility and responsiveness.** Semantic landmarks and controls, keyboard-operable tables and tabs (arrow keys), visible focus, status/alert live regions, loading / empty / error states in every data view, a mobile menu. <span class="tag v">Verified</span> by role-based Playwright locators and keyboard tests; **no automated axe audit** was run.

<div class="shots">
<figure><img src="../../evidence/screenshots/02-dashboard-procurement-officer.png"/><figcaption>Procurement Officer dashboard (data loaded)</figcaption></figure>
<figure><img src="../../evidence/screenshots/04-dashboard-administrator.png"/><figcaption>Administrator dashboard</figcaption></figure>
<figure><img src="../../evidence/screenshots/22-mobile-navigation.png"/><figcaption>Mobile layout with the menu open</figcaption></figure>
</div>

# 10. Backend

The Express API (`apps/api`) is a modular monolith. Each domain module owns its routes, services and tables; cross-module effects are **service calls inside one transaction**, so a business step either commits completely (document, stock movement, journal, audit) or not at all.

- **Request pipeline:** request id (honours a valid inbound id, echoes it back, logged in JSON) → body parsing with a size limit and raw-body capture for webhooks → JWT authentication (user and scopes reloaded each request) → zod validation → module gate and resource scope check → transaction → audit.
- **Consistent contracts:** one error envelope `{error:{code,message,details?,requestId}}`; pagination (`limit` ≤ 100); filtering; versioned base path `/api/v1`; decimal strings.
- **Errors are safe:** database errors are translated (`23505` duplicate, `23514` business rule, `P0001` our own rule messages); anything else becomes a generic 500. No stack traces, SQL or secrets reach the client (tested).
- **Idempotency:** receipts, shipments, vendor payments and customer receipts accept an `Idempotency-Key`; an advisory lock serialises same-key requests so a replay returns the original result.
- **Reliability helpers:** a finance-service client with timeouts, retries only for pure calculations, and safe 502/503 mapping; graceful shutdown handlers; `/health`, `/ready`, `/metrics`.
- **Observability:** JSON logs with request ids; `/metrics` exposes stuck workflows, dead jobs, outbox lag and match exceptions.
- **{{ROUTES}} routes** are documented (§17).

# 11. Python Finance Processing

The finance engine (`apps/finance-service/engine`) is plain Python with no web or database dependency, exposed through FastAPI.

| Capability | Behaviour |
|---|---|
| Money | `Decimal` only. Floats, booleans, NaN and Infinity are rejected at every boundary; the published OpenAPI schema says "decimal string". Rounding rule: half-up at 4 decimal places (ties away from zero). |
| Journal validation | ≥ 2 lines; each line exactly one of debit/credit; balanced; accounts exist, active and postable; control accounts refused for manual entries; period exists and is open; returns all issues, not just the first. |
| Tax (synthetic) | rate per line or default; **exclusive or inclusive** prices; **line or document rounding**; per-rate breakdown; `net + tax = gross` exactly in every mode (property-tested with 1,200 random combinations). |
| Reconciliation | bank lines ↔ payments: pass 1 reference + amount, pass 2 amount + unique date-window candidate; more than one candidate is reported as **ambiguous**, never guessed; output independent of input order. Subledger ↔ GL with tolerance. |
| Exports | deterministic CSV/JSON of journals (sorted, LF, 4 dp); bank-statement CSV import with row-level errors that never abort the batch. |
| Reports | trial balance, profit and loss, balance sheet; identical input → identical output and **SHA-256 checksum**; branch scope applied; unknown accounts are an error. |

**Integration with Express.** Express calls the service through a client with a 5 s timeout, retries network errors and 5xx (every endpoint is a pure calculation, so retrying is safe), never retries a 422, and degrades safely: manual journals fall back to the database rules if the service is down (`validatedBy: "database"`), reports return a safe 503. Contract tests start the **real** FastAPI process.

**Benchmark** (<span class="tag v">Verified</span>): trial balance of 400,000 lines in about 2 seconds, identical checksum when the input is shuffled; the benchmark is in `evidence/assessment-05-python-finance/`. Tax rules are synthetic and educational: **not** tax advice.

# 12. FastAPI Business Reporting

Analytics are consolidated across branches for four domains. Every metric has a **written definition** (`GET /v1/analytics/definitions`, also shown as hints in the UI):

| Domain | Metrics |
|---|---|
| Finance | revenue, COGS, gross margin %, AR and AP outstanding, cash balance (organization-wide only) |
| Inventory | stock value by warehouse, inventory turnover, reserved quantity |
| Procurement | receipt spend by vendor, open PO value, GRNI value, match-exception rate, average days to pay |
| Sales | revenue by customer, order fill rate, days sales outstanding, top items |

- **Scope:** Express passes `branch_ids` derived from the verified token (`null` = organization-wide, `[]` = nothing). Branch-wide scopes only: department- or warehouse-limited users get empty aggregates by design. Analytics queries for `[]` return zero rows and zero totals (tested).
- **Query efficiency:** each metric group is one aggregated statement (no N+1); the connection is **read-only** with a statement timeout and, in deployment, uses the `erp_readonly` role (SELECT only, no user/token/audit tables, no vendor bank references; migration 009).
- **Correctness:** each KPI is cross-checked in tests against an independent source (revenue = invoiced subtotals, COGS = stock-ledger issues, AR/AP = subledgers = GL control accounts, stock value = Inventory GL, GRNI = GRNI GL).
- **Efficiency evidence:** `EXPLAIN (ANALYZE, BUFFERS)` of every query: sub-millisecond with index scans. <span class="tag v">Verified</span> **at demo scale only (about 40 journal lines)**: planner choices at production volume were not measured.
- Validation, health/readiness endpoints, service-token authentication, injection attempts rejected before SQL, outage → safe 503. No AI/ML is implemented or claimed.

<div class="shots">
<figure><img src="../../evidence/screenshots/17-analytics-finance.png"/><figcaption>Consolidated finance analytics with metric definitions and branch labels</figcaption></figure>
<figure><img src="../../evidence/screenshots/18-financial-statements.png"/><figcaption>Deterministic statement with checksum</figcaption></figure>
</div>

# 13. Cross-Module Workflow Engine

<div class="diagram">
<svg viewBox="0 0 900 260" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Arial, sans-serif" font-size="13">
<defs><marker id="d" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#334155"/></marker><marker id="e" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#dc2626"/></marker></defs>
<rect x="5" y="5" width="890" height="250" rx="8" fill="#f8fafc" stroke="#e2e8f0"/>
<g font-weight="700" text-anchor="middle"><rect x="30" y="50" width="150" height="70" rx="8" fill="#dcfce7" stroke="#16a34a"/><text x="105" y="78">1 Receive</text><text x="105" y="98" font-weight="400" font-size="11">Dr Inventory / Cr GRNI</text>
<rect x="230" y="50" width="150" height="70" rx="8" fill="#dcfce7" stroke="#16a34a"/><text x="305" y="78">2 Invoice</text><text x="305" y="98" font-weight="400" font-size="10.5">match · Dr GRNI / Cr AP</text>
<rect x="430" y="50" width="150" height="70" rx="8" fill="#dcfce7" stroke="#16a34a"/><text x="505" y="78">3 Pay</text><text x="505" y="98" font-weight="400" font-size="11">SoD check; Dr AP / Cr Bank</text>
<rect x="630" y="50" width="150" height="70" rx="8" fill="#fef9c3" stroke="#ca8a04"/><text x="705" y="78">4 Export (mock)</text><text x="705" y="98" font-weight="400" font-size="11">external, idempotent key</text></g>
<g stroke="#334155" marker-end="url(#d)"><line x1="180" y1="85" x2="230" y2="85"/><line x1="380" y1="85" x2="430" y2="85"/><line x1="580" y1="85" x2="630" y2="85"/></g>
<text x="30" y="40" font-weight="700" fill="#166534">Each step = one DB transaction (document + stock + journal + step record + outbox event)</text>
<g stroke="#dc2626" marker-end="url(#e)" fill="none"><path d="M305 120 L305 200 L105 200 L105 150"/><path d="M505 120 L505 220 L305 220 L305 150" stroke-dasharray="5"/></g>
<g font-weight="700" text-anchor="middle"><rect x="30" y="150" width="150" height="50" rx="8" fill="#fee2e2" stroke="#dc2626"/><text x="105" y="172" fill="#991b1b">Reverse receipt</text><text x="105" y="190" font-weight="400" font-size="11" fill="#991b1b">stock out + reversing journal</text>
<rect x="230" y="150" width="150" height="50" rx="8" fill="#fee2e2" stroke="#dc2626"/><text x="305" y="172" fill="#991b1b">Reverse invoice</text><text x="305" y="190" font-weight="400" font-size="11" fill="#991b1b">reversing journal</text></g>
<text x="205" y="238" fill="#991b1b" font-size="12">Business failure at step N ⇒ compensate steps N-1 … 1 in reverse (reversing documents, never deletes)</text>
</svg>
<p class="caption">Figure 4: purchase-to-pay saga with compensation.</p>
</div>

- **Crash:** state is persisted per step; the watchdog resumes the workflow; completed steps are no-ops (unique `workflow_steps`, idempotency keys).
- **Failure after money moved, or retries exhausted:** the workflow becomes `stuck` for a human (never unwound blindly); the administrator's Resume is idempotent.

**Steps and authority.** Each step runs as the person responsible (`receiver`, `invoicer`, `payer`); permissions are **re-checked when the step executes**, and the payer must not have created the vendor, PO or invoice.

**Transactional outbox.** Every step writes its business change and an outbox event in the same transaction. A relay (`FOR UPDATE SKIP LOCKED`) delivers events and records `(consumer, event_id)` so duplicate deliveries have no extra effect; notification jobs are de-duplicated by event id.

**Queue.** A Postgres-backed job queue provides retries with exponential back-off, dead-lettering after 5 attempts, recovery of dead jobs by an administrator, and reaping of stale `running` jobs. <span class="tag n">Not executed</span>: Redis/BullMQ (not installed).

**Three-way matching.** Quantity: invoiced ≤ received × (1 + tolerance) − already invoiced. Price: |invoice price − PO price| ≤ PO price × tolerance. A mismatch stores the invoice as `match_exception`, with the reasons, posts nothing and consumes no quantity. A match posts `Dr GRNI (at PO price) + Dr input tax ± price variance / Cr AP`.

<span class="tag v">Verified</span>: success; first-stage journal failure (closed period); mismatch after receipt; payment segregation failure after AP is posted; crash between stages; crash **during** compensation; duplicate starts with concurrent workers; export outage after payment (retry, then parked as stuck, no duplicate); compensation that cannot run (stuck, operator fixes the date, resumes). Each ends by asserting the ledger, stock, AP/AR and GRNI invariants. Order-to-cash is implemented as services and endpoints (reserve, ship, invoice, receipt), **not** as a persisted saga.

# 14. Integrations

| Integration | Real or mock | What is implemented and tested |
|---|---|---|
| Email | <span class="tag m">Sandbox/Mock</span> | notifications recorded in `integration_logs`, never sent; queue retry; de-duplication |
| Document storage | real local store | type allow-list (pdf/png/jpeg/csv/txt), 2 MB cap, server-generated names (hostile filenames neutralised), SHA-256 de-dup, access follows the parent document's scope, `attachment` + `nosniff` download |
| Vendor API | <span class="tag m">Sandbox/Mock</span> | catalog, PO send queued once per PO version with an idempotency key and timeout; one retry after a mock timeout creates exactly one vendor order |
| Vendor webhook | real verification, mock sender | HMAC-SHA256 over `timestamp.rawBody`, 5-minute window, constant-time compare, replay-safe: duplicate event ids are no-ops |
| Bank payment export | <span class="tag m">Sandbox/Mock</span> | idempotent key; outage after payment → workflow `stuck`, payment kept |
| Accounting export/import | real | deterministic CSV/JSON export from the finance-service; bank statement CSV import with row-level errors; vendor and item CSV import with row errors; duplicate statement lines not re-imported |

No credentials for any real provider existed. Tests of retries, timeouts and signatures run against the mocks; they are **not** evidence of a production integration.

# 15. Core Workflows

## 15.1 User login
Browser → `POST /api/v1/auth/login` (via the Next.js proxy) → scrypt verification → access token (memory) + hashed refresh token cookie → `/auth/me` loads permissions → navigation renders. A reload calls `/auth/refresh`; the cookie `Path` matches the browser-visible path, so the session survives (an earlier project lost sessions to a path mismatch). <span class="tag v">Verified</span> by an end-to-end test that reloads the page.

## 15.2 Purchase-to-pay (journal effects)
| Step | Actor | Journal |
|---|---|---|
| Requisition → approval | Procurement Officer → Manager | none |
| Purchase order → approval | Procurement Officer → Manager/Director (limit) | none |
| Goods receipt | Warehouse Operator | Dr Inventory / Cr GRNI |
| Vendor invoice (matched) | Procurement Officer | Dr GRNI + Dr input tax ± Dr/Cr PPV / Cr Accounts payable |
| Vendor payment | Finance Officer (not the creator) | Dr Accounts payable / Cr Bank |
| Reconciliation | Finance Officer | none (links statement lines to payments) |

<div class="shots">
<figure><img src="../../evidence/screenshots/09-three-way-match-exception.png"/><figcaption>Three-way match exception: stored, nothing posted</figcaption></figure>
<figure><img src="../../evidence/screenshots/14-approval-limit-exceeded.png"/><figcaption>Approval above the manager's limit is refused</figcaption></figure>
</div>

## 15.3 Order-to-cash
| Step | Actor | Effect |
|---|---|---|
| Create order | Sales User | draft |
| Confirm | Sales User | reserves stock (all-or-nothing, row-locked) |
| Ship | Warehouse Operator | stock issue at weighted-average cost; **Dr COGS / Cr Inventory** |
| Invoice | Finance Officer | credit-limit check; **Dr AR / Cr Revenue + Output tax** |
| Receipt | Finance Officer | **Dr Bank / Cr AR**; overpayment refused |

## 15.4 Stock adjustment
Warehouse operator requests (moves nothing); a **different** finance officer approves; the movement and journal post atomically (loss: Dr Inventory adjustments / Cr Inventory; gain: the reverse). Removing more than is on hand fails and leaves the request pending. A value-only **revaluation** corrects a wrong cost.

## 15.5 Reconciliation and period close
Subledgers (AP, AR, inventory) are compared with their control accounts. A bank statement CSV is validated row by row, imported (duplicates skipped) and matched deterministically. Closing a period blocks posting into it (with an itemised reason); re-opening needs a reason and is audited; a period with draft journals cannot be closed.

## 15.6 Reporting
Statements are generated by the finance-service from the ledger lines the caller is allowed to see, with a checksum; analytics are scoped by branch; every report row drills down to the journal and the source document.

<div class="shots">
<figure><img src="../../evidence/screenshots/12-trial-balance.png"/><figcaption>Trial balance after the purchase-to-pay flow</figcaption></figure>
<figure><img src="../../evidence/screenshots/23-shipment-posted.png"/><figcaption>Shipment posted by the warehouse operator</figcaption></figure>
<figure><img src="../../evidence/screenshots/16-closed-period-blocked.png"/><figcaption>Posting into a closed period is blocked</figcaption></figure>
</div>

# 16. Security & Capstone

**Authorization scopes, approval limits, segregation of duties and audit** are described in §8. Additional controls:

- **Input:** every request body is validated by zod; amounts must be decimal strings (JSON numbers are rejected); ids are UUID-checked; the finance-service rejects floats.
- **Secrets:** none in git (`.env` ignored, placeholders only); webhook and service tokens are compared in constant time.
- **Documents:** hostile filenames cannot reach the filesystem; type and size limits; downloads are attachments with `nosniff`.
- **Least privilege:** analytics use a read-only database role; vendor bank references are never selected by list endpoints or the analytics role.
- **Data exposure:** no password hashes in admin lists; logs carry request ids, not bank details.
- **Ledger integrity and cross-module consistency:** see §7; a 12-check integrity monitor (`/api/v1/admin/integrity`) runs on demand and is shown in the admin overview.

**Capstone: purchase-to-pay with consistent commit or safe compensation.** Stages: requisition and approval → PO and approval → receipt → invoice and match → payment → mock export and reconciliation. Failure injection covers: journal failure during receipt; mismatch/tolerance failure; duplicate invoice (sequential **and** parallel); vendor-API timeout and duplicate webhook; worker crash between stages and mid-compensation; payment failure after AP is posted; cancellation/return after receipt; posting into a closed period; direct manipulation of documents and amounts. After every scenario the tests assert: trial balance balances; stock ledger = stock balances = Inventory GL; GRNI, AP, AR match their documents; no workflow is left undefined. <span class="tag v">Verified</span> (`evidence/capstone/`).

**API manipulation protection.** Forged branch/department/warehouse/approver/amount fields are rejected or ignored; posted records are immutable at the database level, so even a direct SQL `UPDATE`/`DELETE` fails (tested).

# 17. API Documentation

- **Swagger UI** is served by the API at `/api/docs` (vendored, works offline); the same OpenAPI document is committed as `docs/api/openapi.json`.
- **{{ROUTES}} routes** are documented with method, path, authentication, **permission and scope rule**, request example, success response, error statuses, pagination, **state transition** and **posting effects**.
- **State machines and posting rules** (Mermaid diagrams and tables) are generated into `docs/api/STATE_MACHINES_AND_POSTING.md`.
- **Postman collection** (`docs/api/EnterpriseX.postman_collection.json`): login stores the token; idempotency headers are prefilled.
- **Kept honest by tests:** every mounted route must have a catalog entry (an undocumented route fails the test); no stale entries; committed documents must equal a fresh generation; Express ↔ FastAPI contract tests start the real service.
- Limitation: bodies are documented by example, not full JSON Schema; the Postman collection has no assertions.

{{STATE_MACHINES}}
