# EnterpriseX: Final Project Report

Integrated Finance, Procurement, Inventory & Sales ERP · Project 08 · all data synthetic · generated from the evidence in this repository.

**Read this first.** The core product (ledger, stock, procurement, sales, approvals, scoped authorization, workflow with compensation, Python finance/analytics service, UI, API documentation, incident analysis) is implemented and **verified by real test runs**. The infrastructure side is **not**: Docker, GitHub Actions and cloud deployment were **never executed** (no Docker, no GitHub remote, no cloud account), Redis/BullMQ were not used, and every third-party integration is a mock or sandbox. Those items are marked below and must not be read as completed.

## 1. Project overview
A modular ERP where each business document updates stock and the double-entry ledger in one database transaction. Six roles work through a Next.js UI; an Express API owns the business rules; PostgreSQL enforces the integrity rules; a FastAPI service does Decimal-based finance processing and analytics; a worker runs the outbox, queue and saga watchdog.

## 2. Architecture
Browser → Next.js (3310) → Express API (4310, domain modules) → PostgreSQL (5442); Express → FastAPI finance-service (8311, service token, read-only analytics role); Worker for outbox/jobs/watchdog. Modular monolith with one database (a posting, its stock movement and its journal must be atomic). See `ARCHITECTURE.md`, `DECISIONS.md`, `reports/project-explanation/…pdf`.

## 3. Technologies
Next.js 15 / React 19 / TypeScript / Tailwind 4 / TanStack Query / Zod · Node 22 / Express 4 / `pg` (raw SQL) · Python 3.13 / FastAPI / Pydantic 2 · PostgreSQL 18 · Vitest, Supertest, Testing Library, pytest, HTTPX, Playwright · Docker/Compose/GitHub Actions/Caddy (prepared only).
**Substitutions needing evaluator approval:** Postgres-backed queue and outbox instead of Redis/BullMQ (Redis not installed). Raw SQL instead of an ORM is a justified choice (handbook allows "selected and justified").

## 4. Assessment statuses
| # | Assessment | Status | Evidence |
|---|---|---|---|
| 01 | ERP frontend architecture | **Completed and verified** | `evidence/assessment-01-frontend`, 26 screenshots |
| 02 | ERP backend architecture | **Completed and verified** | `evidence/assessment-02-backend` |
| 03 | ERP database design | **Completed and verified** (no ER diagram image) | `evidence/assessment-03-database` |
| 04 | ERP authorization | **Completed and verified** | `evidence/assessment-04-authorization` |
| 05 | Python finance processing | **Completed and verified** | `evidence/assessment-05-python-finance` |
| 06 | FastAPI business reporting | **Completed and verified** at demo-scale data | `evidence/assessment-06-reporting` |
| 07 | Cross-module workflow engine | **Completed and verified** (Postgres queue, not Redis) | `evidence/assessment-07-workflow`, `capstone` |
| 08 | ERP integrations | **Mocked**: documents/exports real; email, vendor API, bank export are mocks | `evidence/assessment-08-integrations` |
| 09 | Docker ERP infrastructure | **Partially completed**: local run verified; Docker files **never built or run** | `evidence/assessment-09-infrastructure` |
| 10 | Git and domain governance | **Partially completed**: migration governance verified; no remote, so protections/tags not applied | `evidence/assessment-10-governance` |
| 11 | ERP CI/CD | **Not executed**: workflows written and YAML-validated, never run | `evidence/assessment-11-ci-cd` |
| 12 | ERP end-to-end testing | **Completed and verified** (local only, not in CI) | `evidence/assessment-12-e2e` |
| 13 | ERP API documentation | **Completed and verified** | `evidence/assessment-13-api-docs`, `docs/api/` |
| 14 | ERP deployment | **Partially completed**: backup/restore verified; **nothing deployed** | `evidence/assessment-14-deployment` |
| 15 | ERP incident simulation | **Completed** (incidents are simulated; tooling and tests are real) | `evidence/assessment-15-incidents`, `docs/incidents/` |
| — | Capstone: purchase-to-pay | **Completed and verified** | `evidence/capstone` |

## 5. Functional completion
Implemented and verified: chart of accounts, periods and close/reopen, tax codes, vendors, customers, items, warehouses and organization view; **purchase requisitions** → approval → purchase orders; goods receipt; stock ledger and weighted-average valuation; vendor invoices with three-way match; vendor payments; sales orders, reservation, shipment, customer invoices and receipts; approvals with limits, escalation and segregation of duties; stock adjustments with approval and revaluation; manual journals with drill-down and general ledger; reconciliation (subledger ↔ GL, bank import ↔ payments); reporting and executive dashboards; audit trail; integrations (see §3 status); administration (workflow monitor, jobs, users, integrity checks).
**Not implemented:** credit notes / vendor returns, multi-currency, editing roles/scopes/organization in the UI, order-to-cash as a persisted saga, an end-user start endpoint for the purchase-to-pay workflow.

