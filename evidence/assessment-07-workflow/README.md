# Assessment 07: cross-module workflow engine

**Objective:** purchase approval, goods receipt, invoice matching, stock and journal posting, safe rollback/compensation.
**Status:** completed and verified.

## Implemented (`apps/api/src/workflows`, `outbox`)
- Each business step (document + stock movement + journal) commits in **one** transaction.
- Saga engine with persisted state, per-step idempotency (unique `workflow_steps`, idempotency keys), crash resume (`resumeStale` watchdog), transient-vs-business failure classification, bounded retries.
- Compensation by **reversing documents** (receipt reversal, invoice reversal, payment reversal, reversing journals), never deleting; post-payment failures park as `stuck` instead of unwinding money blindly; controlled operator recovery.
- Transactional outbox + relay with consumer de-duplication; Postgres-backed job queue (retry/backoff/dead-letter/stale reaping).

## Evidence
`../capstone/saga-failure-injection-results.txt` and `../capstone/p2p-failure-injection-results.txt`: success, journal failure on first stage, three-way mismatch, payment segregation failure, crash between stages, crash mid-compensation, concurrent workers, export outage, un-compensatable step. Every scenario ends with the ledger/stock/AP-AR/GRNI invariants.
`../assessment-15-incidents/INC-004-partial-workflow.json`.

## Limitations
- Redis/BullMQ are **not used** (not installed); a Postgres queue is used (DECISIONS D-03).
- Order-to-cash is implemented as services/endpoints, not as a persisted saga.
- The workflow has no end-user "start" endpoint: runs are started programmatically with explicit per-step actors (re-authorized at execution).
