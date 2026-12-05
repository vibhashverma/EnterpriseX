# 18. Testing

All numbers below are parsed from the real result files in `evidence/` when this document is built.

| Layer | Tooling | Result | Where |
|---|---|---|---|
| API: unit, API, integration, authorization, concurrency, failure-path, incident, docs drift | Vitest + Supertest, real PostgreSQL (one fresh database per file), real FastAPI process for contract tests | {{API_TESTS}} | `evidence/assessment-02-backend/` |
| Finance service: engine, API, analytics, OpenAPI contract | pytest + HTTPX | {{PY_TESTS}} | `evidence/assessment-06-reporting/` |
| Frontend: logic, API client, components | Vitest + Testing Library | {{WEB_TESTS}} | `evidence/assessment-01-frontend/` |
| End-to-end in a real browser | Playwright + Chromium | {{E2E_TESTS}} | `evidence/assessment-12-e2e/` |
| **Total** | | **{{TESTS_TOTAL}} tests** | |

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

**Git** <span class="tag v">Verified</span>: {{COMMITS}} commits with imperative, scoped messages, hosted at https://github.com/vibhashverma/EnterpriseX; `scripts/check-migrations.sh` proves migrations are append-only and contiguous (an edited migration, a renumbered one and a gap all fail; an appended one passes). The runtime migration runner also rejects checksum changes.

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
| 02 | ERP backend architecture | Express modular monolith, {{ROUTES}} routes, safe errors, idempotency | `assessment-02-backend` | Completed and verified |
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

**Video:** `videos/final-demo/EnterpriseX_Project_Demo.mp4`, {{VIDEO_DURATION}}, recorded from the real application (not a mock-up), with on-screen captions. It shows: login and validation → role-based dashboards and navigation → vendors → purchase order and requisition with approval limits and escalation → goods receipt, stock levels and the ledger → three-way match exception, corrected invoice, duplicate rejected → payment, journals with drill-down, general ledger, trial balance, chart of accounts → order-to-cash across sales, warehouse and finance → reconciliation and bank import → period close and a blocked posting → reports → document attachment → administration (integrity checks, organization, **workflow monitor with a compensated run and a stuck run resumed**, audit trail, users and limits, integrations) → Swagger UI → test results → final status.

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
"EnterpriseX is a multi-branch ERP where every business document updates stock and the double-entry ledger in one database transaction. The database itself enforces the hard rules (balanced entries, immutable posted records, no negative stock, no duplicate invoices), a saga with compensation handles multi-step purchase-to-pay, and authorization is scoped by branch, department and warehouse with approval limits and segregation of duties. I proved it with {{TESTS_TOTAL}} tests including concurrency, failure injection and five simulated incidents. It is deployed on one Azure VM with HTTPS; the CI pipeline still fails its dependency audit."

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
