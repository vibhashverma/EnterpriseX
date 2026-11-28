# Assessment 11: ERP CI/CD

**Status: prepared, NOT executed.** There is no GitHub remote, so no workflow has ever run and there is **no CI run evidence**.

## What exists
- `.github/workflows/ci.yml`: path-filtered, dependency-ordered jobs: `changes` → `migrations` (append-only check + apply to a fresh DB twice) → `api` (typecheck, all API tests incl. contract/docs-drift, real FastAPI started) · `finance-service` (pytest, benchmark) · `security` (npm audit, pip-audit, gitleaks, no committed `.env`) → `docker` (builds, `compose config`) → `deploy-staging` (environment-gated, post-deploy smoke test).
- `.github/workflows/release.yml`: tag must be on `main`; `production` environment with required reviewers; backup → migrate → roll out → smoke.
- `scripts/check-migrations.sh`, `scripts/smoke.sh`, `scripts/deploy.sh`.

## Verified
- Both workflow files parse as YAML (this caught a real syntax error).
- Every command in the workflows was run locally in the same form (tests, typecheck, migrations, migration check, compose config shape): see the other evidence folders.
- Not verified: runner environment differences, the E2E job (Playwright is **not** in CI yet), caching, secrets, the deploy scripts.
