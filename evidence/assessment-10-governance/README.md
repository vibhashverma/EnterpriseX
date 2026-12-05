# Assessment 10: Git and domain governance

**Status: partially completed.** The repository is on GitHub, but branch protection is not enabled (public API: `protected: false`, see `../assessment-11-ci-cd/github-actions-run.txt`) and no release tag exists.

| Control | State |
|---|---|
| Meaningful commit history | **done** (imperative, scoped messages) |
| CODEOWNERS per domain module | written (`.github/CODEOWNERS`), team handles are placeholders |
| PR template with schema-change and posting-rule sections; review checklist | written (`.github/pull_request_template.md`, `docs/governance.md`) |
| Migration sequencing | **verified**: `migration-governance-check.txt` shows a clean tree passes, an **edited** migration fails, a **numbering gap** fails, an appended migration passes; the runtime runner also rejects checksum changes |
| Protected branches | recommended settings documented; **not applied** |
| Release tags | release workflow written; **no tag created or pushed** |

## Evidence
`migration-governance-check.txt` (real run of `scripts/check-migrations.sh`).
