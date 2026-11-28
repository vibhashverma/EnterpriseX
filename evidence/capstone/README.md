# Capstone: purchase-to-pay with consistent commit or safe compensation

**Status:** completed and verified.

Stages: purchase requisition and approval (within limits) → purchase order and approval → goods receipt (Dr Inventory / Cr GRNI) → vendor invoice with three-way match (Dr GRNI + tax / Cr AP) → vendor payment (Dr AP / Cr Bank) → payment export (**mock**) and reconciliation.

Failure injection (all assert the ledger/stock/subledger/GRNI/workflow invariants afterwards):
journal posting fails during receipt (closed period) · invoice fails the three-way match or tolerance · duplicate invoice, sequential and parallel · vendor API timeout / duplicate webhook · worker crash between stages and in the middle of compensation · payment fails after AP is posted (segregation of duties) · cancellation/return after receipt · posting into a closed period · direct API/DB manipulation of documents and amounts (immutability triggers).

## Evidence
`saga-failure-injection-results.txt` (10 tests), `p2p-failure-injection-results.txt` (13 tests), `../assessment-15-incidents/`, and the whole-suite run in `../assessment-02-backend/full-test-run.txt`.

## Limitation
The payment export and the vendor API are mocks; the bank reconciliation uses synthetic statements.
