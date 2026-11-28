## What and why
<!-- One paragraph. Link the assessment/requirement. -->

## Type
- [ ] Feature  - [ ] Fix  - [ ] Refactor  - [ ] Docs/CI  - [ ] **Schema change**  - [ ] **Posting-rule change**

## Schema change (delete if not applicable)
- [ ] New migration file only (no edits to merged migrations) — `bash scripts/check-migrations.sh` passes
- [ ] Backward compatible with the currently deployed app version (expand → migrate → contract)
- [ ] Constraints/indexes justified; locking impact considered for large tables
- [ ] Reviewed by a `database/migrations/` code owner

## Posting-rule change (delete if not applicable)
- [ ] Debit/credit table in `docs/api/STATE_MACHINES_AND_POSTING.md` updated (`npm run docs:api`)
- [ ] Ledger invariants still hold (trial balance, stock vs GL, AP/AR vs subledgers) — tests cover it
- [ ] Reversal/compensation path updated and tested
- [ ] Reviewed by a `finance` code owner

## Verification
- [ ] Unit/API/integration tests added or updated (success, invalid input, authorization, failure path)
- [ ] Authorization enforced server-side; no scope leak through list/search/export/report
- [ ] No money or quantity handled as floating point
- [ ] `npm -w apps/api test` and `python -m pytest` pass locally (paste summary)
- [ ] No secrets, real data or credentials committed

## Evidence
<!-- test output, screenshots, API calls -->
