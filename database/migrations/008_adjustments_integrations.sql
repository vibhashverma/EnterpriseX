-- 008 stock adjustments (approval-controlled), vendor PO acknowledgements, bank statement matching support
CREATE TABLE inventory.adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, item_id uuid NOT NULL REFERENCES inventory.items, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  qty numeric(20,4) NOT NULL CHECK (qty <> 0), unit_cost numeric(20,6) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  reason text NOT NULL CHECK (length(trim(reason)) >= 5),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','rejected')),
  created_by uuid NOT NULL REFERENCES platform.users, decided_by uuid REFERENCES platform.users, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (org_id, number),
  CHECK (decided_by IS NULL OR decided_by <> created_by));      -- no self-approval, enforced in the database

CREATE TABLE procurement.po_acknowledgements (
  po_id uuid PRIMARY KEY REFERENCES procurement.purchase_orders, vendor_ref text NOT NULL,
  status text NOT NULL CHECK (status IN ('acknowledged','rejected','shipped')), updated_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE finance.bank_statement_lines ADD COLUMN matched_rule text;
INSERT INTO platform.number_sequences (org_id, doc_type, prefix) SELECT id, 'SA', 'SA' FROM platform.organizations ON CONFLICT DO NOTHING;

-- measured by EXPLAIN on the analytics queries: supporting indexes for branch-scoped lookups
CREATE INDEX IF NOT EXISTS po_branch_idx ON procurement.purchase_orders (org_id, branch_id);
CREATE INDEX IF NOT EXISTS so_branch_idx ON sales.sales_orders (org_id, branch_id);
CREATE INDEX IF NOT EXISTS vinv_po_idx ON procurement.vendor_invoices (po_id);
CREATE INDEX IF NOT EXISTS cinv_so_idx ON sales.customer_invoices (so_id);
CREATE INDEX IF NOT EXISTS receipt_po_idx ON procurement.goods_receipts (po_id);
