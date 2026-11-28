-- 005 sales: orders, shipments, customer invoices and receipts
CREATE TABLE sales.sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, customer_id uuid NOT NULL REFERENCES sales.customers,
  branch_id uuid NOT NULL REFERENCES platform.branches, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','partially_shipped','shipped','invoiced','closed','cancelled')),
  total numeric(20,4) NOT NULL DEFAULT 0, created_by uuid NOT NULL REFERENCES platform.users,
  created_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1, UNIQUE (org_id, number));
CREATE TABLE sales.so_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), so_id uuid NOT NULL REFERENCES sales.sales_orders ON DELETE CASCADE,
  line_no int NOT NULL, item_id uuid NOT NULL REFERENCES inventory.items,
  qty numeric(20,4) NOT NULL CHECK (qty > 0), unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0),
  tax_code_id uuid REFERENCES finance.tax_codes,
  shipped_qty numeric(20,4) NOT NULL DEFAULT 0 CHECK (shipped_qty >= 0),
  invoiced_qty numeric(20,4) NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0),
  UNIQUE (so_id, line_no),
  CONSTRAINT no_over_ship CHECK (shipped_qty <= qty), CONSTRAINT no_over_invoice CHECK (invoiced_qty <= shipped_qty));
ALTER TABLE inventory.reservations ADD FOREIGN KEY (sales_order_line_id) REFERENCES sales.so_lines;

CREATE TABLE sales.shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, so_id uuid NOT NULL REFERENCES sales.sales_orders, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')), ship_date date NOT NULL,
  idempotency_key text, created_by uuid NOT NULL REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number));
CREATE UNIQUE INDEX shipment_idem ON sales.shipments (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE sales.shipment_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shipment_id uuid NOT NULL REFERENCES sales.shipments,
  so_line_id uuid NOT NULL REFERENCES sales.so_lines, qty numeric(20,4) NOT NULL CHECK (qty > 0));

CREATE TABLE sales.customer_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, customer_id uuid NOT NULL REFERENCES sales.customers, so_id uuid NOT NULL REFERENCES sales.sales_orders,
  invoice_date date NOT NULL, due_date date NOT NULL,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','partially_paid','paid','reversed')),
  subtotal numeric(20,4) NOT NULL, tax_total numeric(20,4) NOT NULL, total numeric(20,4) NOT NULL CHECK (total > 0),
  amount_paid numeric(20,4) NOT NULL DEFAULT 0, created_by uuid NOT NULL REFERENCES platform.users,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (org_id, number),
  CONSTRAINT no_overpayment CHECK (amount_paid >= 0 AND amount_paid <= total));
CREATE TABLE sales.customer_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, customer_id uuid NOT NULL REFERENCES sales.customers,
  amount numeric(20,4) NOT NULL CHECK (amount > 0), receipt_date date NOT NULL,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')), idempotency_key text,
  created_by uuid NOT NULL REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (org_id, number));
CREATE UNIQUE INDEX creceipt_idem ON sales.customer_receipts (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE sales.customer_receipt_allocations (
  receipt_id uuid NOT NULL REFERENCES sales.customer_receipts, invoice_id uuid NOT NULL REFERENCES sales.customer_invoices,
  amount numeric(20,4) NOT NULL CHECK (amount > 0), PRIMARY KEY (receipt_id, invoice_id));

CREATE FUNCTION sales.posted_doc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '% % cannot be deleted; reverse it', TG_TABLE_NAME, OLD.number USING ERRCODE='P0001'; END IF;
  IF OLD.status = 'reversed' THEN RAISE EXCEPTION '% % is reversed and final', TG_TABLE_NAME, OLD.number USING ERRCODE='P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ship_guard BEFORE UPDATE OR DELETE ON sales.shipments FOR EACH ROW EXECUTE FUNCTION sales.posted_doc_guard();
CREATE TRIGGER cinv_guard BEFORE UPDATE OR DELETE ON sales.customer_invoices FOR EACH ROW EXECUTE FUNCTION sales.posted_doc_guard();
CREATE TRIGGER crec_guard BEFORE UPDATE OR DELETE ON sales.customer_receipts FOR EACH ROW EXECUTE FUNCTION sales.posted_doc_guard();
