# Assessment 14: ERP deployment

**Status: deployed and verified, with gaps listed below.** Live (synthetic data): https://enterprisex-od1ha.centralindia.cloudapp.azure.com · one Azure VM (Central India, Standard_B2als_v2, Ubuntu 24.04), Docker Compose, Caddy with a Let's Encrypt certificate. Checked on 2026-12-05/06; the VM may since have been stopped or deleted. One account is public (`proc@acme.test` / `Visitor-Demo-2026!`, procurement officer); the password of the others is not in the repository.

| Requirement | State | Evidence |
|---|---|---|
| HTTPS, HTTP redirect, security headers | **verified from outside** | `azure-live-verification.txt` |
| Database and internal services not public | **verified**: ports closed, `/metrics` 404; SSH limited by network rule to one address | same; `deploy/azure/` |
| Post-deploy verification, real purchase-to-pay writes, integrity checks | **verified** (adds two small synthetic purchase orders to the live data) | same; repeated in `azure-reboot-recovery.txt` |
| Backups with **restore validation** | **verified** on the live database and earlier locally; a truncated dump was rejected locally | `azure-operations.txt`, `backup-restore-validation.txt` |
| Restart persistence, graceful shutdown | **verified**: VM reboot, row counts unchanged; api/worker exit 0 on SIGTERM | `azure-reboot-recovery.txt`, `azure-operations.txt` |
| Controlled migrations | separate `migrate` container ran before the app on the VM | `deploy/azure/setup-on-vm.sh` |
| Monitoring | container health checks; a 5-minute cron health log with the operational gauges (observed running); `/health`, `/ready`, `/metrics` | `deploy/azure/health-check.sh` |

## Not done
- No alerting, dashboards or external uptime monitoring: the health log has to be read.
- Backups are scheduled daily (21:30 UTC; the first automatic run was not observed) and stay **on the same VM disk**. No off-site copy.
- Deployment is a manual script from the developer PC, not the CI pipeline; no staging environment; rollback was not rehearsed.
- The database application role is the schema owner.
- The demo data has accounting periods up to December 2026; posting dated later needs new periods.
