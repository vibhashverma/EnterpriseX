<section class="cover">
<div class="cover-inner">
<p class="kicker">Technical Skills Evaluation Cohort · Project 08</p>
<h1 class="cover-title">EnterpriseX</h1>
<p class="cover-sub">Integrated Finance, Procurement, Inventory &amp; Sales ERP</p>
<p class="cover-desc">A modular ERP connecting purchasing, vendors, goods receipt, stock ledger, sales, invoicing, payments, approvals, double-entry finance, reconciliation, reporting and audit. Complete project explanation, with evidence labels.</p>
<table class="cover-table">
<tr><th>Technologies</th><td>Next.js (App Router) · React · TypeScript · Tailwind · TanStack Query · Zod · Node.js · Express · FastAPI · Pydantic · PostgreSQL · Playwright · Vitest · pytest</td></tr>
<tr><th>Completion date</th><td>{{DATE}}</td></tr>
<tr><th>Size</th><td>{{ROUTES}} API routes · {{MIGRATIONS}} migrations · {{TESTS_TOTAL}} automated tests · {{COMMITS}} commits at build time (local repository)</td></tr>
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
{{POSTING_TABLE}}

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
