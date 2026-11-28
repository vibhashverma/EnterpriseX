# Assessment 15: incident simulation

**Status:** completed. **The incidents are simulated** (defects injected into throw-away databases); the detection, diagnosis, repair and regression tests are real and automated.

Full RCA: `docs/incidents/INCIDENT_RCA_REPORT.md`.

| Incident | Evidence | Detected by | Repair | Prevention |
|---|---|---|---|---|
| INC-001 ledger imbalance | `INC-001-ledger-imbalance.json` | I1, I2 | audited removal of the stray line | immutability guard; balance gate |
| INC-002 duplicate invoice | `INC-002-duplicate-invoice.json` | **only** I8 (AP still ties) | reversal (compensating) | normalised unique key (migration 010), race re-run fails |
| INC-003 stock valuation | `INC-003-stock-valuation.json` | **only** I12 (silent) | value-only revaluation linked by `corrects_id` | trigger-owned valuation; replay check |
| INC-004 partial workflow | `INC-004-partial-workflow.json` | I11 / monitor | watchdog resume (idempotent) | persisted saga state; watchdog |
| INC-005 inconsistent data | `INC-005-inconsistent-module-data.json` | I7 + I9 | recompute from documents | deferred consistency trigger |

`incident-test-run.txt` is the real test output. The checks run through `GET /api/v1/admin/integrity` and the Administration → System overview screen.

The report also lists six real defects found during development (separate from the simulations).
