# Assessment 02: ERP backend architecture

**Objective:** domain-separated APIs and services for procurement, inventory, sales, invoicing, finance, approvals, reporting.
**Status:** completed and verified.

## Implemented (`apps/api`)
- Express modular monolith: `modules/{auth,procurement,inventory,sales,finance,approvals,admin,integrations}`, `workflows/`, `outbox/`, `middleware/`, `ops/`.
- Consistent responses and one error envelope with request ids; zod validation of every input; pagination caps; versioned `/api/v1`; idempotency keys on posting and payment; no stack traces or SQL in responses.
- Cross-module consistency by **one database transaction per business step** (document + stock + journal).
- Health, readiness, `/metrics`, structured JSON logs, graceful shutdown handlers.
- Module ownership and entity boundaries: `ARCHITECTURE.md`.

## Evidence
`full-test-run.txt`: the full API suite (111 tests) (unit, API, integration, authorization, concurrency, failure injection, docs drift, incidents). `../assessment-04-authorization/`, `../capstone/`.

## Limitations
- Modular monolith by decision (DECISIONS.md D-01); modules are separated by convention and tests, not by process or database role.
- Graceful SIGTERM shutdown is implemented but was not exercised (Windows).
