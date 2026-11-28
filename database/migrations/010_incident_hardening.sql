-- 010 hardening that came out of the Assessment 15 incident analysis (see docs/incidents/).

-- INC-002 duplicate vendor invoices: exact-match uniqueness let "INV-001", "inv-001" and "INV 001 " through.
-- A generated, normalised key (upper-case letters and digits only) is unique per vendor among non-reversed invoices.
ALTER TABLE procurement.vendor_invoices
  ADD COLUMN vendor_invoice_key text GENERATED ALWAYS AS (upper(regexp_replace(vendor_invoice_no, '[^A-Za-z0-9]', '', 'g'))) STORED;
ALTER TABLE procurement.vendor_invoices ADD CONSTRAINT vendor_invoice_key_not_empty CHECK (vendor_invoice_key <> '');
CREATE UNIQUE INDEX vendor_invoice_unique_normalised ON procurement.vendor_invoices (vendor_id, vendor_invoice_key) WHERE status <> 'reversed';

-- INC-003 stock valuation: (a) strictly ordered ledger (several movements in one transaction used to share now());
-- (b) a value-only "revaluation" movement so a wrong cost can be corrected without inventing quantity.
ALTER TABLE inventory.stock_movements ALTER COLUMN created_at SET DEFAULT clock_timestamp();
-- a revaluation records WHICH movement it corrects, so the immutable ledger keeps an audit link from error to fix
ALTER TABLE inventory.stock_movements ADD COLUMN corrects_id uuid REFERENCES inventory.stock_movements;
ALTER TABLE inventory.stock_movements DROP CONSTRAINT stock_movements_movement_type_check;
ALTER TABLE inventory.stock_movements ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('receipt','receipt_reversal','shipment','shipment_reversal','adjustment','revaluation'));
ALTER TABLE inventory.stock_movements DROP CONSTRAINT stock_movements_qty_check;
ALTER TABLE inventory.stock_movements ADD CONSTRAINT stock_movements_qty_check CHECK ((qty <> 0 AND movement_type <> 'revaluation') OR (qty = 0 AND movement_type = 'revaluation'));

CREATE OR REPLACE FUNCTION inventory.apply_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b inventory.stock_balances; orig inventory.stock_movements; neg boolean; avg numeric;
BEGIN
  INSERT INTO inventory.stock_balances (item_id, warehouse_id) VALUES (NEW.item_id, NEW.warehouse_id) ON CONFLICT DO NOTHING;
  SELECT * INTO b FROM inventory.stock_balances WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id FOR UPDATE;
  IF NEW.movement_type = 'revaluation' THEN
    IF b.qty <= 0 THEN RAISE EXCEPTION 'cannot revalue an item with no stock on hand' USING ERRCODE='P0001'; END IF;
    IF b.value + NEW.value < 0 THEN RAISE EXCEPTION 'revaluation would make stock value negative' USING ERRCODE='P0001'; END IF;
    NEW.unit_cost := 0;
    UPDATE inventory.stock_balances SET value = value + NEW.value WHERE item_id = NEW.item_id AND warehouse_id = NEW.warehouse_id;
    RETURN NEW;
  END IF;
  IF NEW.reverses_id IS NOT NULL THEN
    SELECT * INTO orig FROM inventory.stock_movements WHERE id = NEW.reverses_id;
    IF orig.id IS NULL OR orig.qty <> -NEW.qty OR orig.item_id <> NEW.item_id OR orig.warehouse_id <> NEW.warehouse_id
      THEN RAISE EXCEPTION 'reversal must exactly mirror the original movement' USING ERRCODE='P0001'; END IF;
    NEW.unit_cost := orig.unit_cost; NEW.value := -orig.value;
  ELSIF NEW.qty > 0 THEN
    NEW.value := round(NEW.qty * NEW.unit_cost, 4);
  ELSE
    IF b.qty + NEW.qty = 0 THEN NEW.value := -b.value;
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

-- INC-005 inconsistent module data: received/invoiced quantities on PO lines are derived data. Checked at COMMIT (deferred) so the
-- service can update them and insert the documents in any order, but a manual or buggy change that leaves them disagreeing is refused.
CREATE FUNCTION procurement.po_line_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r numeric; i numeric;
BEGIN
  SELECT coalesce(sum(rl.qty),0) INTO r FROM procurement.receipt_lines rl JOIN procurement.goods_receipts g ON g.id = rl.receipt_id AND g.status = 'posted' WHERE rl.po_line_id = NEW.id;
  SELECT coalesce(sum(il.qty),0) INTO i FROM procurement.vendor_invoice_lines il JOIN procurement.vendor_invoices v ON v.id = il.invoice_id AND v.status IN ('posted','partially_paid','paid') WHERE il.po_line_id = NEW.id;
  IF NEW.received_qty <> r OR NEW.invoiced_qty <> i THEN
    RAISE EXCEPTION 'PO line quantities (received %, invoiced %) disagree with their documents (receipts %, invoices %)', NEW.received_qty, NEW.invoiced_qty, r, i USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER po_line_consistency AFTER INSERT OR UPDATE ON procurement.po_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION procurement.po_line_consistency();