## 6. Test results (real runs; files in `evidence/`)
| Suite | Result |
|---|---|
| API (Vitest + Supertest, real PostgreSQL, real FastAPI for contract tests): unit, API, integration, authorization, concurrency, failure injection, incidents, docs drift | **111 passed** (10 files) |
| Finance service (pytest + HTTPX): engine, API, analytics against the demo DB, OpenAPI contract | **53 passed** |
| Frontend (Vitest + Testing Library) | **30 passed** (3 files) |
| End-to-end (Playwright + Chromium, real stack, fresh DB per run) | **10 passed** |
| **Total** | **204** |
| Typecheck | API and web: clean |
| Benchmark | trial balance of 400,000 lines ≈ 2 s, identical checksum for shuffled input |
Not run: any CI execution, load/performance at production volume, automated accessibility audit, cross-browser.

## 7. Build results
`next build` succeeds (all routes). `tsc --noEmit` clean for API and web. Docker image builds: **not executed**.

## 8. Security verification
Verified by tests: server-side authorization on every path incl. lists/details/exports/reports; forged branch/department/warehouse/approver/amount rejected; token tampering/expiry; refresh rotation with reuse detection; lockout; immediate deactivation; approval limits, self/creator approval, concurrent approvals; segregation of duties on payments and adjustments; input validation (floats/negatives/oversize/bad ids); safe errors (no SQL/stack); webhook HMAC with replay window; hostile filenames; no secrets in git (`.env` ignored, placeholders only); read-only analytics role; immutable posted records at the database level.
**Dependency audit** (`npm audit --omit=dev`, real run): **3 advisories (2 high, 1 moderate)**: `postcss` (bundled in `next`) and `zod` < 4.6.6 (memory exhaustion on oversized constrained collections). Fixes are breaking-major upgrades (Next 16, Zod 4) that were **not applied**. Mitigations present: 4 MB body limit and `.max()` on every array in request schemas. **The CI security job (`--audit-level=high`) would currently fail** until these are upgraded.
Not verified: HTTPS/TLS (no deployment), secret scanning in CI, penetration testing.

## 9. Capstone verification
Failure injected at every stage (journal failure on receipt, three-way mismatch, duplicate invoice sequential and parallel, vendor timeout/duplicate webhook, crash between stages and mid-compensation, payment failure after AP is posted, return after receipt, closed period, direct manipulation). After each: trial balance balances; stock ledger = balances = Inventory GL; GRNI/AP/AR match documents; no workflow undefined. `evidence/capstone/`, `evidence/assessment-15-incidents/`.

## 10. Local run
```powershell
cd C:\Users\hp\Desktop\EnterpriseX
npm install; python -m pip install -r apps\finance-service\requirements.txt
powershell -File scripts\dev-start.ps1
cd apps\web; npm run build; npm start
```
Details: `README.md`, `docs/development.md`. Verified by hand (components started with the same commands and probed over HTTP); the wrapper script was not run as one script. **Check ports before running: other projects use 3100/4100/8100 on the authoring machine.**

## 11. Docker instructions (not executed)
`docker compose up -d --build` with `POSTGRES_PASSWORD`, `JWT_ACCESS_SECRET`, `SERVICE_TOKEN`, `WEBHOOK_SECRET`, `ANALYTICS_RO_PASSWORD` set. **Never run here; expect defects.** `docs/deployment.md`.

## 12. Demo accounts (synthetic; password `Demo#Pass123`)
`proc@`, `warehouse@`, `sales@`, `finance@`, `manager@` (limit 10,000), `director@` (limit 1,000,000), `admin@` `acme.test`.

## 13. URLs
Local only: UI http://127.0.0.1:3310 · API http://127.0.0.1:4310 (Swagger UI `/api/docs`) · finance-service http://127.0.0.1:8311. **GitHub URL: none** (local git repository). **Live application URL: none.**

