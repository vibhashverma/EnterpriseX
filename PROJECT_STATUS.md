# PROJECT_STATUS — EnterpriseX
Updated: 2026-11-28

## Current phase
Backend, FastAPI, integrations, API docs, infra/CI/governance files done. Node 95 tests, Python 53. Remaining: Next.js frontend (A01), incident RCAs (A15), per-assessment evidence READMEs, demo video, PDF, final report. Docker/CI/deploy are PREPARED but not executable here.

## Environment (verified 2026-11-28)
| Component | State |
|---|---|
| Node 22.23.3 / npm 10.9.3 | OK |
| Python 3.13.5 (anaconda); fastapi, pydantic, pytest, httpx importable | OK |
| Git 2.51 | OK, local repo only. **No GitHub remote; `gh` missing** |
| PostgreSQL 18.4 | System service on :5432 needs a password not available to me (belongs to other work). **Private instance started at 127.0.0.1:5442**, data in `.pgdata/` (gitignored), db `enterprisex`, trust auth, local only |
| Redis | **Missing** (something else listens on :6379; not touched). Fallback: Postgres-backed job queue (DECISIONS D-03). Redis/BullMQ = **Not executed** |
| Docker | **Missing**. Dockerfiles/Compose will be written but **cannot be run or verified here** → "Not executed" |
| ffmpeg / screen recorder | Missing; Playwright not installed. Video: try Playwright video capture, else script + storyboard |
| Ports in use by OTHER projects (never touch) | 3000, 3100, 4000, 4100, 5432, 6379, 8000, 8100, 8310 (verified by owning process 2026-11-28) |
| Ports chosen (verified free) | web 3310, api 4310, finance-service 8311, postgres 5442 |

## Completed
- Phase 0 planning docs (ARCHITECTURE, DECISIONS, TODO)
- Migration runner (ordered, checksummed, gap-checked) + 001 platform + 002 finance; 12 DB invariant tests pass (evidence/assessment-03-database)

- Auth (JWT + rotating refresh, lockout, revocation), RBAC + branch/dept/warehouse scopes, approval limits, no-self-approval, SoD, concurrent-approval safety; P2P services with idempotency, 3-way match, compensation (evidence/assessment-04-authorization, evidence/capstone)

- Saga engine (persisted state, crash resume, compensation, stuck+recovery), transactional outbox, PG job queue with retry/dead-letter (evidence/capstone)
- FastAPI finance-service: journal validation, tax (line/document rounding, inclusive), reconciliation, deterministic reports w/ checksum, journal export, bank CSV import w/ row errors; benchmark (evidence/assessment-05-python-finance)

- A06 analytics (metric definitions, scoped KPIs, EXPLAIN evidence); A08 integrations (documents, vendor mock + HMAC webhook, bank import/reconcile, CSV imports, email sandbox); stock adjustments; finance/admin routes; worker; A13 OpenAPI + Postman + state/posting docs with drift tests; Express<->FastAPI contract tests

- Infra: Dockerfiles, compose, Caddyfile, env templates, CI + release workflows (YAML-validated, never run), CODEOWNERS, PR template, migration governance script (verified positive+negative), backup/restore validation (VERIFIED locally), live local smoke test (VERIFIED)

## Known issues / blockers
- Bug found and fixed by tests: module-level permission checks wrongly failed for scoped users (needModule vs resource-scoped require); FastAPI schema advertised floats for money fields.
- Port incident 2026-11-28: ports 4100/8100/3100 belong to other projects; my API briefly shared 127.0.0.1:4100, stopped, EnterpriseX moved to 4310/8311/3310 (see evidence/assessment-09-infrastructure).
- Graceful SIGTERM shutdown implemented but not exercised (Windows).
- No Docker, Redis, gh, cloud credentials → assessments 09, 11 (run), 14 only partially verifiable.

## Next
Migrations 001–007, migration runner, DB invariant tests.
