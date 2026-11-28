-- 004 procurement: requisitions, POs, receipts, vendor invoices, matching, payments
CREATE TABLE procurement.requisitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, department_id uuid NOT NULL REFERENCES platform.departments,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected','converted')),
  total numeric(20,4) NOT NULL DEFAULT 0 CHECK (total >= 0), requested_by uuid NOT NULL REFERENCES platform.users,
  created_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1, UNIQUE (org_id, number));
CREATE TABLE procurement.requisition_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), requisition_id uuid NOT NULL REFERENCES procurement.requisitions ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES inventory.items, qty numeric(20,4) NOT NULL CHECK (qty > 0),
  est_unit_price numeric(20,6) NOT NULL CHECK (est_unit_price >= 0));

CREATE TABLE procurement.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, vendor_id uuid NOT NULL REFERENCES procurement.vendors,
  branch_id uuid NOT NULL REFERENCES platform.branches, department_id uuid NOT NULL REFERENCES platform.departments,
  warehouse_id uuid NOT NULL REFERENCES platform.warehouses, requisition_id uuid REFERENCES procurement.requisitions,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','partially_received','received','closed','cancelled')),
  subtotal numeric(20,4) NOT NULL DEFAULT 0, tax_total numeric(20,4) NOT NULL DEFAULT 0, total numeric(20,4) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1, UNIQUE (org_id, number));
CREATE TABLE procurement.po_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), po_id uuid NOT NULL REFERENCES procurement.purchase_orders ON DELETE CASCADE,
  line_no int NOT NULL, item_id uuid NOT NULL REFERENCES inventory.items,
  qty numeric(20,4) NOT NULL CHECK (qty > 0), unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0),
  tax_code_id uuid REFERENCES finance.tax_codes, tolerance_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (tolerance_pct BETWEEN 0 AND 100),
  received_qty numeric(20,4) NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
  invoiced_qty numeric(20,4) NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0),
  UNIQUE (po_id, line_no),
  CONSTRAINT no_over_receipt CHECK (received_qty <= qty * (1 + tolerance_pct / 100)),
  CONSTRAINT no_over_invoice CHECK (invoiced_qty <= received_qty * (1 + tolerance_pct / 100)));

CREATE TABLE procurement.goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, po_id uuid NOT NULL REFERENCES procurement.purchase_orders, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')), receipt_date date NOT NULL,
  idempotency_key text, created_by uuid NOT NULL REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number));
CREATE UNIQUE INDEX receipt_idem ON procurement.goods_receipts (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE procurement.receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), receipt_id uuid NOT NULL REFERENCES procurement.goods_receipts,
  po_line_id uuid NOT NULL REFERENCES procurement.po_lines, qty numeric(20,4) NOT NULL CHECK (qty > 0),
  unit_cost numeric(20,6) NOT NULL CHECK (unit_cost >= 0));

CREATE TABLE procurement.vendor_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, vendor_id uuid NOT NULL REFERENCES procurement.vendors, po_id uuid NOT NULL REFERENCES procurement.purchase_orders,
  vendor_invoice_no text NOT NULL CHECK (length(trim(vendor_invoice_no)) > 0), invoice_date date NOT NULL, due_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','match_exception','posted','partially_paid','paid','reversed')),
  subtotal numeric(20,4) NOT NULL, tax_total numeric(20,4) NOT NULL, total numeric(20,4) NOT NULL CHECK (total > 0),
  amount_paid numeric(20,4) NOT NULL DEFAULT 0, created_by uuid NOT NULL REFERENCES platform.users,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, number), UNIQUE (vendor_id, vendor_invoice_no),
  CONSTRAINT no_overpayment CHECK (amount_paid >= 0 AND amount_paid <= total));
CREATE TABLE procurement.vendor_invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid NOT NULL REFERENCES procurement.vendor_invoices ON DELETE CASCADE,
  po_line_id uuid NOT NULL REFERENCES procurement.po_lines, qty numeric(20,4) NOT NULL CHECK (qty > 0),
  unit_price numeric(20,6) NOT NULL CHECK (unit_price >= 0));
CREATE TABLE procurement.invoice_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id uuid NOT NULL REFERENCES procurement.vendor_invoices,
  result text NOT NULL CHECK (result IN ('matched','exception')), detail jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE procurement.vendor_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text NOT NULL, vendor_id uuid NOT NULL REFERENCES procurement.vendors,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
  amount numeric(20,4) NOT NULL CHECK (amount > 0), payment_date date NOT NULL, idempotency_key text,
  created_by uuid NOT NULL REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (org_id, number));
CREATE UNIQUE INDEX vpay_idem ON procurement.vendor_payments (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE procurement.vendor_payment_allocations (
  payment_id uuid NOT NULL REFERENCES procurement.vendor_payments, invoice_id uuid NOT NULL REFERENCES procurement.vendor_invoices,
  amount numeric(20,4) NOT NULL CHECK (amount > 0), PRIMARY KEY (payment_id, invoice_id));

-- Posted documents: only status transitions and (for invoices) amount_paid may change.
CREATE FUNCTION procurement.posted_doc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '% % cannot be deleted; reverse it', TG_TABLE_NAME, OLD.number USING ERRCODE='P0001'; END IF;
  IF OLD.status = 'reversed' THEN RAISE EXCEPTION '% % is reversed and final', TG_TABLE_NAME, OLD.number USING ERRCODE='P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipt_guard BEFORE UPDATE OR DELETE ON procurement.goods_receipts FOR EACH ROW EXECUTE FUNCTION procurement.posted_doc_guard();
CREATE TRIGGER vpay_guard BEFORE UPDATE OR DELETE ON procurement.vendor_payments FOR EACH ROW EXECUTE FUNCTION procurement.posted_doc_guard();
CREATE TRIGGER vinv_guard BEFORE UPDATE OR DELETE ON procurement.vendor_invoices FOR EACH ROW EXECUTE FUNCTION procurement.posted_doc_guard();
CREATE FUNCTION procurement.posted_amount_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND OLD.status <> 'match_exception' AND (NEW.total, NEW.subtotal, NEW.tax_total, NEW.vendor_id, NEW.po_id, NEW.vendor_invoice_no)
     IS DISTINCT FROM (OLD.total, OLD.subtotal, OLD.tax_total, OLD.vendor_id, OLD.po_id, OLD.vendor_invoice_no)
  THEN RAISE EXCEPTION 'posted vendor invoice amounts are immutable' USING ERRCODE='P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vinv_amounts BEFORE UPDATE ON procurement.vendor_invoices FOR EACH ROW EXECUTE FUNCTION procurement.posted_amount_guard();
CREATE FUNCTION procurement.lines_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'receipt/payment lines are immutable' USING ERRCODE='P0001'; END $$;
CREATE TRIGGER rl_imm BEFORE UPDATE OR DELETE ON procurement.receipt_lines FOR EACH ROW EXECUTE FUNCTION procurement.lines_immutable();
CREATE TRIGGER vpa_imm BEFORE UPDATE OR DELETE ON procurement.vendor_payment_allocations FOR EACH ROW EXECUTE FUNCTION procurement.lines_immutable();
