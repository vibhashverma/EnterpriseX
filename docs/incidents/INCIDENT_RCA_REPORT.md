# Incident simulation and Root Cause Analysis report (Assessment 15)

**Status: simulated incidents, real tooling.** No production system existed, so each incident was *injected* into a throw-away database by
disabling a protection (an earlier build, a buggy code path or a manual database fix could have produced the same state). Detection,
diagnosis, repair and the regression tests are real and run in CI: `apps/api/tests/incidents.test.ts` (5 tests, passing).
Captured evidence from those runs is in `evidence/assessment-15-incidents/INC-00*.json`.

Three of the five incidents also uncovered **genuine weaknesses in this project** while being analysed, and the fixes shipped in
migration `010_incident_hardening.sql`: duplicate invoices differing only by case/punctuation were not detected, wrong stock cost could
not be corrected without inventing quantity, and PO-line quantities could drift from their source documents without any database check.

## The tool every incident used: `GET /api/v1/admin/integrity`
Read-only, safe in production. Twelve invariants; any failure is **critical**.

| # | Invariant |
|---|---|
| I1 | every posted journal entry balances |
| I2 | trial balance balances |
| I3 | stock balances = stock-movement ledger (qty and value) |
| I4 | stock value = Inventory GL account |
| I5 | AP subledger = AP control account |
| I6 | AR subledger = AR control account |
| I7 | GRNI account = goods received not yet invoiced |
| I8 | no duplicate vendor invoice (normalised number) |
| I9 | PO-line received/invoiced quantities = their documents |
| I10 | every posted document has exactly one journal entry |
| I11 | no workflow stuck, or running > 5 min |
| I12 | every stock issue valued at the weighted-average cost in force |

A key lesson from the set: **different incidents are visible only to different checks** (INC-002 and INC-003 leave the trial balance and all
subledgers green; INC-004 leaves every ledger consistent). A trial-balance check alone would have missed three of five.

---

## INC-001 Ledger imbalance
| | |
|---|---|
| **Symptom** | Trial balance debits 2,117.50 vs credits 2,080.00 (out by 37.50) |
| **Detected by** | I1 (entry `JE-000001`: debit 1,037.50 vs credit 1,000.00) and I2; `/admin/integrity` → `healthy:false` |
| **Reproduction** | A stray debit line inserted into an already-posted goods-receipt journal (the line guard disabled, emulating an earlier build where a draft-edit request raced with posting) |
| **Diagnosis** | Entry had three lines where its pattern is two; the third had the highest line id and **no audited service action** explains it (no `journal.*` audit record) → an out-of-band write |
| **Root cause** | Posted-entry immutability was not enforced for line inserts in that build; nothing continuously verified entry balance |
| **Repair** | Finance-approved, audited removal of the stray line inside one transaction (`audit_logs: incident.repair`); history otherwise untouched. All 12 checks pass afterwards |
| **Regression test** | `INC-001` test; also `ledger.db.test.ts` (12 tests) |
| **Prevention** | `journal_line_guard` rejects any insert/update/delete on a posted entry; the posting gate refuses unbalanced entries; I1/I2 run on demand and from the admin UI |
| **Residual risk** | Anyone with table-owner rights can disable triggers. Production must run the app as a non-owner role and alert on `ALTER TABLE … DISABLE TRIGGER` (not implemented here) |

## INC-002 Duplicate invoice posting
| | |
|---|---|
| **Symptom** | Accounts payable overstated by 100.00; the same vendor invoice posted twice on two POs |
| **Detected by** | I8 **only**. I5 (AP subledger vs GL) passed, because both copies were posted consistently |
| **Reproduction** | Two clients submit `VINV-9001` and `vinv 9001` on two different POs at the same moment on the pre-fix schema (exact-match uniqueness only). Neither transaction can see the other's uncommitted row, so both commit |
| **Diagnosis** | `VI-000002` / `VI-000003`: same vendor, same normalised key `VINV9001`, different POs, created milliseconds apart, same total |
| **Root cause** | (1) uniqueness compared byte-identical strings, so case/spacing/punctuation variants were distinct; (2) the application pre-check cannot see concurrent uncommitted rows, and the PO row lock only serialises submissions *for the same PO* |
| **Repair** | `reverseVendorInvoice` on the later copy: compensating journal, nothing deleted; AP reduced by exactly 100.00; goods remain received-not-invoiced; all checks pass |
| **Fix** | Migration 010: generated `vendor_invoice_key` (upper-case letters and digits) with a unique partial index (`status <> 'reversed'`); the app pre-check also compares the normalised key |
| **Regression test** | `INC-002` test re-runs the same concurrent race after the fix: the second copy fails with `23505 unique_violation`; a sequential variant gets `DUPLICATE_INVOICE`. Also `p2p.db.test.ts` duplicate tests |
| **Prevention** | The constraint is in the database, so it holds for any client and under any concurrency |

