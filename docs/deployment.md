# Deployment (Assessments 09, 11, 14) — read the status column first

| Requirement | Artifact | Status |
|---|---|---|
| Dockerfiles (api, worker, finance-service, web) | `apps/*/Dockerfile` | **Built and running** on the Azure VM |
| Docker Compose with health-gated startup, private network, volumes | `docker-compose.yml` | **Verified** on the Azure VM, including a reboot |
| Local run without Docker | `scripts/dev-start.ps1`, docs/development.md | **Verified by hand**: migrations, API, finance-service and DB were started with the same commands and probed over HTTP (evidence/assessment-09-infrastructure). The `dev-start.ps1` wrapper itself was **not run** as one script. |
| Reproducible config per environment | `.env.example`, `deploy/env/{staging,production}.env.example`, `deploy/azure/setup-on-vm.sh` | Placeholders only in git; VM secrets generated on the VM. No separate staging environment |
| Reverse proxy + HTTPS | `deploy/Caddyfile` (automatic certificates) | **Verified** on the live deployment |
| Private database/Redis | Compose `internal` network, no published DB port | **Verified** from outside. Redis is not used (D-03) |
| Controlled migrations | separate `migrate` service / `deploy.sh … migrate`, backup first | `migrate` service **verified**; the pipeline deploy procedure was not run |
| Backups + restore validation | `deploy/azure/backup-and-verify.sh`, `scripts/backup-restore-validate.ps1` | **Verified** on the live database and locally. Backups stay on the VM disk |
| CI/CD | `.github/workflows/ci.yml`, `release.yml` | **Ran once, failed** at the dependency audit ([run](https://github.com/vibhashverma/EnterpriseX/actions/runs/46237008211)); other jobs passed; no automated deploy |
| Monitoring | `/health`, `/ready`, `/metrics`, JSON logs, `deploy/azure/health-check.sh` (cron) | Health log **verified**; no alerting or external monitoring |
| Live URL / HTTPS evidence / DNS | https://enterprisex-od1ha.centralindia.cloudapp.azure.com (Azure DNS name) | **Verified** 2026-12-05/06: `evidence/assessment-14-deployment/` |

## Azure deployment (what is actually running)
Needs the Azure CLI, an Ubuntu 24.04 VM created with `deploy/azure/cloud-init.yaml`, a DNS name on its public IP, and ports 80/443 open (22 restricted).
```bash
bash deploy/azure/push-and-setup.sh <dns-name> <ssh-key>      # ships the committed code, builds, migrates, seeds, starts
DEMO_PASSWORD=... python deploy/azure/verify.py <dns-name>    # external checks; creates one synthetic purchase order
# on the VM, in /opt/enterprisex:
bash deploy/azure/backup-and-verify.sh                        # dump + restore proof
```
The generated demo password is in `/opt/enterprisex/.env` on the VM. To publish one account with its own password, set `PUBLIC_DEMO_PASSWORD` there and run `bash deploy/azure/set-public-account.sh` (applies to `proc@acme.test`).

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
