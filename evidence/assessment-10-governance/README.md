# Assessment 10: Git and domain governance

**Status: partially completed.** The repository is local only (no GitHub remote, no `gh`), so ownership rules and protections that need a host could not be applied or demonstrated.

| Control | State |
|---|---|
| Meaningful commit history | **done** (local history; imperative, scoped messages) |
| CODEOWNERS per domain module | written (`.github/CODEOWNERS`), team handles are placeholders |
| PR template with schema-change and posting-rule sections; review checklist | written (`.github/pull_request_template.md`, `docs/governance.md`) |
| Migration sequencing | **verified**: `migration-governance-check.txt` shows a clean tree passes, an **edited** migration fails, a **numbering gap** fails, an appended migration passes; the runtime runner also rejects checksum changes |
| Protected branches | recommended settings documented; **not applied** |
| Release tags | release workflow written; **no tag created or pushed** |

## Evidence
`migration-governance-check.txt` (real run of `scripts/check-migrations.sh`).
