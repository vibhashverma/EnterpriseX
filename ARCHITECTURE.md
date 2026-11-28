# ARCHITECTURE
```
Browser -> Next.js (3310) -> Express API (4310, domain modules) -> PostgreSQL (5442)
                                   |  \-> Worker (jobs / outbox / saga resume, PG queue)
                                   \---> FastAPI finance-service (8311): journal validation, tax, reconciliation, exports, reports, analytics
```
## Module ownership (schema per module; no cross-module writes, only service calls)
| Schema | Owns |
|---|---|
| platform | orgs, branches, departments, warehouses, users, roles, scopes, refresh tokens, audit_logs, sequences, idempotency_keys, outbox, jobs, workflows, approvals, documents, integration logs |
| finance | accounts, periods, journal_entries/lines, tax_codes, posting_rules, bank statements, reconciliation |
| procurement | vendors, requisitions, purchase orders, goods receipts, vendor invoices, matches, vendor payments |
| inventory | items, uom, stock_movements, stock_balances, reservations |
| sales | customers, sales orders, shipments, customer invoices, customer payments |

FastAPI owns no data; it receives data via API or reads through a read-only role.

## Posting rules (Dr / Cr)
| Event | Debit | Credit |
|---|---|---|
| Goods receipt | Inventory | GRNI |
| Vendor invoice (matched) | GRNI, Input tax | Accounts payable (price variance → PPV) |
| Vendor payment | Accounts payable | Bank |
| Shipment | COGS | Inventory |
| Customer invoice | Accounts receivable | Sales revenue, Output tax |
| Customer receipt | Bank | Accounts receivable |
| Stock adjustment | Inventory / Adjustment | Adjustment / Inventory |
| Reversal | mirror of original | mirror of original |

## State machines
- Requisition: draft → submitted → approved | rejected → converted
- PO: draft → pending_approval → approved → partially_received → received → closed; cancel from draft/approved (no receipts)
- Receipt: draft → posted → reversed
- Vendor invoice: draft → matched | match_exception → posted → partially_paid → paid; posted → reversed
- Payment: draft → posted → reversed
- Sales order: draft → confirmed → reserved → partially_shipped → shipped → invoiced → closed

## AuthZ flow
JWT → user → role permissions (module:action) → scope rows (org/branch/dept/warehouse) applied as SQL predicates on every read and write → approval-limit check → segregation-of-duties check → audit.
