# TODO / assessment checklist (final)

## Done and verified
- [x] A01 frontend · A02 backend · A03 database · A04 authorization · A05 Python finance · A06 reporting · A07 workflow · A12 E2E · A13 API docs · A15 incidents · capstone
- [x] A08 integrations (**mock/sandbox**) · requisitions, adjustments, revaluation, integrity checks
- [x] Evidence READMEs, RCA report, final report, README, demo video, explanation PDF

## Partially done
- [x] A09 Docker infrastructure: built and run on the Azure VM (no Redis)
- [~] A10 governance: migration check verified; no branch protection or tags
- [x] A14 deployment: Azure VM with HTTPS, backup/restore, reboot verified

## Still open
- [~] A11 CI/CD: ran once, security job failed; add Playwright and automated deploy
- [ ] Alerting / external monitoring, off-site backups, staging, rollback rehearsal
- [ ] Redis/BullMQ (Postgres queue used)

## Open work
- [ ] Upgrade `next` and `zod` (npm audit advisories; this is what fails CI)
- [ ] Accounting periods after December 2026
- [ ] Credit notes / vendor returns; multi-currency
- [ ] Editable roles/scopes/organization UI
- [ ] Order-to-cash saga; start endpoint for purchase-to-pay
- [ ] Non-owner application DB role; alert on trigger changes
- [ ] Production-volume performance evidence; axe accessibility audit
