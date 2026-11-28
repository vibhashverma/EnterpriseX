# Assessment 13: ERP API documentation

**Status:** completed and verified.

## Deliverables
| Item | Location |
|---|---|
| OpenAPI 3 (Express API, all routes) | `docs/api/openapi.json` |
| Swagger UI | served by the API at `/api/docs` (vendored, works offline) |
| Postman collection | `docs/api/EnterpriseX.postman_collection.json` (login stores the token; idempotency headers pre-filled) |
| State machines + posting rules (Mermaid + tables) | `docs/api/STATE_MACHINES_AND_POSTING.md` |
| FastAPI OpenAPI | `docs/api/finance-service.openapi.json` |

Each operation documents method, path, authentication, **permission and scope rule**, request example, success response, error statuses, pagination, **state transition** and **posting effects**.

## Kept in sync by tests (`docs-sync-tests.txt`)
Every mounted route must have a catalog entry (an undocumented route fails the test); no stale entries; committed docs must equal a fresh generation; spec structure (path params, 401/403 codes, unique operation ids); Postman has one request per route; Swagger UI and the served spec; Express ↔ FastAPI contract tests (`apps/finance-service/tests/test_openapi_contract.py`).

## Limitations
Request/response bodies are documented by example, not full JSON Schema. Postman tests/assertions are not included.
