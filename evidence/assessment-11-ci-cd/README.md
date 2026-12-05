# Assessment 11: ERP CI/CD

**Status: partially completed. The pipeline has run once on GitHub and FAILED overall.** See `github-actions-run.txt` ([run](https://github.com/vibhashverma/EnterpriseX/actions/runs/46237008211)).

| Job | Result |
|---|---|
| `changes`, `migrations`, `api`, `finance-service`, `docker` | **passed** |
| `security` | **failed** at the Node dependency audit (`next`/`postcss` and `zod` advisories, see the final report §8); Python audit and secret scan therefore did not run |
| `deploy-staging` | skipped |
| `release.yml` | never run (no release tag) |

## What exists
- `.github/workflows/ci.yml`: path-filtered, dependency-ordered jobs: `changes` → `migrations` → `api` · `finance-service` · `security` → `docker` → `deploy-staging` (environment-gated, post-deploy smoke test).
- `.github/workflows/release.yml`: tag must be on `main`; `production` environment with required reviewers; backup → migrate → roll out → smoke.
- `scripts/check-migrations.sh`, `scripts/smoke.sh`, `scripts/deploy.sh`.

## Not done
- The Playwright end-to-end suite is not in the pipeline.
- The Azure deployment (Assessment 14) was made from the developer PC with `deploy/azure/`, **not** by this pipeline.
- The run is for commit bec866f, before the Azure deployment changes.
