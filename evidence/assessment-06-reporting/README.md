# Assessment 06: FastAPI business reporting

**Objective:** consolidated finance, inventory, procurement and sales analytics with defined metrics and query efficiency.
**Status:** completed and verified at **demo-scale data**.

## Implemented (`apps/finance-service/app/analytics.py`)
- Four analytic domains; every metric has a written definition (`GET /v1/analytics/definitions`, shown in the UI as hints).
- One aggregated query per metric group (no N+1); read-only database session; statement timeout; the service connects as `erp_readonly` in deployment (migration 009).
- Scope: branch ids come from the verified token via Express; `[]` returns nothing, `null` means organization-wide; cash only for organization-wide scope.
- Each KPI is cross-checked in tests against an independent source (GL, subledger, documents).

## Evidence
- `pytest-results.txt`: analytics integration tests (metrics vs source documents, scope partition, injection attempts, outage → safe 503, read-only session).
- `explain-analyze.txt`: `EXPLAIN (ANALYZE, BUFFERS)` of every analytics query (sub-millisecond, index scans on the unique/FK indexes).

## Limitations
- Evidence is at demo scale (≈40 journal lines); the planner's choices at production volume are **not** measured. Performance claims are limited to that.
- Metrics are as of "now" for balances (current `amount_paid`), not historical snapshots; documented in the definitions.
- No AI/ML is implemented or claimed.
