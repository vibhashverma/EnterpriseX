-- 003 master data + inventory ledger (weighted-average valuation maintained by trigger)
CREATE TABLE finance.tax_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  code text NOT NULL, name text NOT NULL, rate numeric(7,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  active boolean NOT NULL DEFAULT true, UNIQUE (org_id, code));

CREATE TABLE procurement.vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  code text NOT NULL, name text NOT NULL, email text, payment_terms_days int NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  bank_account_ref text,  -- synthetic, restricted: never logged
  active boolean NOT NULL DEFAULT true, created_by uuid REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code));
CREATE TABLE sales.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  code text NOT NULL, name text NOT NULL, email text, credit_limit numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (org_id, code));

CREATE TABLE inventory.uoms (code text PRIMARY KEY, name text NOT NULL);
CREATE TABLE inventory.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  sku text NOT NULL, name text NOT NULL, uom text NOT NULL REFERENCES inventory.uoms,
  standard_price numeric(20,6) NOT NULL DEFAULT 0 CHECK (standard_price >= 0),
  active boolean NOT NULL DEFAULT true, UNIQUE (org_id, sku));

CREATE TABLE inventory.stock_balances (
  item_id uuid NOT NULL REFERENCES inventory.items, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  qty numeric(20,4) NOT NULL DEFAULT 0, value numeric(20,4) NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, warehouse_id));

-- Append-only ledger. qty > 0 receipt-like, qty < 0 issue-like.
CREATE TABLE inventory.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  item_id uuid NOT NULL REFERENCES inventory.items, warehouse_id uuid NOT NULL REFERENCES platform.warehouses,
  movement_type text NOT NULL CHECK (movement_type IN ('receipt','receipt_reversal','shipment','shipment_reversal','adjustment')),
  qty numeric(20,4) NOT NULL CHECK (qty <> 0),
  unit_cost numeric(20,6) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),   -- receipts: supplied; issues: set by trigger (WAC)
  value numeric(20,4) NOT NULL DEFAULT 0,                              -- signed; set by trigger
  source_type text NOT NULL, source_id uuid NOT NULL, source_line_id uuid NOT NULL,
  reverses_id uuid REFERENCES inventory.stock_movements, created_by uuid REFERENCES platform.users,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX movement_once_per_line ON inventory.stock_movements (source_type, source_line_id, movement_type) WHERE reverses_id IS NULL;
CREATE UNIQUE INDEX movement_one_reversal ON inventory.stock_movements (reverses_id) WHERE reverses_id IS NOT NULL;
CREATE INDEX ON inventory.stock_movements (item_id, warehouse_id, created_at);

CREATE FUNCTION inventory.apply_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b inventory.stock_balances; orig inventory.stock_movements; neg boolean; avg numeric;
BEGIN
  INSERT INTO inventory.stock_balances (item_id, warehouse_id) VALUES (NEW.item_id, NEW.warehouse_id) ON CONFLICT DO NOTHING;
  SELECT * INTO b FROM inventory.stock_balances WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id FOR UPDATE;
  IF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO orig FROM inventory.stock_movements WHERE id = NEW.reverses_id;
    IF orig.id IS NULL OR orig.qty <> -NEW.qty OR orig.item_id <> NEW.item_id OR orig.warehouse_id <> NEW.warehouse_id
      THEN RAISE EXCEPTION 'reversal must exactly mirror the original movement' USING ERRCODE='P0001'; END IF;
    NEW.unit_cost := orig.unit_cost; NEW.value := -orig.value;
  ELSIF NEW.qty > 0 THEN
    NEW.value := round(NEW.qty * NEW.unit_cost, 4);
  ELSE
    IF b.qty + NEW.qty = 0 THEN NEW.value := -b.value;                       -- empties stock: no residue
    ELSIF b.qty > 0 THEN avg := b.value / b.qty; NEW.value := round(NEW.qty * avg, 4);
    ELSE NEW.value := round(NEW.qty * NEW.unit_cost, 4); END IF;
    NEW.unit_cost := CASE WHEN NEW.qty <> 0 THEN abs(NEW.value / NEW.qty) ELSE 0 END;
  END IF;
  SELECT allow_negative_stock INTO neg FROM platform.warehouses WHERE id = NEW.warehouse_id;
  IF b.qty + NEW.qty < 0 AND NOT neg THEN
    RAISE EXCEPTION 'insufficient stock: on hand %, requested %', b.qty, -NEW.qty USING ERRCODE='P0001'; END IF;
  UPDATE inventory.stock_balances SET qty = qty + NEW.qty, value = value + NEW.value
   WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id;
  RETURN NEW;
END $$;
CREATE TRIGGER apply_movement BEFORE INSERT ON inventory.stock_movements FOR EACH ROW EXECUTE FUNCTION inventory.apply_movement();
CREATE TRIGGER movement_immutable BEFORE UPDATE OR DELETE ON inventory.stock_movements FOR EACH ROW EXECUTE FUNCTION platform.deny_mutation();
-- balances are derived: only the movement trigger may change them
CREATE FUNCTION inventory.balance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'stock_balances is maintained by the stock ledger only' USING ERRCODE='P0001'; END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER balance_guard BEFORE UPDATE OR DELETE ON inventory.stock_balances FOR EACH ROW EXECUTE FUNCTION inventory.balance_guard();

CREATE TABLE inventory.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id uuid NOT NULL REFERENCES inventory.items,
  warehouse_id uuid NOT NULL REFERENCES platform.warehouses, sales_order_line_id uuid NOT NULL,
  qty numeric(20,4) NOT NULL CHECK (qty > 0), status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','fulfilled')),
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON inventory.reservations (item_id, warehouse_id) WHERE status = 'active';
