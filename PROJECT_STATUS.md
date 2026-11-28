# PROJECT_STATUS — EnterpriseX
Updated: 2026-11-28

## Current phase
Phase 2 in progress: migrations 001–002 (platform, finance ledger) done and tested. Next: 003–007.

## Environment (verified 2026-11-28)
| Component | State |
|---|---|
| Node 22.23.3 / npm 10.9.3 | OK |
| Python 3.13.5 (anaconda); fastapi, pydantic, pytest, httpx importable | OK |
| Git 2.51 | OK, local repo only. **No GitHub remote; `gh` missing** |
| PostgreSQL 18.4 | System service on :5432 needs a password not available to me (belongs to other work). **Private instance started at 127.0.0.1:5442**, data in `.pgdata/` (gitignored), db `enterprisex`, trust auth, local only |
| Redis | **Missing** (something else listens on :6379; not touched). Fallback: Postgres-backed job queue (DECISIONS D-03). Redis/BullMQ = **Not executed** |
| Docker | **Missing**. Dockerfiles/Compose will be written but **cannot be run or verified here** → "Not executed" |
| ffmpeg / screen recorder | Missing; Playwright not installed. Video: try Playwright video capture, else script + storyboard |
| Ports in use (untouched) | 3000, 4000, 5432, 6379, 8000 |
| Ports chosen | web 3100, api 4100, finance-service 8100, postgres 5442 |

## Completed
- Phase 0 planning docs (ARCHITECTURE, DECISIONS, TODO)
- Migration runner (ordered, checksummed, gap-checked) + 001 platform + 002 finance; 12 DB invariant tests pass (evidence/assessment-03-database)

## Known issues / blockers
- No Docker, Redis, gh, cloud credentials → assessments 09, 11 (run), 14 only partially verifiable.

## Next
Migrations 001–007, migration runner, DB invariant tests.
