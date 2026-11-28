# Development guide (Windows / PowerShell, no Docker required)

## Prerequisites (versions verified on the authoring machine)
Node 22, npm 10, Python 3.13 (`fastapi`, `uvicorn`, `pydantic`, `pytest`, `httpx`, `psycopg2`), PostgreSQL 18 binaries, Git.
Redis and Docker were **not** available; see DECISIONS.md D-03/D-04.

## One-command start
```powershell
cd C:\Users\hp\Desktop\EnterpriseX
npm install
python -m pip install -r apps\finance-service\requirements.txt
powershell -File scripts\dev-start.ps1
```
Starts a private PostgreSQL on **127.0.0.1:5442**, applies migrations, loads synthetic demo data, then starts the finance-service (8311), API (4310) and worker. It refuses to start if a port is taken.

## Step by step
```powershell
# database (own data dir; does not touch any other PostgreSQL on the machine)
& "C:\Program Files\PostgreSQL\18\bin\initdb.exe" -D .pgdata -U erp_admin -A trust -E UTF8 --locale=C
& "C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe" -D .pgdata -o "-p 5442 -c listen_addresses=127.0.0.1" -l .pgdata\server.log start
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h 127.0.0.1 -p 5442 -U erp_admin -d postgres -c "create database enterprisex"

# env: copy and edit (never commit .env)
Copy-Item .env.example .env

# migrations + synthetic data
npm -w apps/api run migrate
npm -w apps/api run demo -- enterprisex            # add --reset to rebuild

# services (three terminals)
cd apps\finance-service; $env:SERVICE_TOKEN="change-me-service-to-service-token"; $env:ANALYTICS_DATABASE_URL="postgresql://erp_admin@127.0.0.1:5442/enterprisex"; python -m uvicorn app.main:app --host 127.0.0.1 --port 8311
cd apps\api; $env:DATABASE_URL="postgres://erp_admin@127.0.0.1:5442/enterprisex"; npm run dev
cd apps\api; $env:DATABASE_URL="postgres://erp_admin@127.0.0.1:5442/enterprisex"; npm run worker
```
Health probes must use `127.0.0.1` (not `localhost`, which may resolve to IPv6): `Invoke-RestMethod http://127.0.0.1:4310/ready`.

## Demo accounts (synthetic; password for all: `Demo#Pass123`)
| Email | Role | Scope / limit |
|---|---|---|
| proc@acme.test | Procurement Officer | HQ / Operations |
| warehouse@acme.test | Warehouse Operator | HQ, warehouse WH-HQ |
| sales@acme.test | Sales User | HQ / Sales, WH-HQ |
| finance@acme.test | Finance Officer | org-wide; posts, pays, closes periods |
| manager@acme.test | Department Manager | HQ / Operations, approval limit 10,000 |
| director@acme.test | Department Manager | org-wide, approval limit 1,000,000 |
| admin@acme.test | ERP Administrator | org-wide admin |

## Tests
```powershell
npm -w apps/api run typecheck
npm -w apps/api test                                 # 95 tests; each DB test file builds its own database on :5442
cd apps\finance-service; python -m pytest -q         # 53 tests (analytics tests need: npm -w apps/api run demo -- enterprisex_analytics --reset)
python bench.py                                      # report-engine benchmark
python explain.py                                    # EXPLAIN ANALYZE of every analytics query
npm -w apps/api run docs:api                         # regenerate OpenAPI / Postman / state docs (a test fails if they drift)
```
DB tests need a PostgreSQL superuser URL in `TEST_ADMIN_URL` (default `postgres://erp_admin@127.0.0.1:5442/postgres`).

## Architecture quick reference
See ARCHITECTURE.md and docs/api/STATE_MACHINES_AND_POSTING.md. Rules worth remembering:
- Money/quantities are `NUMERIC` in PostgreSQL, **strings** in JSON and TypeScript, `Decimal` in Python. Never floats.
- Posted records are never edited or deleted: reversals/compensations only (enforced by triggers).
- Authorization is server-side: `needModule` (does the user hold the permission anywhere?) vs `require(…, resource)` (does a scope cover *this* resource?) vs `scopePredicate` (SQL filter for lists/exports).
- The refresh cookie `Path` is `/api/v1/auth`; the Next.js proxy must expose the API under the same path or sessions are lost on reload.
