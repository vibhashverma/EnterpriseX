<section class="cover">
<div class="cover-inner">
<p class="kicker">Technical Skills Evaluation Cohort · Project 08</p>
<h1 class="cover-title">EnterpriseX</h1>
<p class="cover-sub">Integrated Finance, Procurement, Inventory &amp; Sales ERP</p>
<p class="cover-desc">A modular ERP connecting purchasing, vendors, goods receipt, stock ledger, sales, invoicing, payments, approvals, double-entry finance, reconciliation, reporting and audit. Complete project explanation, with evidence labels.</p>
<table class="cover-table">
<tr><th>Technologies</th><td>Next.js (App Router) · React · TypeScript · Tailwind · TanStack Query · Zod · Node.js · Express · FastAPI · Pydantic · PostgreSQL · Playwright · Vitest · pytest</td></tr>
<tr><th>Completion date</th><td>2026-12-06</td></tr>
<tr><th>Size</th><td>88 API routes · 10 migrations · 204 automated tests · 20 commits at build time (local repository)</td></tr>
<tr><th>Data</th><td>100% synthetic. No real payments, banking or tax compliance.</td></tr>
</table>
<p class="legend"><b>Evidence labels used throughout:</b> <span class="tag v">Verified</span> executed here and backed by a file in <code>evidence/</code> · <span class="tag m">Sandbox/Mock</span> works against a mock or sandbox only · <span class="tag n">Not executed</span> written or planned but never run in this environment.</p>
</div>
</section>

<div class="pagebreak"></div>

# 2. Executive Summary

**What EnterpriseX is.** A working ERP in which every business document (purchase order, goods receipt, vendor invoice, payment, sales order, shipment, customer invoice, receipt, stock adjustment) changes stock and the double-entry ledger **in the same database transaction**, so the books cannot drift from the warehouse or from each other. Six roles (Procurement Officer, Warehouse Operator, Sales User, Finance Officer, Department Manager, ERP Administrator) work through a browser UI that is generated from server-granted permissions; the server re-checks every action.

**Problem it solves.** In many small ERPs the stock, the sub-ledgers and the general ledger are updated by separate code paths, so a crash, a retry or a double click produces a missing journal, a duplicated invoice or stock that no longer ties to the ledger. EnterpriseX moves those guarantees into PostgreSQL (balanced entries, immutable posted records, closed periods, no negative stock, no over-receipt or overpayment) and into an explicit workflow engine with compensation, then proves them with concurrency, failure-injection and incident tests.

**Target users.** Procurement, warehouse, sales and finance staff of a multi-branch trading company; department managers who approve spend; administrators who monitor workflows and audit.

**Business value.**
- Money and quantities cannot be silently wrong: ledger imbalance, duplicate vendor invoices, stock/GL drift and cross-module disagreement are blocked by constraints or detected by 12 integrity checks (`/api/v1/admin/integrity`).
- Spend is controlled: approval limits with escalation, no self-approval, segregation of duties (whoever creates a vendor, PO or invoice cannot pay it).
- Failures are recoverable: failed or half-finished multi-step processes are compensated with reversing documents or parked for a human, never left undefined.

**Honest status.** The core product is implemented and verified end to end (see §22). It is deployed on one Azure VM with Docker Compose and HTTPS. Incomplete: the GitHub Actions run failed at the dependency audit, deployment is manual without alerting or off-site backups, and Redis/BullMQ are not used (a Postgres-backed queue is). All third-party integrations are mocks or sandboxes.

# 3. Requirements

## 3.1 Functional requirements (from the handbook)
Modules: chart of accounts · vendors · purchase orders · goods receipt · stock ledger · sales orders · invoices · payments · approvals · reporting · audit trail (plus customers, items, periods, tax, reconciliation, integrations, administration per the master prompt).

| Requirement | Status |
|---|---|
| Chart of accounts, financial periods (open/closed), tax codes | <span class="tag v">Verified</span> |
| Vendors, customers, items, warehouses, organization structure | <span class="tag v">Verified</span> (organization structure is read-only in the UI) |
| Purchase requisitions → approval → purchase order | <span class="tag v">Verified</span> (added late in the project; see §26) |
| Goods receipt → stock movement → journal | <span class="tag v">Verified</span> |
| Vendor invoice with three-way match (PO ↔ receipt ↔ invoice, tolerances) | <span class="tag v">Verified</span> |
| Vendor payments, customer receipts, overpayment refused | <span class="tag v">Verified</span> |
| Sales orders, reservation, shipment at weighted-average cost, invoicing, credit limit | <span class="tag v">Verified</span> |
| Approvals: limits, escalation, no self-approval, segregation of duties | <span class="tag v">Verified</span> |
| Reconciliation: subledger ↔ GL; bank statement import ↔ payments | <span class="tag v">Verified</span> |
| Reporting and executive dashboards, drill-down to journals | <span class="tag v">Verified</span> (demo-scale data) |
| Audit trail (append-only) | <span class="tag v">Verified</span> |
| Integrations: email, documents, vendor API, accounting import/export | <span class="tag m">Sandbox/Mock</span> (documents and exports are real; email and vendor API are mocks) |
| Credit notes / returns to vendor | <span class="tag n">Not executed</span>: not implemented (reversals are used) |
| Multi-currency | <span class="tag n">Not executed</span>: single base currency |

## 3.2 Non-functional requirements
| Area | How it is met | Label |
|---|---|---|
| Security | server-side authorization, input validation, hashed refresh tokens, HMAC webhooks, least-privilege analytics DB role, no secrets in git | <span class="tag v">Verified</span> (HTTPS: <span class="tag n">Not executed</span>) |
| Reliability | idempotency keys, outbox, saga with compensation, retries only where safe, watchdog | <span class="tag v">Verified</span> |
| Performance | pagination caps, aggregated analytics queries, indexes, `EXPLAIN ANALYZE` | <span class="tag v">Verified</span> at demo scale only |
| Accessibility | semantic controls, keyboard, visible validation, loading/empty/error states, responsive | <span class="tag v">Verified</span> (no automated axe audit) |
| Maintainability | typed contracts, modules, migration discipline, generated docs with drift tests | <span class="tag v">Verified</span> |
| Observability | structured logs, request ids, health/readiness, `/metrics`, integrity checks | <span class="tag v">Verified</span> (no external monitoring stack) |
| Data integrity | constraints, transactions, explicit states, audit, backup/restore validation | <span class="tag v">Verified</span> |

## 3.3 Role, scope and permission matrix
Permissions are `module:action`. A grant has a **scope** (branch, department, warehouse; empty = wider) and optionally an **approval limit**.

