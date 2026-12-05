# Git and domain governance (Assessment 10)

| Control | Where | Status |
|---|---|---|
| Domain ownership (CODEOWNERS) | `.github/CODEOWNERS` | Present. Team handles are placeholders until the repo is hosted. |
| Reviewed schema changes | PR template "Schema change" section; `database/migrations/` owned by platform + finance | Present |
| Reviewed posting-rule changes | PR template "Posting-rule change" section; `docs/api/STATE_MACHINES_AND_POSTING.md` regenerated and drift-tested | Present |
| Migration sequencing | `scripts/check-migrations.sh` (append-only, contiguous) + runner checks checksums and gaps | **Verified locally**: clean tree passes; edited, renumbered and gap cases fail (see evidence/assessment-10-governance) |
| Release tags | `.github/workflows/release.yml` requires `vX.Y.Z` on a commit already on `main` | Prepared, **not executed** (no tag pushed) |
| Protected branches | Recommended settings below | **Not applied** on the GitHub repository |

## Recommended branch protection for `main` (apply in GitHub → Settings → Branches)
- Require a pull request with **1+ approving review**, and **code-owner review** (CODEOWNERS)
- Dismiss stale approvals on new commits; require conversation resolution
- Require status checks: `migrations`, `api`, `finance-service`, `security`, `docker`
- Require branches up to date before merge; require linear history; restrict force-push and deletion
- Require signed commits (optional); no direct pushes by admins ("include administrators")
- Environments: `staging` (auto), `production` (required reviewers)

## Migration rules
1. One migration per change, numbered consecutively (`NNN_description.sql`); never edit, rename or delete a merged file.
2. Backward compatible with the running app: expand (add nullable column/new table) → deploy → migrate data → contract in a later release.
3. Two branches adding the same number collide in `check-migrations.sh`; the later branch renumbers before merge.
4. Backup before migrating in staging/production (`scripts/deploy.sh … backup`), migration is a **separate step** from rollout.

## Review checklist (reviewers)
- Does the change keep the ledger balanced and every subledger tied to its control account? Are reversals used instead of edits?
- Is authorization enforced on the server for detail, list, search, export and report paths?
- Any float for money/quantity? Any raw client-supplied branch/warehouse/approver/amount trusted?
- Duplicate/concurrent/retry behaviour: idempotency key, unique constraint or row lock present?
- Error messages safe (no SQL, stack traces, secrets)? Logs free of bank details?
- Tests cover success, invalid input, authorization, failure path; docs regenerated.

## Commit style
Imperative subject, scope first (`finance: …`, `procurement: …`), body explains *why*. One logical change per commit.
