# Assessment 08: ERP integrations

**Objective:** email, document storage, vendor API mock, accounting export/import with validation and retry handling.
**Status:** implemented and verified against **mock / sandbox adapters only**. No real third-party service is contacted.

| Integration | Real or mock | Notes |
|---|---|---|
| Email | **Sandbox**: messages are recorded in `integration_logs`, never sent | job queue with retry and dedupe |
| Document storage | **Real local filesystem** store | type allow-list, 2 MB cap, server-generated names, SHA-256 de-dup, parent-document scope, `attachment` + `nosniff` downloads |
| Vendor API | **MOCK adapter** (labelled `mock:true`) | catalog, PO send queued once per PO version with idempotency key and timeout; retry after mock timeout creates exactly one vendor order |
| Vendor webhook | Real implementation, mock sender | HMAC-SHA256 over `timestamp.rawBody`, 5-minute window, constant-time compare, idempotent per event id |
| Bank payment export | **MOCK** | idempotent key; outage after payment parks the workflow as `stuck` |
| Accounting export / import | **Real** deterministic CSV/JSON export (FastAPI); bank statement CSV import with row-level errors; vendor and item CSV import with row errors | |

## Evidence
`integration-tests.txt` (signature tamper/replay/duplicate, retry, dedupe, import errors, reconciliation, file-type/size/path tests, scope).

## Limitations
No credentials for any real provider existed. Retry policies, timeouts and webhook verification are tested against the mocks only; they are **not** evidence of a working production integration.