| Role | Module permissions | Seeded scope | Approval limit |
|---|---|---|---|
| Procurement Officer | procurement r/w, inventory r, reporting r | HQ / Operations | none |
| Warehouse Operator | inventory r/w, procurement r, sales r | HQ, warehouse WH-HQ | none |
| Sales User | sales r/w, inventory r | HQ / Sales, WH-HQ | none |
| Finance Officer | finance r/post, procurement r/pay, sales r, inventory r, reporting r | organization-wide | none |
| Department Manager | approvals decide, procurement r, reporting r | HQ / Operations | 10,000 |
| Director (manager role) | approvals decide, procurement r, reporting r | organization-wide | 1,000,000 |
| ERP Administrator | admin manage, read access to all modules | organization-wide | none |

Segregation of duties enforced by the server: requester ≠ approver; creator of a PO or requisition cannot approve it; creator of a vendor, PO or invoice cannot pay it; requester of a stock adjustment cannot approve it.

# 4. Architecture

EnterpriseX is a **modular monolith with one PostgreSQL database**, plus a separate Python service for finance processing and analytics. The decision is deliberate: a posting, its stock movement and its journal must be one atomic transaction, which a monolith gives for free; splitting modules into services would have forced sagas for things a transaction already does. Sagas and an outbox are used only for genuinely multi-transaction processes (purchase-to-pay) and external effects.

<div class="diagram">
<svg viewBox="0 0 900 470" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Arial, sans-serif" font-size="13">
<defs><marker id="a" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#334155"/></marker></defs>
<rect x="10" y="10" width="880" height="450" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>
<rect x="40" y="40" width="150" height="60" rx="8" fill="#e0f2fe" stroke="#0284c7"/><text x="115" y="65" text-anchor="middle" font-weight="700">Browser</text><text x="115" y="84" text-anchor="middle">6 roles</text>
<rect x="250" y="40" width="190" height="60" rx="8" fill="#dbeafe" stroke="#2563eb"/><text x="345" y="62" text-anchor="middle" font-weight="700">Next.js UI :3310</text><text x="345" y="82" text-anchor="middle">App Router, TanStack Query</text>
<rect x="500" y="40" width="200" height="60" rx="8" fill="#dcfce7" stroke="#16a34a"/><text x="600" y="62" text-anchor="middle" font-weight="700">Express API :4310</text><text x="600" y="82" text-anchor="middle">domain modules, /api/v1</text>
<rect x="500" y="170" width="200" height="130" rx="8" fill="#f0fdf4" stroke="#16a34a" stroke-dasharray="4"/><text x="600" y="190" text-anchor="middle" font-weight="700">Domain modules</text>
<text x="515" y="212">procurement · inventory · sales</text><text x="515" y="232">finance · approvals · admin</text><text x="515" y="252">integrations · workflows · outbox</text><text x="515" y="272">auth · policies · ops/integrity</text>
<rect x="740" y="40" width="130" height="60" rx="8" fill="#fef9c3" stroke="#ca8a04"/><text x="805" y="65" text-anchor="middle" font-weight="700">Worker</text><text x="805" y="84" text-anchor="middle">outbox · jobs · saga</text>
<rect x="250" y="360" width="200" height="70" rx="8" fill="#ede9fe" stroke="#7c3aed"/><text x="350" y="385" text-anchor="middle" font-weight="700">PostgreSQL :5442</text><text x="350" y="405" text-anchor="middle">system of record · triggers</text>
<rect x="520" y="360" width="190" height="70" rx="8" fill="#ffedd5" stroke="#ea580c"/><text x="615" y="385" text-anchor="middle" font-weight="700">FastAPI :8311</text><text x="615" y="405" text-anchor="middle">tax · reports · analytics</text>
<rect x="740" y="360" width="130" height="70" rx="8" fill="#fee2e2" stroke="#dc2626"/><text x="805" y="385" text-anchor="middle" font-weight="700">Mocks</text><text x="805" y="405" text-anchor="middle">email · vendor · bank</text>
<line x1="190" y1="70" x2="250" y2="70" stroke="#334155" marker-end="url(#a)"/><line x1="440" y1="70" x2="500" y2="70" stroke="#334155" marker-end="url(#a)"/>
<text x="470" y="62" text-anchor="middle" font-size="11">/api proxy</text>
<line x1="600" y1="100" x2="600" y2="170" stroke="#334155" marker-end="url(#a)"/>
<line x1="560" y1="300" x2="400" y2="360" stroke="#334155" marker-end="url(#a)"/><text x="450" y="322" font-size="11">SQL, 1 txn per step</text>
<line x1="640" y1="300" x2="615" y2="360" stroke="#334155" marker-end="url(#a)"/><text x="660" y="335" font-size="11">service token</text>
<line x1="805" y1="100" x2="805" y2="360" stroke="#334155" stroke-dasharray="3" marker-end="url(#a)"/>
<line x1="700" y1="70" x2="740" y2="70" stroke="#334155" stroke-dasharray="3"/>
<path d="M520 395 L450 395" stroke="#334155" marker-end="url(#a)"/><text x="485" y="388" font-size="11" text-anchor="middle">read-only</text>
</svg>
<p class="caption">Figure 1: service and data-flow diagram. The finance-service owns no data: it receives data per request or reads PostgreSQL through a read-only role.</p>
</div>

## 4.1 Components
- **Frontend** (`apps/web`): Next.js App Router UI. Navigation is derived from `/auth/me` permissions. `/api/*` is proxied to Express so the refresh cookie (`Path=/api/v1/auth`) stays first-party.
- **Express API** (`apps/api`): domain modules (`procurement`, `inventory`, `sales`, `finance`, `approvals`, `admin`, `integrations`, `auth`), each with routes, services and the tables it owns. Cross-module calls are service calls inside one transaction; a module never writes another module's tables.
- **FastAPI finance-service** (`apps/finance-service`): pure `Decimal` engine (journal validation, tax, reconciliation, deterministic reports, exports) and read-only analytics. Service-token authenticated.
- **PostgreSQL**: system of record; schemas per module; the rules that must never break live here.
- **Worker** (`src/worker.ts`): outbox relay, job queue, stale-workflow watchdog.
- **Outbox and workflows**: transactional outbox; persisted saga state with compensation.
- **Integrations**: documents (real local store), email/vendor API/bank export (mocks), accounting import/export.
- **Redis**: <span class="tag n">Not executed</span>. Not installed; a Postgres queue (`FOR UPDATE SKIP LOCKED`) replaces BullMQ (DECISIONS D-03).

## 4.2 Entity ownership (no duplicated authoritative data)
| Schema | Owns |
|---|---|
| `platform` | organizations, branches, departments, warehouses, users, roles, scopes, refresh tokens, audit log, number sequences, idempotency keys, outbox, jobs, workflows, approvals, documents, integration logs |
| `finance` | accounts, periods, journal entries and lines, tax codes, bank statement lines |
| `procurement` | vendors, requisitions, purchase orders, goods receipts, vendor invoices, matches, vendor payments, PO acknowledgements |
| `inventory` | items, units, stock movements (append-only), stock balances (derived by trigger), reservations, adjustments |
| `sales` | customers, sales orders, shipments, customer invoices, customer receipts |

