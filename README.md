# EnterpriseX: Integrated Finance, Procurement, Inventory & Sales ERP

A modular ERP built for the "Project 08" assessment: purchasing, vendors, goods receipt, stock ledger, sales, invoicing, payments, approvals, double-entry finance, reconciliation, reporting and audit. **All data is synthetic. No real payments, banking or tax compliance.**

> **Read [reports/final-assessment/FINAL_PROJECT_REPORT.md](reports/final-assessment/FINAL_PROJECT_REPORT.md) first.** It states, per assessment, what is verified, what is mocked and what is incomplete (the CI dependency audit fails, no alerting, no Redis).

## Live demo
**https://enterprisex-od1ha.centralindia.cloudapp.azure.com**

| Email | Password | Role |
|---|---|---|
| `proc@acme.test` | `Visitor-Demo-2026!` | Procurement Officer (Head Office, Operations) |

Shared public account with synthetic data only: do not enter anything real. It cannot approve, pay, post to the ledger or administer; the other accounts are private. Five wrong passwords lock it for 15 minutes. The server may be switched off at any time.

## Architecture
```
Browser → Next.js (3310) → Express API (4310, domain modules) → PostgreSQL (5442, system of record)
                                   │  └→ Worker: outbox relay, PG job queue, saga watchdog
                                   └──→ FastAPI finance-service (8311): journal validation, tax, reconciliation, exports, deterministic reports, analytics
```
Modular monolith with one database (a posting, its stock movement and its journal must be one transaction). See [ARCHITECTURE.md](ARCHITECTURE.md), [DECISIONS.md](DECISIONS.md), [docs/api/STATE_MACHINES_AND_POSTING.md](docs/api/STATE_MACHINES_AND_POSTING.md).

## Prerequisites (versions used)
Node 22 · npm 10 · Python 3.13 (`fastapi uvicorn pydantic psycopg2 pytest httpx`) · PostgreSQL 18 binaries · Git · (Playwright Chromium for E2E and the demo video; `imageio-ffmpeg` to convert the recording to MP4).
Docker and Redis are **not** required for the documented local setup.

## Local setup (Windows / PowerShell)
```powershell
cd C:\Users\hp\Desktop\EnterpriseX
npm install
python -m pip install -r apps\finance-service\requirements.txt
powershell -File scripts\dev-start.ps1        # private PostgreSQL :5442, migrations, demo data, finance-service, API, worker
cd apps\web; npm run build; npm start         # UI on http://127.0.0.1:3310
```
Step-by-step commands, ports and env variables: [docs/development.md](docs/development.md). Copy `.env.example` to `.env`; never commit `.env`.
Ports 4310/8311/3310/5442 were verified free on the authoring machine; **check yours** (other projects commonly use 3000/3100/4000/4100/8000/8100). The start script refuses to start on a conflict.

Demo accounts (synthetic; password `Demo#Pass123`): `proc@`, `warehouse@`, `sales@`, `finance@`, `manager@` (limit 10,000), `director@` (limit 1,000,000), `admin@` `acme.test`.

## Database
```powershell
npm -w apps/api run migrate                      # ordered, checksummed, append-only (010 migrations)
npm -w apps/api run demo -- enterprisex          # synthetic seed + demo activity (add --reset to rebuild)
```

## Tests
```powershell
npm -w apps/api run typecheck; npm -w apps/api test          # API: unit, API, integration, authz, concurrency, failure injection, docs drift, incidents
cd apps\finance-service; python -m pytest -q; python bench.py  # Python engine + FastAPI + analytics + contract; benchmark
cd apps\web; npx vitest run; npx playwright test             # components; real-browser E2E (rebuilds its own DB; needs `npm run build` first)
bash scripts/check-migrations.sh origin/main                 # migration governance
powershell -File scripts\backup-restore-validate.ps1         # backup + restore validation
```

## API documentation
Swagger UI at `/api/docs` (served by the API), OpenAPI in `docs/api/openapi.json`, Postman collection in `docs/api/`. `npm -w apps/api run docs:api` regenerates them; a test fails if they drift from the routes.

## Deployment
One Azure VM running `docker-compose.yml` behind Caddy (HTTPS), set up with `deploy/azure/`. Procedure, verified items and gaps: [docs/deployment.md](docs/deployment.md). The GitHub Actions deploy job is not used.

## Repository map
`apps/api` Express API + worker · `apps/finance-service` FastAPI · `apps/web` Next.js · `database/migrations` · `docs/` · `evidence/` (per-assessment evidence + screenshots) · `reports/` · `videos/final-demo/` · `scripts/` · `deploy/` · `.github/`
