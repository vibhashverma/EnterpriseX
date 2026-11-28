# Assessment 03: ERP database design

**Objective:** chart of accounts, journals, POs, receipts, stock movements, sales orders, invoices, financial periods.
**Status:** completed and verified.

## Implemented (`database/migrations/001–010`)
- Double-entry ledger with **database-enforced** rules: balanced entries, closed/missing period refused, header/inactive accounts refused, posted entries and lines immutable, one journal per source document, one reversal per entry.
- Inventory: append-only stock ledger; balances maintained only by a trigger; **moving weighted-average valuation** computed under a row lock (`apply_movement`); negative stock refused; value-only revaluation.
- Procurement/sales documents: over-receipt, over-invoice, overpayment, over-ship prevented by CHECK constraints; unique vendor invoice per vendor (normalised); reservations; approvals with a DB check against self-approval.
- Outbox, job queue, workflow/saga state, idempotency keys, audit log (append-only).
- Migration runner: ordered, checksummed, advisory-locked, rejects modified applied files and numbering gaps.
- ER/ownership: `ARCHITECTURE.md`; posting rules: `docs/api/STATE_MACHINES_AND_POSTING.md`.

## Evidence
`journal-balance-constraint-tests.txt` (ledger guarantees); `../capstone/` (concurrency and invariants); `../assessment-15-incidents/` (guards verified by simulated bypass).

## Limitations
- No ER *diagram image* was generated; the schema is documented in text and tables.
- Foreign-key indexes were added where analytics queries used them (migration 008); there is no broader index review at production data volumes.