## 4.3 Authorization flow
<div class="diagram">
<svg viewBox="0 0 900 150" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Arial, sans-serif" font-size="13">
<defs><marker id="b" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#334155"/></marker></defs>
<g fill="#eef2ff" stroke="#4f46e5"><rect x="10" y="40" width="130" height="60" rx="8"/><rect x="170" y="40" width="130" height="60" rx="8"/><rect x="330" y="40" width="150" height="60" rx="8"/><rect x="510" y="40" width="130" height="60" rx="8"/><rect x="670" y="40" width="110" height="60" rx="8"/></g>
<g fill="#fee2e2" stroke="#dc2626"><rect x="800" y="40" width="90" height="60" rx="8"/></g>
<g text-anchor="middle"><text x="75" y="66" font-weight="700">JWT + user</text><text x="75" y="86">active? loaded per request</text><text x="235" y="66" font-weight="700">Role → perms</text><text x="235" y="86">module:action</text><text x="405" y="66" font-weight="700">Scope check</text><text x="405" y="86">branch/dept/warehouse</text><text x="575" y="66" font-weight="700">Approval limit</text><text x="575" y="86">escalate above</text><text x="725" y="66" font-weight="700">SoD</text><text x="725" y="86">no self/creator</text><text x="845" y="66" font-weight="700">Audit</text><text x="845" y="86">append-only</text></g>
<g stroke="#334155" marker-end="url(#b)"><line x1="140" y1="70" x2="170" y2="70"/><line x1="300" y1="70" x2="330" y2="70"/><line x1="480" y1="70" x2="510" y2="70"/><line x1="640" y1="70" x2="670" y2="70"/><line x1="780" y1="70" x2="800" y2="70"/></g>
</svg>
<p class="caption">Figure 2: every request passes these checks on the server. Lists apply the same scope as a SQL predicate, so exports and reports cannot leak.</p>
</div>

# 5. Technology Stack

| Layer | Used | Version / note | Label |
|---|---|---|---|
| Frontend | React 19, Next.js 15 (App Router), TypeScript, Tailwind 4 | built and served with `next start` | <span class="tag v">Verified</span> |
| State and forms | TanStack Query; Zod schemas | server re-validates everything | <span class="tag v">Verified</span> |
| Core backend | Node 22, Express 4, TypeScript, `pg` | raw SQL, no ORM (DECISIONS D-02) | <span class="tag v">Verified</span> |
| Python service | Python 3.13, FastAPI, Pydantic 2, pytest, HTTPX, psycopg2 | `Decimal` only | <span class="tag v">Verified</span> |
| Database | PostgreSQL 18 | triggers, deferred constraints, row locks | <span class="tag v">Verified</span> |
| Caching and jobs | Postgres job queue and outbox | **Redis/BullMQ not used** | <span class="tag n">Not executed</span> (substitution documented) |
| Authentication | JWT (HS256) + rotating hashed refresh token, RBAC + scopes | own implementation, no auth library | <span class="tag v">Verified</span> |
| Testing | Vitest, Supertest, Testing Library, pytest, HTTPX, Playwright | | <span class="tag v">Verified</span> |
| DevOps | Git, Docker, Compose, GitHub Actions | Compose verified on Azure; Actions ran once and **failed** at the dependency audit | <span class="tag v">Verified</span> (CI partial) |
| API docs | OpenAPI 3, Swagger UI (`/api/docs`), Postman | generated from routes | <span class="tag v">Verified</span> |
| Hosting | Azure VM, Caddy reverse proxy (HTTPS) | single VM, synthetic data | <span class="tag v">Verified</span> |

**Substitutions to flag for evaluator approval** (handbook §13): a Postgres-backed queue instead of Redis/BullMQ; raw SQL instead of an ORM (a justified choice, not a substitution: "ORM/query layer selected and justified"). Reason for the queue: Redis was not installed and the port it normally uses belongs to another project on the machine. A Postgres queue gives the properties required (retry, backoff, dead-letter, idempotent handlers), but **no Redis caching was implemented**.

# 6. Project Structure

```
enterprisex/
  apps/
    api/            Express API (src/modules, workflows, outbox, ops, docs, db) + worker.ts + tests/
    finance-service/  FastAPI app/, pure engine/, tests/, bench.py, explain.py
    web/            Next.js app/(app)/*, features/, components/, lib/, tests/, e2e/, e2e-demo/
  database/migrations/   001 … 010 (append-only, checksummed)
  docs/             api/ (OpenAPI, Postman, state machines), incidents/, development, deployment, governance
  evidence/         per-assessment evidence + screenshots
  reports/          final-assessment/, project-explanation/
  videos/final-demo/    EnterpriseX_Project_Demo.mp4
  scripts/          dev-start.ps1, check-migrations.sh, backup-restore-validate.ps1, deploy.sh, smoke.sh
  deploy/           Caddyfile, environment templates     .github/  workflows, CODEOWNERS, PR template
  docker-compose.yml  ARCHITECTURE.md  DECISIONS.md  PROJECT_STATUS.md  README.md
```
Each Express module folder owns its routes and services; tests live beside each app. Generated documents (`docs/api/*`) are checked in and verified against the code by a test.

# 7. Database

## 7.1 Double-entry design and where the rules live
<table class="grid">
<tr><th>Rule</th><th>Enforced by</th></tr>
<tr><td>A posted journal entry balances (debits = credits), has ≥ 2 lines, every line is exactly one of debit/credit &gt; 0</td><td>posting gate trigger + CHECK constraints</td></tr>
<tr><td>No posting into a closed or missing period; header/inactive accounts refused</td><td>posting gate trigger</td></tr>
<tr><td>Posted entries and lines are immutable; corrections are reversing entries (one reversal per entry)</td><td>immutability triggers + unique index</td></tr>
<tr><td>One journal per source document and event</td><td>partial unique index on (source_type, source_id)</td></tr>
<tr><td>Stock balances change only through the stock ledger; ledger is append-only</td><td>BEFORE INSERT trigger (<code>apply_movement</code>) + <code>balance_guard</code></td></tr>
<tr><td>Issues valued at weighted-average cost under a row lock; negative stock refused</td><td><code>apply_movement</code> trigger</td></tr>
<tr><td>No over-receipt / over-invoice / overpayment / over-shipment</td><td>CHECK constraints (<code>no_over_receipt</code>, <code>no_overpayment</code>, …)</td></tr>
<tr><td>Duplicate vendor invoice (case/spacing/punctuation-insensitive)</td><td>generated normalised key + unique partial index (migration 010)</td></tr>
<tr><td>PO-line received/invoiced quantities equal their source documents</td><td>deferred constraint trigger at COMMIT (migration 010)</td></tr>
<tr><td>Approver ≠ requester</td><td>CHECK constraint on approval requests and adjustments</td></tr>
<tr><td>Audit log append-only</td><td>trigger</td></tr>
</table>

