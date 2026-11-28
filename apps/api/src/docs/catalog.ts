export interface Doc {
  tag: string; summary: string;
  perm?: string;                       // permission required (module:action); scope rules in description
  auth?: 'jwt' | 'hmac' | 'service-token' | 'none';
  request?: unknown;                   // example JSON body
  response?: unknown;                  // example success body
  status?: number;                     // success status (default 200)
  errors?: number[];                   // extra error statuses beyond 401/403/422/500
  transition?: string;                 // document state transition
  posting?: string;                    // journal / stock effect
  idempotent?: boolean;                // honours Idempotency-Key
  list?: boolean;                      // paginated list (limit, page)
  query?: Record<string, string>;      // documented query parameters
  notes?: string;
}

const PO = '11111111-1111-4111-8111-111111111111';
const DATE = '2026-11-10';
export const CATALOG: Record<string, Doc> = {
  // ---- platform ----
  'GET /health': { tag: 'Platform', summary: 'Liveness probe', auth: 'none', response: { status: 'ok' } },
  'GET /api/docs': { tag: 'Platform', summary: 'Interactive API documentation (Swagger UI)', auth: 'none' },
  'GET /api/docs/openapi.json': { tag: 'Platform', summary: 'OpenAPI 3 document generated from the mounted routes', auth: 'none' },
  'GET /api/docs/assets/docs-init.js': { tag: 'Platform', summary: 'Swagger UI bootstrap script', auth: 'none' },
  'GET /ready': { tag: 'Platform', summary: 'Readiness probe (checks the database)', auth: 'none', response: { status: 'ready', db: 'up' }, errors: [503] },
  'GET /metrics': { tag: 'Platform', summary: 'Prometheus gauges: stuck workflows, dead jobs, outbox lag', auth: 'service-token', errors: [] },

  // ---- auth ----
  'POST /api/v1/auth/login': { tag: 'Auth', summary: 'Log in; returns a 15-minute access token and sets a rotating httpOnly refresh cookie', auth: 'none', request: { email: 'proc@acme.test', password: 'Demo#Pass123' }, response: { accessToken: '<jwt>', expiresIn: 900 }, errors: [429], notes: 'Same 401 for unknown user and wrong password. Account locks for 15 minutes after 5 failures.' },
  'POST /api/v1/auth/refresh': { tag: 'Auth', summary: 'Rotate the refresh token (cookie) and issue a new access token', auth: 'none', response: { accessToken: '<jwt>', expiresIn: 900 }, notes: 'Reusing an already-rotated refresh token revokes the whole token family.' },
  'POST /api/v1/auth/logout': { tag: 'Auth', summary: 'Revoke the refresh-token family and clear the cookie', auth: 'none', status: 204 },
  'GET /api/v1/auth/me': { tag: 'Auth', summary: 'Current user, permissions and scopes (drives permission-aware UI)', response: { id: '…', email: 'proc@acme.test', permissions: ['procurement:read'], scopes: [{ role: 'procurement_officer', branchId: '…', approvalLimit: null }] } },

  'GET /api/v1/lookups': { tag: 'Platform', summary: 'Reference data for forms: branches, departments, warehouses, items, tax codes (any authenticated user)', response: { branches: [], departments: [], warehouses: [], items: [], taxCodes: [] } },

  // ---- procurement ----
  'GET /api/v1/procurement/vendors': { tag: 'Procurement', summary: 'List vendors (bank details are never returned)', perm: 'procurement:read', list: true, query: { q: 'name/code search' } },
  'POST /api/v1/procurement/vendors': { tag: 'Procurement', summary: 'Create a vendor', perm: 'procurement:write', status: 201, request: { code: 'V200', name: 'Acme Parts (Synthetic)', email: 'ap@acme-parts.test', paymentTermsDays: 30 }, errors: [409], notes: 'The creator can never pay this vendor (segregation of duties).' },
  'POST /api/v1/procurement/requisitions': { tag: 'Procurement', summary: 'Create a draft purchase requisition for a department', perm: 'procurement:write', status: 201, request: { departmentId: '…', lines: [{ itemId: '…', qty: '100', estUnitPrice: '10.00' }] }, transition: '∅ → draft', notes: 'Scope: the department (and its branch) must be within the caller scope.' },
  'GET /api/v1/procurement/requisitions': { tag: 'Procurement', summary: 'List requisitions visible in the caller scope', perm: 'procurement:read', list: true },
  'GET /api/v1/procurement/requisitions/:id': { tag: 'Procurement', summary: 'Requisition with lines (out-of-scope looks like not found)', perm: 'procurement:read', errors: [404] },
  'POST /api/v1/procurement/requisitions/:id/submit': { tag: 'Procurement', summary: 'Submit for approval (creates an approval request for the estimated total)', perm: 'procurement:write', transition: 'draft → submitted', response: { approvalId: '…', total: '1000.0000' }, errors: [404, 409] },
  'POST /api/v1/procurement/requisitions/:id/convert': { tag: 'Procurement', summary: 'Convert an approved requisition into a DRAFT purchase order', perm: 'procurement:write', status: 201, request: { vendorId: '…', branchId: '…', warehouseId: '…' }, transition: 'requisition approved → converted; creates a draft PO', response: { purchaseOrderId: '…', number: 'PO-000010', status: 'draft' }, errors: [404, 409], notes: 'The PO then follows its own submit/approve path with its own approval limits.' },
  'POST /api/v1/procurement/purchase-orders': { tag: 'Procurement', summary: 'Create a draft purchase order', perm: 'procurement:write', status: 201, request: { vendorId: '…', branchId: '…', departmentId: '…', warehouseId: '…', lines: [{ itemId: '…', qty: '100', unitPrice: '10.00', taxCodeId: '…', tolerancePct: '0' }] }, response: { id: PO, number: 'PO-000001', status: 'draft' }, transition: '∅ → draft', notes: 'Scope: branch+department of the PO must be within the caller’s scope. Amounts are decimal strings; JSON numbers are rejected.' },
  'GET /api/v1/procurement/purchase-orders': { tag: 'Procurement', summary: 'List purchase orders visible in the caller’s scope', perm: 'procurement:read', list: true, query: { status: 'filter by status' } },
  'GET /api/v1/procurement/purchase-orders/:id': { tag: 'Procurement', summary: 'Purchase order with lines (out-of-scope looks like not found)', perm: 'procurement:read', errors: [404] },
  'POST /api/v1/procurement/purchase-orders/:id/submit': { tag: 'Procurement', summary: 'Submit for approval; totals are computed server-side', perm: 'procurement:write', transition: 'draft → pending_approval', response: { approvalId: '…', total: '1100.0000' }, errors: [404, 409] },
  'GET /api/v1/procurement/approvals': { tag: 'Approvals', summary: 'Approval inbox: pending requests inside the approver’s scope', perm: 'approvals:decide' },
  'POST /api/v1/procurement/approvals/:id/decide': { tag: 'Approvals', summary: 'Approve or reject a purchase order or requisition. Enforces scope, approval limit, no self-approval, creator ≠ approver', perm: 'approvals:decide', request: { decision: 'approved', comment: 'ok' }, transition: 'PO: pending_approval → approved (or → draft on reject). Requisition: submitted → approved | rejected', errors: [404, 409], notes: 'Above the approver’s limit: 403 APPROVAL_LIMIT_EXCEEDED, escalate to a higher approver. A second concurrent decision gets 409 ALREADY_DECIDED.' },
  'POST /api/v1/procurement/purchase-orders/:id/receipts': { tag: 'Procurement', summary: 'Post a goods receipt', perm: 'inventory:write', status: 201, idempotent: true, request: { date: DATE, lines: [{ poLineId: '…', qty: '60' }] }, response: { receiptId: '…', number: 'GR-000001', journalId: '…', total: '600.0000' }, transition: 'PO approved|partially_received → partially_received|received', posting: 'Stock movement +qty at PO price (weighted average updated). Journal: Dr Inventory / Cr GRNI.', errors: [404, 409], notes: 'Over-receipt beyond tolerance → 422 CONSTRAINT_VIOLATION. Same Idempotency-Key replays the original (200).' },
  'POST /api/v1/procurement/receipts/:id/reverse': { tag: 'Procurement', summary: 'Reverse a receipt (compensation; nothing is deleted)', perm: 'inventory:write', request: { date: DATE, reason: 'wrong goods delivered' }, posting: 'Reversing stock movement at original cost; reversing journal (Dr GRNI / Cr Inventory).', transition: 'receipt posted → reversed', errors: [404, 409], notes: 'Blocked (422) once the goods have been invoiced.' },
  'GET /api/v1/procurement/vendor-invoices': { tag: 'Procurement', summary: 'List vendor invoices in scope', perm: 'procurement:read', list: true },
  'POST /api/v1/procurement/vendor-invoices': { tag: 'Procurement', summary: 'Record a vendor invoice with three-way match (PO ↔ receipt ↔ invoice)', perm: 'procurement:write', status: 201, request: { poId: PO, vendorInvoiceNo: 'GLX-1001', invoiceDate: DATE, lines: [{ poLineId: '…', qty: '60', unitPrice: '10.00' }] }, response: { invoiceId: '…', number: 'VI-000001', status: 'posted', total: '660.0000' }, transition: '∅ → posted | match_exception (202)', posting: 'Matched: Dr GRNI (at PO price) + Dr Input tax + Dr/Cr Purchase price variance / Cr Accounts payable. Exception: stored, no journal, quantities not consumed.', errors: [404, 409], notes: 'Duplicate (vendor, invoice number) → 409 DUPLICATE_INVOICE, also under parallel submission.' },
  'GET /api/v1/procurement/vendor-payments': { tag: 'Procurement', summary: 'Vendor payments in scope', perm: 'procurement:read', list: true },
  'POST /api/v1/procurement/vendor-payments': { tag: 'Procurement', summary: 'Pay vendor invoices', perm: 'procurement:pay', status: 201, idempotent: true, request: { vendorId: '…', date: '2026-11-20', allocations: [{ invoiceId: '…', amount: '660' }] }, transition: 'invoice posted → partially_paid → paid', posting: 'Journal: Dr Accounts payable / Cr Bank.', errors: [404, 409], notes: 'Segregation of duties: creator of the vendor, PO or invoice cannot pay (403). Amount above balance → 422.' },

  // ---- sales ----
  'GET /api/v1/sales/customers': { tag: 'Sales', summary: 'List customers', perm: 'sales:read', list: true },
  'POST /api/v1/sales/customers': { tag: 'Sales', summary: 'Create a customer', perm: 'sales:write', status: 201, request: { code: 'C200', name: 'Initech (Synthetic)', creditLimit: '50000' }, errors: [409] },
  'POST /api/v1/sales/orders': { tag: 'Sales', summary: 'Create a draft sales order', perm: 'sales:write', status: 201, request: { customerId: '…', branchId: '…', departmentId: '…', warehouseId: '…', lines: [{ itemId: '…', qty: '10', unitPrice: '20', taxCodeId: '…' }] }, transition: '∅ → draft' },
  'GET /api/v1/sales/invoices': { tag: 'Sales', summary: 'Customer invoices in scope', perm: 'sales:read', list: true },
  'GET /api/v1/sales/customer-receipts': { tag: 'Sales', summary: 'Customer receipts in scope', perm: 'sales:read', list: true },
  'GET /api/v1/sales/orders': { tag: 'Sales', summary: 'List sales orders in scope', perm: 'sales:read', list: true },
  'GET /api/v1/sales/orders/:id': { tag: 'Sales', summary: 'Sales order with lines', perm: 'sales:read', errors: [404] },
  'POST /api/v1/sales/orders/:id/confirm': { tag: 'Sales', summary: 'Confirm and reserve stock (all-or-nothing)', perm: 'sales:write', transition: 'draft → confirmed', posting: 'Stock reservation per line (no ledger entry). Insufficient availability → 409 INSUFFICIENT_STOCK.', errors: [404, 409] },
  'POST /api/v1/sales/orders/:id/cancel': { tag: 'Sales', summary: 'Cancel (releases reservations); not allowed after shipment', perm: 'sales:write', transition: 'draft|confirmed → cancelled', errors: [404, 409] },
  'POST /api/v1/sales/orders/:id/shipments': { tag: 'Sales', summary: 'Ship (partial shipments allowed)', perm: 'inventory:write', status: 201, idempotent: true, request: { date: DATE, lines: [{ soLineId: '…', qty: '10' }] }, transition: 'confirmed → partially_shipped → shipped', posting: 'Stock issue at weighted-average cost. Journal: Dr COGS / Cr Inventory.', errors: [404, 409] },
  'POST /api/v1/sales/orders/:id/invoices': { tag: 'Sales', summary: 'Invoice shipped quantities; enforces customer credit limit', perm: 'finance:post', status: 201, request: { date: DATE, lines: [{ soLineId: '…', qty: '10' }] }, transition: 'shipped → invoiced', posting: 'Journal: Dr Accounts receivable / Cr Sales revenue + Output tax.', errors: [404, 409] },
  'POST /api/v1/sales/customer-receipts': { tag: 'Sales', summary: 'Receive customer payment', perm: 'finance:post', status: 201, idempotent: true, request: { customerId: '…', date: '2026-11-24', allocations: [{ invoiceId: '…', amount: '220' }] }, transition: 'invoice posted → partially_paid → paid', posting: 'Journal: Dr Bank / Cr Accounts receivable.', errors: [404, 409] },

  // ---- inventory ----
  'GET /api/v1/inventory/stock-levels': { tag: 'Inventory', summary: 'On hand, value and available (on hand − reservations) per item/warehouse in scope', perm: 'inventory:read' },
  'GET /api/v1/inventory/stock-ledger': { tag: 'Inventory', summary: 'Append-only stock movements with valuation', perm: 'inventory:read', list: true },
  'POST /api/v1/inventory/revaluations': { tag: 'Inventory', summary: 'Value-only stock revaluation (corrects a wrong cost without moving quantity)', perm: 'finance:post', status: 201, request: { itemId: '…', warehouseId: '…', value: '-30.0000', counter: 'cogs', reason: 'Issue was costed at last receipt price, not weighted average', date: DATE }, posting: 'Revaluation stock movement. Negative: Dr counter account (COGS or Inventory adjustments) / Cr Inventory. Positive: Dr Inventory / Cr counter account.', errors: [409], notes: 'Refused when there is no stock on hand or the stock value would become negative.' },
  'GET /api/v1/inventory/adjustments': { tag: 'Inventory', summary: 'List stock adjustments', perm: 'inventory:read', list: true },
  'POST /api/v1/inventory/adjustments': { tag: 'Inventory', summary: 'Request a stock adjustment (moves nothing until approved)', perm: 'inventory:write', status: 201, request: { itemId: '…', warehouseId: '…', qty: '-3', unitCost: '0', reason: 'cycle count difference' }, transition: '∅ → pending' },
  'POST /api/v1/inventory/adjustments/:id/approve': { tag: 'Inventory', summary: 'Approve and post (different person from the requester)', perm: 'finance:post', request: { date: DATE }, transition: 'pending → posted', posting: 'Stock movement (adjustment). Loss: Dr Inventory adjustments / Cr Inventory. Gain: Dr Inventory / Cr Inventory adjustments.', errors: [404, 409], notes: 'Self-approval → 403. Insufficient stock → 409 and the adjustment stays pending.' },
  'POST /api/v1/inventory/adjustments/:id/reject': { tag: 'Inventory', summary: 'Reject a pending adjustment', perm: 'finance:post', transition: 'pending → rejected', errors: [404, 409] },

  // ---- finance ----
  'GET /api/v1/finance/accounts': { tag: 'Finance', summary: 'Chart of accounts', perm: 'finance:read' },
  'POST /api/v1/finance/accounts': { tag: 'Finance', summary: 'Create an account', perm: 'finance:post', status: 201, request: { code: '6100', name: 'Bank charges', type: 'expense', isPostable: true }, errors: [409] },
  'GET /api/v1/finance/tax-codes': { tag: 'Finance', summary: 'Tax codes (synthetic, educational rates)', perm: 'finance:read' },
  'GET /api/v1/finance/periods': { tag: 'Finance', summary: 'Financial periods', perm: 'finance:read' },
  'POST /api/v1/finance/periods/:id/close': { tag: 'Finance', summary: 'Close a period (no further postings)', perm: 'finance:post', transition: 'open → closed', errors: [404, 409], notes: '409 OPEN_DRAFTS if draft journal entries exist in the period.' },
  'POST /api/v1/finance/periods/:id/reopen': { tag: 'Finance', summary: 'Re-open a closed period (reason required, audited)', perm: 'finance:post', request: { reason: 'late supplier credit note' }, transition: 'closed → open', errors: [404, 409] },
  'GET /api/v1/finance/journal-entries': { tag: 'Finance', summary: 'Posted journal entries', perm: 'finance:read', list: true },
  'GET /api/v1/finance/journal-entries/:id': { tag: 'Finance', summary: 'Journal entry with lines and source document link (drill-down)', perm: 'finance:read', errors: [404] },
  'POST /api/v1/finance/journal-entries': { tag: 'Finance', summary: 'Post a manual journal (validated by the finance-service; control accounts refused)', perm: 'finance:post', status: 201, request: { date: '2026-11-20', description: 'Bank fee', lines: [{ account: '5200', debit: '25' }, { account: '1000', credit: '25' }] }, posting: 'Posts exactly the lines supplied; PostgreSQL enforces balance, open period and immutability.', errors: [409], notes: '422 JOURNAL_INVALID returns itemised issues (UNBALANCED, PERIOD_CLOSED, …).' },
  'POST /api/v1/finance/journal-entries/:id/reverse': { tag: 'Finance', summary: 'Reverse a manual journal (system entries are reversed via their source document)', perm: 'finance:post', status: 201, request: { date: DATE, reason: 'posted in error' }, posting: 'Mirrored entry linked to the original.', errors: [404, 409] },
  'GET /api/v1/finance/general-ledger': { tag: 'Finance', summary: 'General ledger for an account with running balance', perm: 'finance:read', list: true, query: { account: 'account code (required)', from: 'yyyy-mm-dd', to: 'yyyy-mm-dd' }, errors: [404] },
  'GET /api/v1/finance/trial-balance': { tag: 'Finance', summary: 'Trial balance straight from the database view', perm: 'finance:read', response: { data: [], totals: { debit: '0.0000', credit: '0.0000', balanced: true } } },
  'GET /api/v1/finance/reports/:name': { tag: 'Reporting', summary: 'Deterministic report from the finance-service: trial-balance | profit-loss | balance-sheet', perm: 'reporting:read', query: { asOf: 'yyyy-mm-dd', from: 'yyyy-mm-dd', to: 'yyyy-mm-dd' }, errors: [413, 502, 503], notes: 'Only branch-wide scopes see ledger data. Response carries a SHA-256 checksum.' },
  'GET /api/v1/finance/analytics/:domain': { tag: 'Reporting', summary: 'Consolidated KPIs: finance | inventory | procurement | sales', perm: 'reporting:read', query: { from: 'yyyy-mm-dd (required)', to: 'yyyy-mm-dd (required)' }, errors: [502, 503], notes: 'Branch scope is derived from the token on the server; client-supplied branch ids are ignored. Metric definitions: finance-service GET /v1/analytics/definitions.' },

  // ---- integrations (sandbox/mock) ----
  'POST /api/v1/integrations/documents': { tag: 'Integrations', summary: 'Attach a document (pdf/png/jpeg/csv/txt, ≤ 2 MB) to a PO, receipt or invoice', perm: 'procurement:write', status: 201, request: { entity: 'purchase_order', entityId: PO, filename: 'quote.pdf', contentType: 'application/pdf', contentBase64: '<base64>' }, errors: [413, 415], notes: 'Stored under a server-generated name; identical content is de-duplicated (200). Access follows the parent document scope.' },
  'GET /api/v1/integrations/documents': { tag: 'Integrations', summary: 'List attachments of a document', perm: 'procurement:read', query: { entity: 'purchase_order|vendor_invoice|goods_receipt', entityId: 'uuid' }, errors: [404] },
  'GET /api/v1/integrations/documents/:id/download': { tag: 'Integrations', summary: 'Download an attachment (Content-Disposition: attachment, nosniff)', perm: 'procurement:read', errors: [404] },
  'GET /api/v1/integrations/vendor-catalog/:vendorId': { tag: 'Integrations', summary: 'Vendor catalog (MOCK adapter — response has mock:true)', perm: 'procurement:read', errors: [404] },
  'POST /api/v1/integrations/purchase-orders/:id/send': { tag: 'Integrations', summary: 'Queue sending a PO to the vendor (MOCK). Deduplicated per PO version; retried with backoff', perm: 'procurement:write', status: 202, errors: [404, 409] },
  'GET /api/v1/integrations/purchase-orders/:id/acknowledgement': { tag: 'Integrations', summary: 'Vendor acknowledgement status received by webhook', perm: 'procurement:read', errors: [404] },
  'POST /api/v1/integrations/vendor-webhook': { tag: 'Integrations', summary: 'Inbound vendor status webhook (MOCK vendor). HMAC-SHA256 over "<timestamp>.<raw body>", 5-minute window, idempotent per eventId', auth: 'hmac', request: { eventId: 'evt-0000001', type: 'po.acknowledged', poNumber: 'PO-000001', vendorRef: 'V-REF-1' }, response: { duplicate: false, status: 'acknowledged' }, errors: [404], notes: 'Headers: x-timestamp (unix seconds), x-signature (sha256=<hex>). A replayed event returns {duplicate:true} with no effect.' },
  'GET /api/v1/integrations/export/journal': { tag: 'Integrations', summary: 'Export posted journals as deterministic CSV or JSON', perm: 'finance:read', query: { from: 'yyyy-mm-dd', to: 'yyyy-mm-dd', format: 'csv|json' }, errors: [502, 503] },
  'POST /api/v1/integrations/import/bank-statement': { tag: 'Integrations', summary: 'Import a bank statement CSV (date,amount,reference) with row-level error report', perm: 'finance:post', status: 201, request: { csv: 'date,amount,reference\n2026-11-21,-110.0000,VP-000001' }, errors: [502, 503], notes: '422 when nothing could be imported. Re-importing the same line is reported, not duplicated.' },
  'POST /api/v1/integrations/reconcile/bank': { tag: 'Integrations', summary: 'Match unmatched statement lines to posted payments/receipts (reference+amount, then amount+date). Ambiguity is reported, never guessed', perm: 'finance:post', errors: [502, 503] },
  'GET /api/v1/integrations/reconcile/subledgers': { tag: 'Integrations', summary: 'AP, AR and inventory subledgers vs their GL control accounts', perm: 'finance:read', errors: [502, 503] },
  'GET /api/v1/integrations/bank-statement-lines': { tag: 'Integrations', summary: 'Imported statement lines and their match state', perm: 'finance:read', list: true },
  'POST /api/v1/integrations/import/vendors': { tag: 'Integrations', summary: 'Import vendors from CSV (code,name,email,payment_terms_days) with row-level errors', perm: 'procurement:write', status: 201, request: { csv: 'code,name,email\nV300,New Vendor,ap@new.test' }, errors: [413] },
  'POST /api/v1/integrations/import/items': { tag: 'Integrations', summary: 'Import items from CSV (sku,name,uom,standard_price) with row-level errors', perm: 'inventory:write', status: 201, request: { csv: 'sku,name,uom,standard_price\nNEW-1,New Item,EA,5.25' }, errors: [413] },
  'GET /api/v1/integrations/logs': { tag: 'Integrations', summary: 'Integration log (email sandbox, vendor mock, bank export mock, webhooks)', perm: 'admin:manage', list: true },

  // ---- admin ----
  'GET /api/v1/admin/overview': { tag: 'Admin', summary: 'Counts: stuck workflows, dead jobs, outbox backlog, match exceptions', perm: 'admin:manage' },
  'GET /api/v1/admin/integrity': { tag: 'Admin', summary: 'Cross-module integrity checks: ledger balance, stock vs GL, AP/AR subledgers, GRNI, duplicate invoices, document quantities, journals per document, stuck workflows', perm: 'admin:manage', response: { healthy: true, failing: 0, checks: [{ id: 'I1', name: 'Every posted journal entry balances', ok: true, count: 0, sample: [] }] }, notes: 'Read-only. Any failing check is critical.' },
  'GET /api/v1/admin/users': { tag: 'Admin', summary: 'Users with role scopes and approval limits (no password data)', perm: 'admin:manage' },
  'POST /api/v1/admin/users/:id/active': { tag: 'Admin', summary: 'Activate/deactivate a user (revokes refresh tokens; cannot target yourself)', perm: 'admin:manage', request: { active: false }, errors: [404, 409] },
  'GET /api/v1/admin/workflows': { tag: 'Admin', summary: 'Workflow monitor (saga state)', perm: 'admin:manage', list: true, query: { state: 'running|completed|compensating|compensated|stuck' } },
  'GET /api/v1/admin/workflows/:id': { tag: 'Admin', summary: 'Workflow with step history', perm: 'admin:manage', errors: [404] },
  'POST /api/v1/admin/workflows/:id/resume': { tag: 'Admin', summary: 'Controlled recovery: retry a stuck step or finish compensation (idempotent)', perm: 'admin:manage', transition: 'stuck → running|compensating → completed|compensated', errors: [404, 409] },
  'GET /api/v1/admin/jobs': { tag: 'Admin', summary: 'Background jobs', perm: 'admin:manage', list: true, query: { status: 'queued|running|done|dead' } },
  'POST /api/v1/admin/jobs/:id/retry': { tag: 'Admin', summary: 'Re-queue a dead job', perm: 'admin:manage', transition: 'dead → queued', errors: [409] },
  'GET /api/v1/admin/audit-logs': { tag: 'Admin', summary: 'Audit trail (append-only)', perm: 'admin:manage', list: true, query: { entity: 'entity type', entityId: 'id', action: 'action', actor: 'user uuid' } },
};

