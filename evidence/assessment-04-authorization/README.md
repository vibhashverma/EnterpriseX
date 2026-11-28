# Assessment 04: ERP authorization

**Objective:** organization, branch, department, warehouse and module-level access with approval limits and audit history.
**Status:** completed and verified.

## Implemented
- JWT access token (15 min) + rotating, hashed refresh token (httpOnly cookie, family revocation on reuse); lockout after 5 failures; immediate effect of deactivation.
- Role permissions (`module:action`) + scope rows (branch/department/warehouse) + per-scope approval limit. Three server-side primitives: `needModule` (module gate), `require(…, resource)` (resource check), `scopePredicate` (SQL filter for every list/search/export/report).
- Approvals: limit and escalation, no self-approval, creator ≠ approver, **single winner under concurrency**, DB CHECK as a backstop.
- Segregation of duties: creator of vendor/PO/invoice cannot pay; adjustment requester cannot approve.
- Out-of-scope resources return 404 (no existence oracle). Analytics/report scope derived from the token, never from the request.

## Evidence
`authorization-and-approval-tests.txt` (28 tests, incl. requisition approvals) covers: forged branch/department/warehouse, cross-scope lists and details, token tampering/expiry, refresh reuse, approval limits, self and creator approval, concurrent approvals, module gating regressions.

## Limitations
- Scopes are branch/department/warehouse; there is no multi-organization tenancy UI. Analytics are branch-granular, so department-limited users see no consolidated analytics by design.
- Role/scope editing is not exposed in the UI (seeded and read-only in Administration).
