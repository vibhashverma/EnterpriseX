# Assessment 14: ERP deployment

**Status: partially completed. NOTHING WAS DEPLOYED.** No cloud VM, domain, DNS or credentials were available; there is **no live URL, no HTTPS evidence and no hosted monitoring**.

| Requirement | State |
|---|---|
| Backups with **restore validation** | **VERIFIED**: `backup-restore-validation.txt`: restored copy equals the source (row counts of every table, trial balance, stock value, order-independent journal checksum) and a truncated dump is rejected |
| Controlled migrations (backup first, separate step, backward-compatible) | procedure and scripts written; runner verified locally; pipeline not run |
| Reverse proxy + HTTPS (Caddy), private networking, secrets per environment | **prepared only** (`deploy/`, `docker-compose.yml`) |
| Monitoring | `/health`, `/ready`, `/metrics` (stuck workflows, dead jobs, outbox lag, match exceptions), `/api/v1/admin/integrity`, structured JSON logs: **endpoints verified**; no monitoring stack deployed |
| Post-deploy verification | `scripts/smoke.sh` written, never run against a real URL |

See `docs/deployment.md` for the status table and procedure.