## INC-003 Incorrect stock valuation
| | |
|---|---|
| **Symptom** | A 5-unit issue cost 100.00 although the weighted average was 15.00 (should be 75.00): COGS overstated by 25, stock understated by 25 |
| **Detected by** | I12 only (`recorded -100.0000`, `expected -75.0000`). Stock = ledger = GL, so I3/I4 stayed green: a *silent* error |
| **Reproduction** | An earlier costing bug valued issues at the last receipt price (20) instead of the average (15): valuation trigger disabled, movement and balance written by hand, journal posted consistently |
| **Diagnosis** | Replaying the ledger to the moment before the issue gives value 300.00 / qty 20 = **15.00** per unit |
| **Root cause** | Valuation depended on the caller supplying a cost; no independent check recomputed the average |
| **Repair** | New value-only **revaluation** movement (+25.00, `Dr Inventory / Cr COGS`) linked to the faulty movement via `corrects_id`. Result: 15 units, value 225.00 = 15 × 15; COGS 75.00; the immutable ledger keeps the error and its correction visible |
| **Fix** | Migration 010: `revaluation` movement type, `corrects_id`, strictly ordered ledger timestamps (`clock_timestamp()`), and I12 |
| **Regression test** | `INC-003` test; a probe movement supplied with value −999 is stored as −75.00 (the trigger ignores caller values); revaluation with no stock or negative resulting value is refused |
| **Prevention** | Valuation is computed by the database trigger under the balance row lock; I12 independently verifies it |

## INC-004 Partial workflow completion
| | |
|---|---|
| **Symptom** | A purchase-to-pay run stopped after the goods receipt: receipt committed, no invoice, workflow `running` and not advancing |
| **Detected by** | I11 / workflow monitor / `/admin/integrity`. Every ledger invariant was consistent (the partial state is valid accounting) — only the workflow check sees it |
| **Reproduction** | Process killed (`CrashSignal`) between the `receive` step (committed) and the `invoice` step (rolled back) |
| **Diagnosis** | Admin workflow detail: `steps: [receive:done]`, state `running`; documents `receipts 1 / invoices 0 / payments 0`; outbox shows only `purchase_to_pay.step_completed` for the correlation id |
| **Root cause** | A non-atomic multi-step business process; the worker holding it died |
| **Repair** | Automatic: the worker watchdog (`resumeStale`) re-drove the workflow; steps are idempotent (idempotency keys + unique `workflow_steps`), producing exactly one receipt, one invoice, one payment |
| **Regression test** | `INC-004` test; `workflow.capstone.test.ts` (10 tests incl. crash mid-compensation and concurrent workers) |
| **Prevention** | Saga state persisted per step; watchdog on every worker tick; `/metrics` exposes stuck workflows; non-idempotent actions are never retried blindly (post-payment failures park as `stuck` for a human) |

## INC-005 Inconsistent module data
| | |
|---|---|
| **Symptom** | Procurement says 65 received, receipts total 60; Finance's GRNI is 1,600.00 while procurement implies 1,650.00 |
| **Detected by** | I9 (`received_qty 65 vs receipts 60`) and I7 (GRNI vs received-not-invoiced differ by 50.00 = 5 × 10) |
| **Reproduction** | An operator "fixes" a PO line directly (`received_qty + 5`) with no receipt, on the pre-fix schema (consistency trigger disabled) |
| **Diagnosis** | Derived column compared with `SUM(receipt_lines)` of posted receipts |
| **Root cause** | `received_qty`/`invoiced_qty` are *derived* data stored redundantly with nothing enforcing agreement with their source documents |
| **Repair** | Recompute from documents inside a transaction (the database verifies the result at commit), plus an `incident.repair` audit record |
| **Fix** | Migration 010: deferred constraint trigger `po_line_consistency` |
| **Regression test** | `INC-005` test: the same manual change now fails at `COMMIT` with "disagree with their documents" |
| **Prevention** | Module boundaries: only services write these columns; the database refuses any disagreement; I7/I9 monitor drift |

---

## Defects found *during development* (real, not simulated)
| Found by | Defect | Fix |
|---|---|---|
| API test | Module-level permission checks failed for any scoped user (a department manager could not open reports; a branch-scoped officer could not list vendors) | `needModule` vs resource-scoped `require` |
| E2E test | A warehouse-scoped operator could list a PO but got 404 on its detail (list and detail used different scope rules) | warehouse included in every PO scope check; regression test |
| E2E test | The warehouse role had no `sales:read`, so shipments (required by the brief) were impossible in the UI | permission added |
| Contract test | The FastAPI schema advertised `number` for money fields although floats are rejected | published as decimal string |
| Web test | Token-refresh promise was cached beyond completion | single-flight only while in flight |
| Port check | EnterpriseX briefly bound 127.0.0.1:4100, a port owned by another project | stopped; moved to 4310/8311/3310; start script refuses on conflicts |

## What was *not* verified
- No real production traffic or real operators were involved; times are those of the test run, not of a live incident.
- Detecting someone disabling database triggers is a recommended alert, not an implemented one.
- I11 thresholds (5 minutes) and watchdog interval are configuration, tuned for tests rather than measured load.