## 14. Deliverable paths
| Deliverable | Path |
|---|---|
| Explanation PDF + Markdown source | `reports/project-explanation/EnterpriseX_Complete_Project_Explanation.pdf` / `.md` |
| Demo video | `videos/final-demo/EnterpriseX_Project_Demo.mp4`: real recording of the running app, 7 min 33 s with captions (slightly under the suggested 8–15 min), no narration audio |
| Evidence | `evidence/` (index: `evidence/README.md`) · screenshots `evidence/screenshots/` |
| API docs | `docs/api/` (OpenAPI, Postman, state machines and posting rules, FastAPI OpenAPI) · `/api/docs` |
| Incident RCA | `docs/incidents/INCIDENT_RCA_REPORT.md` |
| Status files | `PROJECT_STATUS.md`, `TODO.md`, `ARCHITECTURE.md`, `DECISIONS.md` |

## 15. Mocks and limitations
**Mocks:** email (recorded, not sent), vendor API, vendor webhook sender, bank payment export; all master data and bank statements are synthetic.
**Limitations:** see the bullet lists in `reports/project-explanation/…` §26: no Docker/CI/deployment execution, no Redis, demo-scale performance evidence, department-limited users see no consolidated analytics, order-dependent E2E suite, fixed demo periods (2026-10..12), table owners can disable triggers (non-owner app role not implemented), untriaged-upgrade dependency advisories (above).

## 16. Deployment status
**Not deployed.** Prepared: Dockerfiles, Compose, Caddy (automatic HTTPS), environment templates, CI/CD and release workflows, deploy and smoke scripts. **Verified:** backup and restore validation (restored copy identical to source; truncated dump rejected). No domain, DNS, HTTPS or hosted monitoring.

## 17. Self-assessment against the handbook scoring dimensions
Unreviewed estimate (evaluator scoring may differ). Dimensions: functional correctness /30 · architecture /25 · code quality /15 · testing and error handling /15 · documentation and demo /15.
| # | F | A | Q | T | D | Total | Why (cited) |
|---|---|---|---|---|---|---|---|
| 01 | 26 | 21 | 12 | 13 | 12 | 84 | real browser tests; no axe audit |
| 02 | 27 | 22 | 13 | 14 | 12 | 88 | 111 API tests |
| 03 | 28 | 23 | 13 | 13 | 11 | 88 | DB-enforced rules; no ER image |
| 04 | 28 | 22 | 13 | 14 | 12 | 89 | scope/limit/SoD/concurrency tests |
| 05 | 28 | 22 | 13 | 14 | 12 | 89 | Decimal engine, benchmark |
| 06 | 25 | 20 | 12 | 12 | 11 | 80 | demo-scale evidence only |
| 07 | 27 | 21 | 13 | 14 | 12 | 87 | no Redis; O2C not a saga |
| 08 | 22 | 18 | 12 | 12 | 10 | 74 | mocks only |
| 09 | 12 | 12 | 8 | 3 | 8 | 43 | Docker never run |
| 10 | 14 | 14 | 10 | 8 | 10 | 56 | no remote |
| 11 | 10 | 12 | 9 | 3 | 9 | 43 | never executed |
| 12 | 26 | 21 | 13 | 14 | 12 | 86 | local only |
| 13 | 27 | 22 | 13 | 14 | 13 | 89 | drift tests |
| 14 | 8 | 10 | 7 | 4 | 9 | 38 | not deployed |
| 15 | 26 | 21 | 13 | 14 | 13 | 87 | simulated incidents |
| **Sum** | | | | | | **1121 / 1500 (≈ 75%, "Competent")** | |
No known critical failure in ledger balance, cross-module consistency or authorization. The three weakest assessments (09, 11, 14) are weak because their evidence does not exist, not because of known defects.

## 18. Remaining blockers
Docker installation, a GitHub remote, a cloud VM/domain, and (optionally) Redis. With those: build and run Compose, run CI (add Playwright), deploy, upgrade `next`/`zod`, apply branch protection.

## 19. Learner completion checklist
| Item | Status |
|---|---|
| I have completed all 15 assessments and can demonstrate each one | **Partially**: 09, 10, 11, 14 only partly demonstrable (see §4) |
| Repository has meaningful commits and no secrets | Yes (local history; no secrets) |
| Application can be installed and run using the documented steps | Yes, locally on Windows; Docker route not run |
| Automated tests pass and cover success and failure cases | Yes (204) |
| API documentation and diagrams match the implementation | Yes (drift-tested; ER shown as an overview diagram) |
| Deployed app uses HTTPS and does not expose the database publicly | **Not applicable: nothing deployed** |
| Limitations, assumptions and mocked services documented | Yes |
| Prepared to explain and modify the implementation in a live review | Yes (PDF §28 interview preparation) |