## 7.2 ER overview
<div class="diagram">
<svg viewBox="0 0 900 560" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, Arial, sans-serif" font-size="12">
<defs><marker id="c" markerWidth="9" markerHeight="7" refX="8" refY="3.5" orient="auto"><path d="M0,0 L9,3.5 L0,7 z" fill="#475569"/></marker></defs>
<rect x="5" y="5" width="890" height="550" rx="8" fill="#fff" stroke="#e2e8f0"/>
<g stroke="#475569" marker-end="url(#c)" fill="none">
<path d="M150 90 L150 130"/><path d="M150 195 L150 235"/><path d="M270 150 L330 150"/><path d="M480 150 L540 150"/><path d="M660 150 L720 150"/>
<path d="M400 190 L400 250"/><path d="M280 300 L330 300"/><path d="M480 300 L540 300"/><path d="M660 300 L720 300"/><path d="M780 330 L780 380"/>
<path d="M610 330 L610 380"/><path d="M400 330 L400 390"/><path d="M150 330 L150 380"/><path d="M260 430 L330 430"/><path d="M480 430 L540 430"/>
</g>
<g font-weight="700" font-size="13"><text x="62" y="34" fill="#4f46e5">PLATFORM</text><text x="332" y="116" fill="#16a34a">PROCUREMENT</text><text x="62" y="374" fill="#7c3aed">INVENTORY</text><text x="542" y="388" fill="#ea580c">SALES</text><text x="62" y="472" fill="#0284c7">FINANCE</text></g>
<g fill="#eef2ff" stroke="#4f46e5"><rect x="60" y="40" width="180" height="50" rx="6"/><rect x="60" y="130" width="180" height="65" rx="6"/><rect x="60" y="235" width="180" height="55" rx="6"/></g>
<g><text x="150" y="62" text-anchor="middle" font-weight="700">organizations → branches</text><text x="150" y="80" text-anchor="middle">departments · warehouses</text><text x="150" y="152" text-anchor="middle" font-weight="700">users · roles</text><text x="150" y="172" text-anchor="middle">user_scopes (limit)</text><text x="150" y="257" text-anchor="middle" font-weight="700">approvals · audit_logs</text><text x="150" y="275" text-anchor="middle">outbox · jobs · workflows</text></g>
<g fill="#dcfce7" stroke="#16a34a"><rect x="330" y="125" width="150" height="65" rx="6"/><rect x="540" y="125" width="120" height="65" rx="6"/><rect x="330" y="250" width="150" height="80" rx="6"/><rect x="540" y="250" width="120" height="80" rx="6"/><rect x="720" y="250" width="150" height="80" rx="6"/><rect x="720" y="125" width="150" height="65" rx="6"/></g>
<g text-anchor="middle"><text x="405" y="148" font-weight="700">requisitions</text><text x="405" y="168" >→ purchase_orders</text><text x="600" y="148" font-weight="700">po_lines</text><text x="600" y="168">received · invoiced</text><text x="795" y="148" font-weight="700">vendors</text><text x="795" y="168">(bank ref restricted)</text>
<text x="405" y="272" font-weight="700">goods_receipts</text><text x="405" y="292">receipt_lines</text><text x="405" y="312">→ stock_movements</text><text x="600" y="272" font-weight="700">vendor_invoices</text><text x="600" y="292">lines · matches</text><text x="600" y="312">normalised key</text><text x="795" y="272" font-weight="700">vendor_payments</text><text x="795" y="292">allocations</text><text x="795" y="312">→ AP</text></g>
<g fill="#f5f3ff" stroke="#7c3aed"><rect x="60" y="380" width="200" height="65" rx="6"/><rect x="330" y="395" width="150" height="55" rx="6"/></g>
<g text-anchor="middle"><text x="160" y="403" font-weight="700">items · uoms</text><text x="160" y="423">stock_balances (derived)</text><text x="160" y="440" font-size="11">stock_movements (append-only)</text><text x="405" y="418" font-weight="700">reservations</text><text x="405" y="438">adjustments</text></g>
<g fill="#ffedd5" stroke="#ea580c"><rect x="540" y="395" width="120" height="55" rx="6"/><rect x="720" y="395" width="150" height="55" rx="6"/></g>
<g text-anchor="middle"><text x="600" y="418" font-weight="700">sales_orders</text><text x="600" y="438">so_lines · shipments</text><text x="795" y="418" font-weight="700">customer_invoices</text><text x="795" y="438">receipts · allocations</text></g>
<g fill="#e0f2fe" stroke="#0284c7"><rect x="60" y="480" width="380" height="55" rx="6"/><rect x="470" y="480" width="400" height="55" rx="6"/></g>
<g text-anchor="middle"><text x="250" y="503" font-weight="700">accounts · periods · tax_codes</text><text x="250" y="523">journal_entries → journal_lines (balanced, immutable)</text><text x="670" y="503" font-weight="700">bank_statement_lines</text><text x="670" y="523">integration_logs · documents · idempotency_keys</text></g>
</svg>
<p class="caption">Figure 3: simplified ER overview by module (arrows indicate the main foreign-key direction; every document that moves value points to one journal entry).</p>
</div>

## 7.3 Posting rules (debit / credit per business event)
| Business event | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory (1200) | GRNI (2100) |
| Vendor invoice (matched) | GRNI (2100) at PO price; Input tax (1300); Purchase price variance (5100) if invoice price is higher | Accounts payable (2000); PPV credit if invoice price is lower |
| Vendor payment | Accounts payable (2000) | Bank (1000) |
| Shipment | Cost of goods sold (5000) at weighted-average cost | Inventory (1200) |
| Customer invoice | Accounts receivable (1100) | Sales revenue (4000); Output tax (2200) |
| Customer receipt | Bank (1000) | Accounts receivable (1100) |
| Stock adjustment — loss | Inventory adjustments (5200) | Inventory (1200) |
| Stock adjustment — gain | Inventory (1200) | Inventory adjustments (5200) |
| Any reversal | Credit side of the original | Debit side of the original |

## 7.4 Inventory valuation
**Method: moving weighted average.** On every inbound movement the trigger adds `qty × unit_cost` to the balance value; on every issue it takes `round(qty × value/qty_on_hand, 4)` and records the unit cost it used. When an issue empties stock it takes the entire remaining value (no rounding residue). The trigger runs under a row lock on the balance, so concurrent movements are serialised; the parallel-issue test shows 5 simultaneous issues against stock for 2 produce exactly 2 successes. A value-only **revaluation** movement (migration 010) corrects a wrongly valued issue without inventing quantity, linked to the faulty movement by `corrects_id`.

