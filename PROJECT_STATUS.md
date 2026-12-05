# PROJECT_STATUS: EnterpriseX
Final state. See `reports/final-assessment/FINAL_PROJECT_REPORT.md` for the full, honest status.

## Phase
All build phases complete. Final verification done on the final build: API 111, finance-service 53, web unit 30, Playwright E2E 10 (204 tests). Demo video and explanation PDF generated.

## Environment (verified)
| Component | State |
|---|---|
| Node 22 / npm 10, Python 3.13, Git | OK |
| PostgreSQL 18 | system instance on :5432 needs an unknown password (not touched); **private instance on 127.0.0.1:5442** in `.pgdata/` |
| Redis | **missing**; Postgres queue used instead (DECISIONS D-03). Redis/BullMQ: **Not executed** |
| Docker | not installed on the PC; images built and Compose run on the Azure VM |
| GitHub | https://github.com/vibhashverma/EnterpriseX; CI ran once and failed at the dependency audit; no branch protection or tags |
| Playwright Chromium, ffmpeg (via `imageio-ffmpeg`) | OK; used for E2E, screenshots and the demo video |
| Ports used by OTHER projects (never touch) | 3000, 3100, 4000, 4100, 5432, 6379, 8000, 8100, 8310 (verified by owning process) |
| Ports used by EnterpriseX (verified free) | web 3310, api 4310, finance-service 8311, postgres 5442 |

## Completed (verified)
Schema 001–010; ledger/stock/procurement/sales services; auth + RBAC + scopes + approvals (limits, SoD); saga/outbox/queue; FastAPI engine + analytics; integrations (mock/sandbox); stock adjustments + revaluation; requisitions; Next.js UI (8 modules); OpenAPI + Swagger UI + Postman + state/posting docs (drift-tested); integrity checker (12 invariants); 5 simulated incidents with RCA; backup/restore validation; migration governance check; E2E with 26 screenshots; demo video; PDF.

## Deployed (verified 2026-12-05/06)
https://enterprisex-od1ha.centralindia.cloudapp.azure.com: Azure resource group `enterprisex-rg`. HTTPS, external checks, backup/restore, reboot recovery: `evidence/assessment-14-deployment/`.

## Prepared but NOT executed
`release.yml`, `deploy-staging` job, `scripts/deploy.sh`, CODEOWNERS enforcement/branch protection, release tags.

## Known issues
- `npm audit --omit=dev`: 3 advisories (2 high, 1 moderate): `postcss` via `next`, `zod` < 4.6.6; fixes are breaking-major upgrades, not applied. The CI security job would fail until they are.
- `scripts/dev-start.ps1` not run as one script. No alerting or off-site backups on the deployment.
- Analytics evidence is demo-scale. Demo periods are fixed (2026-10..12).
- Port incident 2026-11-28: ports 4100/8100/3100 belong to other projects; my API briefly bound 127.0.0.1:4100; stopped, moved to 4310/8311/3310.

## Next (if resumed)
Upgrade `next`/`zod`, get CI green (add Playwright and automated deploy), add alerting and off-site backups, add accounting periods after December 2026, run the app as a non-owner database role.
