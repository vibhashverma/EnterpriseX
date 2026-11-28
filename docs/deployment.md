# Deployment (Assessments 09, 11, 14) — read the status column first

| Requirement | Artifact | Status |
|---|---|---|
| Dockerfiles (api, worker, finance-service) | `apps/*/Dockerfile` | **Prepared, not built** (Docker not installed) |
| Docker Compose with health-gated startup, private network, volumes | `docker-compose.yml` | **Prepared; YAML-validated only, never run** |
| Local run without Docker | `scripts/dev-start.ps1`, docs/development.md | **Verified by hand**: migrations, API, finance-service and DB were started with the same commands and probed over HTTP (evidence/assessment-09-infrastructure). The `dev-start.ps1` wrapper itself was **not run** as one script. |
| Reproducible config per environment | `.env.example`, `deploy/env/{staging,production}.env.example` | Prepared; placeholders only, no secrets committed |
| Reverse proxy + HTTPS | `deploy/Caddyfile` (automatic certificates) | **Prepared, not deployed** (no domain or VM) |
| Private database/Redis | Compose `internal` network, no published DB port | Prepared (not run). Redis is not used (D-03). |
| Controlled migrations | separate `migrate` service / `deploy.sh … migrate`, backup first | Runner **verified**; deploy procedure prepared |
| Backups + restore validation | `scripts/backup-restore-validate.ps1` | **Verified** locally: restore is identical (row counts, trial balance, stock value, journal checksum); corrupted dump rejected. Evidence: `evidence/assessment-14-deployment/` |
| CI/CD | `.github/workflows/ci.yml`, `release.yml` | **Prepared; never executed** (no GitHub remote). Syntax validated as YAML; every command was run locally |
| Monitoring | `/health`, `/ready`, `/metrics` (stuck workflows, dead jobs, outbox lag, match exceptions), structured JSON logs with request ids | Endpoints **verified** by tests; no external monitoring stack deployed |
| Live URL / HTTPS evidence / DNS | — | **Not available**: no cloud VM, domain or credentials were provided |

## Environments
| | local | staging | production-like |
|---|---|---|---|
| Database | private PG on :5442 | compose `postgres` volume | managed PG or compose volume with scheduled dumps |
| Secrets | `.env` (git-ignored) | GitHub environment secrets → host env | secret store; rotated; distinct from staging |
| Exposure | 127.0.0.1 only | proxy 80/443 only | proxy 80/443 only; `/metrics`, `/ready` blocked at proxy |
| Release | manual | auto on `main` after CI green + smoke test | tag `vX.Y.Z` + required reviewer approval |

## Release procedure (production)
1. Tag `vX.Y.Z` on a commit already on `main` → `release.yml`.
2. Reviewer approves the `production` environment.
3. **Backup** (`pg_dump -Fc`) → **migrate** (`migrate` service, backward-compatible only) → **roll out** → **smoke** (`scripts/smoke.sh`: anonymous API call is 401, `/metrics` is 404, URL is HTTPS).
4. Rollback: redeploy previous tag; schema stays (migrations are backward compatible); restore the pre-release dump only for data corruption.

## Security notes
Non-root containers; DB and finance-service on an internal network; the analytics service connects with `erp_readonly` (SELECT only, no users/tokens/audit/bank references — migration 009); service-to-service token; webhook HMAC; refresh cookie `HttpOnly; SameSite=Strict; Secure` in production.