## 7.5 Indexes, transactions, concurrency, migrations
- **Concurrency control:** `SELECT … FOR UPDATE` on documents being posted (PO, invoice, receipt, customer) and on stock balances; fixed lock order for multi-row payments; advisory locks to serialise idempotency-key checks; row-level check constraints as the last line of defence under races.
- **Indexes:** unique and foreign-key indexes plus the branch/PO/SO lookups the analytics queries use (migration 008), verified with `EXPLAIN ANALYZE` at demo scale only.
- **Migrations:** 10 ordered files applied by a small runner that checksums every applied file, rejects edits, rejects numbering gaps and holds an advisory lock; `scripts/check-migrations.sh` enforces append-only against a base ref (<span class="tag v">Verified</span>: clean, edited, gap and append cases).

# 8. Authentication & Authorization

**Login.** `POST /auth/login` verifies a scrypt password hash; the same error is returned for unknown user, wrong password and lock; five failures lock the account for 15 minutes. **Tokens.** A 15-minute access token (HS256) lives in browser memory only. A random refresh token is stored **hashed** in the database and sent as an `HttpOnly; SameSite=Strict` cookie scoped to `Path=/api/v1/auth`. **Refresh and revocation.** Every refresh rotates the token inside one family; presenting an already-rotated token revokes the whole family (theft assumption). Deactivating a user takes effect immediately because the user and their scopes are loaded on **every** request.

**Authorization.** Three primitives, always on the server:

| Primitive | Question it answers | Example |
|---|---|---|
| `needModule(perm)` | does the user hold this permission anywhere? | open the vendor list |
| `require(perm, resource)` | does one of the user's scopes cover **this** resource? | read PO detail (branch, department, warehouse) |
| `scopePredicate(perm, cols)` | which rows may the user see? (SQL fragment) | list, search, export, report |

Out-of-scope resources return **404**, identical to missing ones. Report and analytics scope is derived from the verified token, never from a query parameter; department- or warehouse-limited users are excluded from branch-granular aggregates by design.

**Approval limits and segregation of duties.** Approving checks scope, the approver's limit (above it: `APPROVAL_LIMIT_EXCEEDED`, escalate), requester ≠ approver, creator ≠ approver, and takes a row lock so concurrent decisions on one document produce one winner. Payments enforce that the payer did not create the vendor, PO or invoice. A database CHECK repeats the self-approval rule.

**Audit history.** Business actions write `audit_logs` (who, what, request id, before/after or detail); the table cannot be updated or deleted. <span class="tag v">Verified</span> by the authorization tests (forged branch/department/warehouse, token tampering and expiry, refresh reuse, limits, self and creator approval, concurrent approvals, scope leaks through lists and details).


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
- **88 routes** are documented (§17).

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
- **88 routes** are documented with method, path, authentication, **permission and scope rule**, request example, success response, error statuses, pagination, **state transition** and **posting effects**.
- **State machines and posting rules** (Mermaid diagrams and tables) are generated into `docs/api/STATE_MACHINES_AND_POSTING.md`.
- **Postman collection** (`docs/api/EnterpriseX.postman_collection.json`): login stores the token; idempotency headers are prefilled.
- **Kept honest by tests:** every mounted route must have a catalog entry (an undocumented route fails the test); no stale entries; committed documents must equal a fresh generation; Express ↔ FastAPI contract tests start the real service.
- Limitation: bodies are documented by example, not full JSON Schema; the Postman collection has no assertions.

## 17.1 Document state machines (generated)

**Requisition**

| From | To | Trigger |
|---|---|---|
| draft | submitted | submit (creates approval request) |
| submitted | approved | approve (limit, scope, SoD) |
| submitted | rejected | reject (final) |
| approved | converted | convert to draft PO |

**Purchase order**

| From | To | Trigger |
|---|---|---|
| draft | pending_approval | submit |
| pending_approval | approved | approve (within limit) |
| pending_approval | draft | reject |
| approved | partially_received | receipt (partial) |
| approved | received | receipt (full) |
| partially_received | received | receipt (remaining) |
| partially_received | approved | receipt reversal |
| received | approved | receipt reversal |

**Goods receipt**

| From | To | Trigger |
|---|---|---|
| posted | reversed | reverse (only if not invoiced) |

**Vendor invoice**

| From | To | Trigger |
|---|---|---|
| ∅ | posted | three-way match passes |
| ∅ | match_exception | match fails |
| posted | partially_paid | payment < balance |
| posted | paid | payment = balance |
| partially_paid | paid | final payment |
| posted | reversed | reverse (unpaid only) |
| paid | posted | payment reversal (compensation) |

**Vendor payment**

| From | To | Trigger |
|---|---|---|
| posted | reversed | reverse (compensation) |

**Sales order**

| From | To | Trigger |
|---|---|---|
| draft | confirmed | confirm + reserve |
| draft | cancelled | cancel |
| confirmed | cancelled | cancel (releases reservations) |
| confirmed | partially_shipped | ship (partial) |
| confirmed | shipped | ship (full) |
| partially_shipped | shipped | ship (remaining) |
| shipped | invoiced | invoice (all shipped quantity) |

**Customer invoice**

| From | To | Trigger |
|---|---|---|
| posted | partially_paid | receipt < balance |
| posted | paid | receipt = balance |
| partially_paid | paid | final receipt |

**Stock adjustment**

| From | To | Trigger |
|---|---|---|
| pending | posted | approve (different person, needs stock) |
| pending | rejected | reject |

**Financial period**

| From | To | Trigger |
|---|---|---|
| open | closed | close (no draft entries) |
| closed | open | reopen (reason, audited) |

**Approval request**

| From | To | Trigger |
|---|---|---|
| pending | approved | approve (limit, scope, SoD) |
| pending | rejected | reject |

**Purchase-to-pay workflow**

| From | To | Trigger |
|---|---|---|
| running | completed | all steps done |
| running | compensating | business failure |
| compensating | compensated | all done steps reversed |
| running | stuck | retries exhausted / post-payment failure |
| compensating | stuck | compensation failed |
| stuck | running | admin resume |
| stuck | compensating | admin resume |



# 18. Testing

All numbers below are parsed from the real result files in `evidence/` when this document is built.

| Layer | Tooling | Result | Where |
|---|---|---|---|
| API: unit, API, integration, authorization, concurrency, failure-path, incident, docs drift | Vitest + Supertest, real PostgreSQL (one fresh database per file), real FastAPI process for contract tests | 111 passed | `evidence/assessment-02-backend/` |
| Finance service: engine, API, analytics, OpenAPI contract | pytest + HTTPX | 53 passed | `evidence/assessment-06-reporting/` |
| Frontend: logic, API client, components | Vitest + Testing Library | 30 passed | `evidence/assessment-01-frontend/` |
| End-to-end in a real browser | Playwright + Chromium | 10 passed | `evidence/assessment-12-e2e/` |
| **Total** | | **204 tests** | |

