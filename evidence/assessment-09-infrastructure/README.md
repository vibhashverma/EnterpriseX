# Assessment 09: Docker ERP infrastructure

**Status: partially completed.** Docker is **not installed** on the authoring machine, so no container was ever built or started.

| Requirement | State |
|---|---|
| Dockerfiles (api/worker, finance-service, web) | written (non-root, healthchecks); **never built** |
| Docker Compose (health-gated startup, private `internal` network, persistent volumes, only the proxy publishes ports, separate migration step) | written; **YAML-validated only, never run** |
| Local run without Docker (PowerShell) | **verified by hand**: see `live-local-smoke-test.txt` (API → FastAPI → PostgreSQL over HTTP) and `docs/development.md`. The `scripts/dev-start.ps1` wrapper itself was not run as one script |
| Reproducible config per environment, no committed secrets | `.env.example`, `deploy/env/*.env.example` (placeholders), git-ignored `.env` |
| Graceful shutdown | implemented (`server.ts`, `worker.ts`); **not exercised** on Windows |

## Evidence
`live-local-smoke-test.txt` includes a disclosed incident: the first attempt used ports owned by other projects (4100/8100); EnterpriseX was moved to 4310/8311/3310 and the start script refuses to start on port conflicts.

## Known risk
Because Compose was never run, defects in the container files (wrong paths, missing build args, tsx runtime in production) are likely to exist until it is.