export const STATE_MACHINES: Record<string, { states: string[]; transitions: [string, string, string][] }> = {
  'Requisition': { states: ['draft', 'submitted', 'approved', 'rejected', 'converted'], transitions: [['draft', 'submitted', 'submit (creates approval request)'], ['submitted', 'approved', 'approve (limit, scope, SoD)'], ['submitted', 'rejected', 'reject (final)'], ['approved', 'converted', 'convert to draft PO']] },
  'Purchase order': { states: ['draft', 'pending_approval', 'approved', 'partially_received', 'received', 'closed', 'cancelled'], transitions: [['draft', 'pending_approval', 'submit'], ['pending_approval', 'approved', 'approve (within limit)'], ['pending_approval', 'draft', 'reject'], ['approved', 'partially_received', 'receipt (partial)'], ['approved', 'received', 'receipt (full)'], ['partially_received', 'received', 'receipt (remaining)'], ['partially_received', 'approved', 'receipt reversal'], ['received', 'approved', 'receipt reversal']] },
  'Goods receipt': { states: ['posted', 'reversed'], transitions: [['posted', 'reversed', 'reverse (only if not invoiced)']] },
  'Vendor invoice': { states: ['match_exception', 'posted', 'partially_paid', 'paid', 'reversed'], transitions: [['∅', 'posted', 'three-way match passes'], ['∅', 'match_exception', 'match fails'], ['posted', 'partially_paid', 'payment < balance'], ['posted', 'paid', 'payment = balance'], ['partially_paid', 'paid', 'final payment'], ['posted', 'reversed', 'reverse (unpaid only)'], ['paid', 'posted', 'payment reversal (compensation)']] },
  'Vendor payment': { states: ['posted', 'reversed'], transitions: [['posted', 'reversed', 'reverse (compensation)']] },
  'Sales order': { states: ['draft', 'confirmed', 'partially_shipped', 'shipped', 'invoiced', 'cancelled'], transitions: [['draft', 'confirmed', 'confirm + reserve'], ['draft', 'cancelled', 'cancel'], ['confirmed', 'cancelled', 'cancel (releases reservations)'], ['confirmed', 'partially_shipped', 'ship (partial)'], ['confirmed', 'shipped', 'ship (full)'], ['partially_shipped', 'shipped', 'ship (remaining)'], ['shipped', 'invoiced', 'invoice (all shipped quantity)']] },
  'Customer invoice': { states: ['posted', 'partially_paid', 'paid'], transitions: [['posted', 'partially_paid', 'receipt < balance'], ['posted', 'paid', 'receipt = balance'], ['partially_paid', 'paid', 'final receipt']] },
  'Stock adjustment': { states: ['pending', 'posted', 'rejected'], transitions: [['pending', 'posted', 'approve (different person, needs stock)'], ['pending', 'rejected', 'reject']] },
  'Financial period': { states: ['open', 'closed'], transitions: [['open', 'closed', 'close (no draft entries)'], ['closed', 'open', 'reopen (reason, audited)']] },
  'Approval request': { states: ['pending', 'approved', 'rejected'], transitions: [['pending', 'approved', 'approve (limit, scope, SoD)'], ['pending', 'rejected', 'reject']] },
  'Purchase-to-pay workflow': { states: ['running', 'completed', 'compensating', 'compensated', 'stuck'], transitions: [['running', 'completed', 'all steps done'], ['running', 'compensating', 'business failure'], ['compensating', 'compensated', 'all done steps reversed'], ['running', 'stuck', 'retries exhausted / post-payment failure'], ['compensating', 'stuck', 'compensation failed'], ['stuck', 'running', 'admin resume'], ['stuck', 'compensating', 'admin resume']] },
};

export const POSTING_RULES: [string, string, string][] = [
  ['Goods receipt', 'Inventory (1200)', 'GRNI (2100)'],
  ['Vendor invoice (matched)', 'GRNI (2100) at PO price; Input tax (1300); Purchase price variance (5100) if invoice price is higher', 'Accounts payable (2000); PPV credit if invoice price is lower'],
  ['Vendor payment', 'Accounts payable (2000)', 'Bank (1000)'],
  ['Shipment', 'Cost of goods sold (5000) at weighted-average cost', 'Inventory (1200)'],
  ['Customer invoice', 'Accounts receivable (1100)', 'Sales revenue (4000); Output tax (2200)'],
  ['Customer receipt', 'Bank (1000)', 'Accounts receivable (1100)'],
  ['Stock adjustment — loss', 'Inventory adjustments (5200)', 'Inventory (1200)'],
  ['Stock adjustment — gain', 'Inventory (1200)', 'Inventory adjustments (5200)'],
  ['Any reversal', 'Credit side of the original', 'Debit side of the original'],
];