**What the suites cover**
- **Unit and contract:** exact decimal handling, tax rounding invariants (random), reconciliation determinism, report checksums, journal rules, route-vs-documentation drift, Express ↔ FastAPI contract.
- **API and integration:** validation (floats, negatives, bad ids), safe error format, pagination caps, idempotency, the full purchase-to-pay and order-to-cash over HTTP, imports with row errors, webhook signatures.
- **Authorization:** forged scope fields, cross-branch/department/warehouse reads (lists **and** details), module gating, token tampering/expiry/refresh reuse, approval limits, self and creator approval.
- **Concurrency:** parallel receipts on one PO, parallel payments on one invoice, parallel stock issues on one item, parallel approvals, parallel duplicate invoices, concurrent workers.
- **Failure paths and invariants:** every capstone scenario ends with trial-balance, stock-vs-GL, AP/AR subledger, GRNI and workflow checks.
- **Regression tests for defects found by testing** (§25) and for every simulated incident (§24).

**Executed results are in the evidence files; nothing here is fabricated.** Not covered: load/performance testing at production volume, end-to-end tests in CI, automated accessibility (axe), cross-browser, real third-party integrations.

# 19. Docker & Local Setup

## 19.1 Local setup without Docker <span class="tag v">Verified</span>
```powershell
cd C:\Users\hp\Desktop\EnterpriseX
npm install
python -m pip install -r apps\finance-service\requirements.txt
powershell -File scripts\dev-start.ps1            # PostgreSQL :5442, migrations, demo data, finance-service :8311, API :4310, worker
cd apps\web; npm run build; npm start            # UI :3310
```
Step-by-step commands, environment variables and the demo accounts are in `docs/development.md`. Health probes use `127.0.0.1` (not `localhost`, which can resolve to IPv6). The start script refuses to start if a port is taken: on the authoring machine ports 3100, 4100 and 8100 belong to other projects (a real incident, §25), so EnterpriseX uses 3310, 4310, 8311 and 5442.

## 19.2 Docker Compose <span class="tag v">Verified</span> on the Azure VM
Dockerfiles (api/worker, finance-service, web; non-root, health checks) and `docker-compose.yml` (health-gated startup, private `internal` network, persistent volumes, only the proxy publishes ports, a separate one-shot `migrate` service) run on the deployment VM. Docker is not installed on the authoring PC. Running them exposed two defects, both fixed: the API listened on loopback only, and three services built the same image in parallel.

# 20. Git & CI/CD

**Git** <span class="tag v">Verified</span>: 20 commits with imperative, scoped messages, hosted at https://github.com/vibhashverma/EnterpriseX; `scripts/check-migrations.sh` proves migrations are append-only and contiguous (an edited migration, a renumbered one and a gap all fail; an appended one passes). The runtime migration runner also rejects checksum changes.

**Governance files**: `.github/CODEOWNERS` per domain, PR template with schema-change and posting-rule sections, review checklist, recommended branch protection (`docs/governance.md`). Branch protection and release tags were **not applied**.

**CI/CD** <span class="tag n">Partially completed</span>: `ci.yml` ran once on GitHub (commit bec866f): `changes`, `migrations`, `api`, `finance-service` and `docker` passed; `security` **failed** at the Node dependency audit, so the run failed; `deploy-staging` was skipped. `release.yml` never ran and Playwright is not in the pipeline.

# 21. Deployment

Live with synthetic data at https://enterprisex-od1ha.centralindia.cloudapp.azure.com (one Azure VM; checked 2026-12-05/06, and it may since have been stopped).

