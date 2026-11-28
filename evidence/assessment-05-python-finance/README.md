# Assessment 05: Python finance processing

**Objective:** journal validation, configurable tax, reconciliation, financial exports, deterministic reports.
**Status:** completed and verified.

## Implemented (`apps/finance-service/engine`, FastAPI in `app/main.py`)
- `Decimal` everywhere; floats and bools rejected at every boundary (also in the published OpenAPI schema). Rounding rule: half-up at 4 dp, documented.
- Journal validation (balance, accounts, periods, control accounts); tax (inclusive/exclusive, line vs document rounding, per-rate breakdown; net + tax = gross exactly); bank/subledger reconciliation (deterministic, ambiguity reported); trial balance / P&L / balance sheet with SHA-256 checksum; deterministic CSV/JSON exports; bank-statement CSV import with row-level errors.
- Service-token authentication, request ids, safe error envelope.

## Evidence
`pytest-and-benchmark.txt`: pytest result and benchmark (trial balance of 400,000 lines in ≈2 s, identical checksum for shuffled input).
Sample input/output are in the tests (`tests/test_engine.py`, `tests/test_api.py`).

## Limitations
- Tax rules are synthetic and educational, not tax advice. Exports are not a statutory format.
- Express falls back to database rules if this service is down for journal validation; reports and analytics return 503 then.
