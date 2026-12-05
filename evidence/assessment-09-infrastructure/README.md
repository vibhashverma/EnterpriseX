# Assessment 09: Docker ERP infrastructure

**Status: completed and verified on one Azure VM** (Docker is not installed on the authoring PC; containers were built and run on the VM, and the API and finance-service images also in GitHub Actions). Redis is not part of the stack (DECISIONS D-03).

| Requirement | State |
|---|---|
| Dockerfiles (api/worker, finance-service, web) | **built and running**; api, worker, web and finance-service checked to run as non-root users |
| Docker Compose: health-gated startup, separate migration step, persistent volumes | **verified**: `../assessment-14-deployment/azure-operations.txt`, `azure-reboot-recovery.txt` (stack and data back after a VM reboot) |
| Private network; only the proxy publishes ports | **verified from outside**: 5432, 4100, 8100, 3310 unreachable (`../assessment-14-deployment/azure-live-verification.txt`) |
| Graceful shutdown | **verified** for api and worker: SIGTERM logged by the API, both exit code 0 |
| Local run without Docker (PowerShell) | verified by hand: `live-local-smoke-test.txt`. The `scripts/dev-start.ps1` wrapper was not run as one script |
| Reproducible config per environment, no committed secrets | `.env.example`, `deploy/env/*.env.example`; the VM generates its own secrets (`deploy/azure/setup-on-vm.sh`) |

## Defects found by actually running containers
- The API listened on 127.0.0.1 only, so no other container could reach it (found on review before the first run; fixed with `API_HOST`).
- Three services building the same image in parallel failed the first VM setup (`image already exists`); now only `migrate` builds it.

`live-local-smoke-test.txt` also includes a disclosed incident: the first local attempt used ports owned by other projects.