| Item | Status |
|---|---|
| Application, API, DNS name, HTTPS (Let's Encrypt via Caddy) | <span class="tag v">Verified</span> from outside, including a purchase-to-pay write path and 12 integrity checks |
| Private database and services, generated secrets | <span class="tag v">Verified</span>: internal ports closed, `/metrics` blocked, repository demo password rejected |
| Backups and **restore validation** | <span class="tag v">Verified</span> on the live database: the restored copy is identical (rows per table, trial balance, stock value, journal checksum). Backups stay on the VM disk |
| Reboot and shutdown | <span class="tag v">Verified</span>: stack and data return after a VM reboot; api and worker exit cleanly on SIGTERM |
| Monitoring | health checks and a 5-minute cron health log; **no alerting or external monitoring** |
| Release process | manual script (`deploy/azure/`), not the pipeline; no staging; rollback not rehearsed |

The status table and procedure are in `docs/deployment.md`.

# 22. Assessment Completion

Status vocabulary: **Completed and verified** · **Implemented but not fully verified** · **Mocked** · **Partially completed** · **Not completed**.

| # | Assessment | Implementation (short) | Evidence | Status |
|---|---|---|---|---|
| 01 | ERP frontend architecture | Next.js shell, permission-aware navigation, 8 feature modules, accessible UI | `assessment-01-frontend`, screenshots | Completed and verified |
| 02 | ERP backend architecture | Express modular monolith, 88 routes, safe errors, idempotency | `assessment-02-backend` | Completed and verified |
| 03 | ERP database design | Double-entry ledger, valuation trigger, 10 migrations, DB-enforced integrity | `assessment-03-database` | Completed and verified (no ER image) |
| 04 | ERP authorization | RBAC + branch/department/warehouse scopes, limits, SoD, audit | `assessment-04-authorization` | Completed and verified |
| 05 | Python finance processing | Decimal engine: validation, tax, reconciliation, reports, exports, benchmark | `assessment-05-python-finance` | Completed and verified |
| 06 | FastAPI business reporting | Scoped KPIs with definitions, EXPLAIN evidence | `assessment-06-reporting` | Completed and verified (demo-scale data) |
| 07 | Cross-module workflow engine | Saga, outbox, compensation, recovery | `assessment-07-workflow`, `capstone` | Completed and verified (Postgres queue, not Redis) |
| 08 | ERP integrations | documents, vendor mock + signed webhook, bank import/reconcile, CSV imports, email sandbox | `assessment-08-integrations` | **Mocked** (documents and exports real) |
| 09 | Docker ERP infrastructure | Dockerfiles, Compose on Azure, private network | `assessment-09-infrastructure` | Completed and verified (one VM, no Redis) |
| 10 | Git and domain governance | CODEOWNERS, PR template, migration check | `assessment-10-governance` | **Partially completed** (no branch protection or tags) |
| 11 | ERP CI/CD | path-filtered pipelines, release workflow | `assessment-11-ci-cd` | **Partially completed** (run failed at dependency audit) |
| 12 | ERP end-to-end testing | Playwright flows, concurrency, invariants | `assessment-12-e2e` | Completed and verified |
| 13 | ERP API documentation | OpenAPI, Swagger UI, Postman, state/posting docs, drift tests | `assessment-13-api-docs` | Completed and verified |
| 14 | ERP deployment | Azure VM with HTTPS, backup/restore validation | `assessment-14-deployment` | Completed and verified (single-VM demo) |
| 15 | ERP incident simulation | 12-check integrity monitor, 5 simulated incidents, RCA | `assessment-15-incidents` | Completed (simulated incidents) |
| — | Capstone P2P | failure injection at every stage | `capstone` | Completed and verified |

# 23. Demo Guide

**Accounts** (synthetic; local password `Demo#Pass123`, the live deployment uses a generated one): `proc@`, `warehouse@`, `sales@`, `finance@`, `manager@` (limit 10,000), `director@` (limit 1,000,000), `admin@` `acme.test`.

**Video:** `videos/final-demo/EnterpriseX_Project_Demo.mp4`, 7 min 33 s, recorded from the real application (not a mock-up), with on-screen captions. It shows: login and validation → role-based dashboards and navigation → vendors → purchase order and requisition with approval limits and escalation → goods receipt, stock levels and the ledger → three-way match exception, corrected invoice, duplicate rejected → payment, journals with drill-down, general ledger, trial balance, chart of accounts → order-to-cash across sales, warehouse and finance → reconciliation and bank import → period close and a blocked posting → reports → document attachment → administration (integrity checks, organization, **workflow monitor with a compensated run and a stuck run resumed**, audit trail, users and limits, integrations) → Swagger UI → test results → final status.

**Suggested live-review walkthrough (10 min):** log in as `proc` and create a PO above the manager's limit; show the refusal as `manager` and the approval as `director`; receive as `warehouse`; submit a wrong-price invoice and show the match exception; pay as `finance` and show the trial balance; open the admin integrity checks and the workflow monitor; open `/api/docs`.

# 24. Incident Reports

Five incidents were **simulated** (defects injected into throw-away databases), each with detection by the integrity monitor, diagnosis from data, repair with audited or compensating steps, and a regression test that proves the guard now blocks recurrence. Full RCA: `docs/incidents/INCIDENT_RCA_REPORT.md`; evidence: `evidence/assessment-15-incidents/`.

| Incident | Detected by | Root cause | Fix / prevention |
|---|---|---|---|
| **Ledger imbalance** (stray 37.50 debit on a posted journal) | I1, I2 | posted-entry immutability not enforced for line inserts in an earlier build | audited line removal; `journal_line_guard`; posting gate |
| **Duplicate invoice posting** (`VINV-9001` and `vinv 9001`) | **only** I8: AP still tied out | exact-match uniqueness + race between two POs | reversal; normalised unique key (migration 010); the same race now fails with `23505` |
| **Incorrect stock valuation** (issue costed 100 instead of 75) | **only** I12: silent | caller-supplied cost; no independent check | linked value-only revaluation; trigger-owned valuation; ledger replay check |
| **Partial workflow completion** (crash after receipt) | I11 / monitor | non-atomic multi-step process, worker died | watchdog resume (idempotent); persisted saga state |
| **Inconsistent module data** (PO says 65 received, receipts 60) | I7 + I9 | derived quantities with nothing enforcing agreement | recompute under audit; deferred constraint trigger refuses disagreement at COMMIT |

**Lesson:** different incidents are visible only to different checks. Three of five leave the trial balance green. **Residual risk:** anyone with table-owner rights can disable triggers; production should run the application as a non-owner role and alert on `ALTER TABLE … DISABLE TRIGGER` (not implemented).

<div class="shots">
<figure><img src="../../evidence/screenshots/19-admin-overview.png"/><figcaption>Administration overview with the 12 integrity checks</figcaption></figure>
<figure><img src="../../evidence/screenshots/20-workflow-monitor.png"/><figcaption>Workflow monitor</figcaption></figure>
</div>

# 25. Challenges & Solutions

| Challenge | What happened | Solution |
|---|---|---|
| Money correctness | floats lose cents; JSON numbers hide the problem | NUMERIC in PostgreSQL, decimal strings in JSON/TypeScript, `Decimal` in Python, BigInt for UI totals; floats rejected at every boundary |
| Keeping books and stock in step | separate code paths drift after crashes and retries | one transaction per step; DB triggers for balance, immutability, valuation; reversal-only corrections |
| Concurrency | oversell, double payment, duplicate invoices | row locks in fixed order, advisory locks for idempotency keys, constraints as the last defence, parallel tests |
| Scoped authorization | module check wrongly failed for scoped users; list and detail disagreed for warehouse users | split `needModule` / `require(resource)` / `scopePredicate`; regression tests |
| Missing role permission | the warehouse role could not open sales orders, so shipments were impossible in the UI | found by the end-to-end test; `sales:read` added |
| Silent incidents | duplicate invoice and wrong valuation left every total green | integrity checks that compare modules (I8, I12) and tests that assert them |
| Environment limits | no Docker or Redis on the authoring PC | Postgres queue instead of Redis; containers built and run on the Azure VM |
| **Port collision with other projects** | my API briefly bound 127.0.0.1:4100, a port owned by another project on the machine | stopped immediately; verified the other service unharmed; moved to 3310/4310/8311; the start script refuses on conflicts; lesson saved to memory |
| Test infrastructure | five DB test files created databases in parallel and timed out | sequential files, longer hook timeout, advisory-locked `CREATE DATABASE` |
| Evidence quality | first screenshots caught "Loading…" placeholders; a loose regex clicked the wrong table row | screenshots wait for loaded content; anchored locators |
| Tooling quirks | large shell heredocs mangled backslashes and quotes | generated files with the file tools; verified with typechecks and tests |
| Contract drift | FastAPI advertised floats; docs could drift from routes | tests compare the contract; docs generated from the live route table and drift-tested |

# 26. Limitations

**Not done / not executed (stated plainly)**
- **CI**: the only GitHub Actions run failed at the dependency audit; E2E is not in the pipeline; branch protection and release tags were never applied.
- **Deployment**: one VM, deployed by hand; no alerting or external monitoring, no off-site backups, no staging, rollback not rehearsed. Demo accounting periods end in December 2026.
- **Redis and BullMQ**: not used; a Postgres queue replaces them (no caching layer).
- `scripts/dev-start.ps1` was not run as a single script. The demo video predates the deployment, so its closing card says it was not deployed.

**Mocked:** email (recorded, not sent), vendor API, vendor webhook sender, bank payment export. The bank statements and all master data are synthetic.

**Incomplete features:** credit notes / vendor returns (reversals are used instead); multi-currency; editing organization structure, roles and scopes in the UI; ER diagram as an image; order-to-cash is not a persisted saga; the purchase-to-pay workflow has no end-user start endpoint (it is started programmatically with explicit per-step actors).

**Known weaknesses:** analytics evidence is demo-scale (no production-volume measurements); department-limited users see no consolidated analytics by design; no automated accessibility audit; a single browser (Chromium); the end-to-end suite is order-dependent; the demo uses fixed periods 2026-10/11/12; anyone with table-owner rights can disable the database triggers the integrity story relies on (non-owner application role not implemented); `npm audit` reports advisories in dependencies that were not triaged.

**No real accounting or tax compliance.** Tax rules are synthetic and educational; nothing here is legal, financial or regulatory advice. Any real use needs security, privacy, legal and compliance review (handbook §13).

# 27. Future Improvements
1. Fix the dependency advisories so CI passes, add Playwright and an automated deploy, apply branch protection, add alerting and off-site backups.
2. Redis/BullMQ (or keep the Postgres queue) with measured trade-offs; Redis caching for dashboards.
3. Run the application as a **non-owner** database role; alert on trigger changes; row-level security as a second line of defence.
4. Credit notes and vendor returns, multi-currency with revaluation, fiscal-year close with retained earnings, full-text and saved filters.
5. Persisted order-to-cash saga; a start endpoint and UI for purchase-to-pay straight-through processing.
6. Editable roles, scopes and limits with an audited admin UI; organization editing.
7. Load testing and production-volume `EXPLAIN` evidence; materialised views for heavy analytics.
8. Automated accessibility (axe) and cross-browser tests; visual regression.
9. Real integration adapters (SMTP/provider, vendor API, bank file formats) behind the existing interfaces.

# 28. Interview Preparation

## 28.1 Thirty-second pitch
"EnterpriseX is a multi-branch ERP where every business document updates stock and the double-entry ledger in one database transaction. The database itself enforces the hard rules (balanced entries, immutable posted records, no negative stock, no duplicate invoices), a saga with compensation handles multi-step purchase-to-pay, and authorization is scoped by branch, department and warehouse with approval limits and segregation of duties. I proved it with 204 tests including concurrency, failure injection and five simulated incidents. It is deployed on one Azure VM with HTTPS; the CI pipeline still fails its dependency audit."

## 28.2 Two-minute explanation
Next.js UI → Express API (domain modules) → PostgreSQL, plus a FastAPI service for Decimal-based tax, reconciliation, deterministic reports and analytics, and a worker for the outbox and queue. Posting a receipt inserts the receipt, the stock movement (the trigger computes weighted-average value under a row lock) and the journal in one transaction; invoices are three-way matched; payments are checked for overpayment and segregation of duties. Failures in multi-step flows are compensated with reversing documents or parked as stuck for an operator. A 12-check integrity monitor and an audit trail make problems visible. Honest gaps: CI fails its dependency audit, deployment is manual without alerting, Redis replaced by a Postgres queue, integrations mocked.

## 28.3 Five-minute walk: one user journey from browser to database and back
1. **Browser:** the Procurement Officer opens *Receive goods* on an approved PO. The Next.js page validates the quantities with Zod and calls `POST /api/v1/procurement/purchase-orders/:id/receipts` with an `Idempotency-Key`; the request goes through the Next.js `/api` proxy.
2. **Express:** request id middleware; JWT verified and the **user and scopes reloaded**; zod validates the body (decimal strings only); the route loads the PO and calls `can('inventory:write', {branch, warehouse})`. Out of scope → 404.
3. **Service (one transaction):** advisory lock on the idempotency key (a replay returns the original receipt); `SELECT … FOR UPDATE` on the PO; state check (`approved` or `partially_received`); document number from a locked sequence; insert receipt and lines; `UPDATE po_lines SET received_qty = received_qty + qty` (CHECK constraint refuses over-receipt beyond tolerance).
4. **PostgreSQL:** the insert into `stock_movements` fires `apply_movement`: it locks the balance row, computes value, refuses negative stock and updates the balance. The journal is created as a draft, lines inserted, then `status='posted'` fires the posting gate (balance, period, accounts) and assigns the number. The deferred consistency trigger re-checks `po_lines` at COMMIT.
5. **Back:** commit → JSON `{receiptId, number, journalId, total}` → TanStack Query invalidates the PO, stock and trial-balance queries → the UI shows a success toast and refreshed quantities. The audit log and an outbox event were written in the same transaction.

## 28.4 Topic answers
- **Database and double entry:** every economic event is a balanced pair of debits and credits; posted rows are immutable and reversed, never edited; control accounts (AP, AR, GRNI, Inventory) tie to subledgers (I4–I7).
- **Authorization:** three primitives (module gate, resource check, SQL scope predicate); approval limits escalate; no self-approval; the creator cannot approve or pay; concurrent approvals have one winner (row lock + status check + DB CHECK).
- **Workflow and compensation:** each step is one transaction plus a step record and an outbox event; failure at step N reverses N-1…1 with reversing documents; failures after payment are parked; steps are idempotent so crash recovery cannot duplicate.
- **Capstone:** inject a failure at each stage; assert the books and stock after each; the three-way mismatch leaves a compensated workflow and a reversed receipt, not a half state.
- **Technology choices:** raw SQL because triggers, locks and NUMERIC are the heart of the domain; modular monolith because posting needs ACID; FastAPI for Decimal-pure processing and read-only analytics; Postgres queue because Redis was unavailable (and I say so).
- **Challenges:** see §25: especially silent incidents (duplicate invoice, wrong valuation) that left every total green, which led to the integrity checks.

## 28.5 Likely questions
| Question | Short answer |
|---|---|
| Why no ORM? | The domain lives in triggers, row locks and NUMERIC; an ORM would hide them. Trade-off: more SQL to maintain. |
| How do you stop a duplicate vendor invoice? | A generated normalised key with a unique partial index; the application pre-check is only a friendly message. A race fails with `23505`. |
| How is stock valued? | Moving weighted average computed by a trigger under a row lock; revaluation corrects errors via a linked, value-only movement. |
| What if the worker crashes between steps? | State is persisted; the watchdog resumes; completed steps are no-ops; nothing duplicates. |
| How do you prevent scope leaks? | `scopePredicate` on every list, search, export and report; detail views use `require(resource)`; out-of-scope returns 404. |
| What is *not* verified? | A passing CI run, automated deploy, alerting, Redis, real integrations, production-scale performance. |
| Show a small change live. | e.g. change the approval limit in the seed, or add a field to the PO list; the drift tests will tell you to regenerate docs. |

# 29. Conclusion

EnterpriseX delivers the handbook's core: a working, tested ERP whose business documents keep stock, sub-ledgers and the general ledger consistent by construction, with scoped authorization, approval limits, segregation of duties, a compensating workflow engine, a Python finance/analytics service, generated and drift-tested API documentation, an integrity monitor, five analysed incidents, a real-browser end-to-end suite and a recorded demo. It is equally important what it does **not** show: the CI pipeline does not pass yet and the deployment is a single manually managed VM; Redis was not used; third-party integrations are mocks. Treat those as open work, not as completed claims. Everything marked **Verified** in this document is backed by a file in `evidence/` that came from a real run.
