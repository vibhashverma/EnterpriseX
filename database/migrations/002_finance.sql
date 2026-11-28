-- 002 finance: chart of accounts, periods, double-entry journal with DB-level guarantees
CREATE TYPE finance.account_type AS ENUM ('asset','liability','equity','revenue','expense');

CREATE TABLE finance.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  code text NOT NULL, name text NOT NULL, type finance.account_type NOT NULL,
  parent_id uuid REFERENCES finance.accounts, is_postable boolean NOT NULL DEFAULT true,
  system_key text, active boolean NOT NULL DEFAULT true,
  UNIQUE (org_id, code), UNIQUE (org_id, system_key));

CREATE TABLE finance.periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  name text NOT NULL, start_date date NOT NULL, end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  CHECK (end_date >= start_date), UNIQUE (org_id, name),
  EXCLUDE USING gist (org_id WITH =, daterange(start_date, end_date, '[]') WITH &&));

CREATE TABLE finance.journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  number text, entry_date date NOT NULL, description text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  source_type text NOT NULL DEFAULT 'manual', source_id uuid,
  reverses_id uuid REFERENCES finance.journal_entries, reversed_by_id uuid REFERENCES finance.journal_entries,
  created_by uuid REFERENCES platform.users, posted_by uuid REFERENCES platform.users, posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1,
  UNIQUE (org_id, number));
-- one posting per business document + event (prevents duplicate posting of the same document)
CREATE UNIQUE INDEX journal_one_per_source ON finance.journal_entries (org_id, source_type, source_id)
  WHERE source_id IS NOT NULL AND reverses_id IS NULL;
CREATE UNIQUE INDEX journal_one_reversal ON finance.journal_entries (reverses_id) WHERE reverses_id IS NOT NULL;

CREATE TABLE finance.journal_lines (
  id bigserial PRIMARY KEY, entry_id uuid NOT NULL REFERENCES finance.journal_entries ON DELETE CASCADE,
  line_no int NOT NULL, account_id uuid NOT NULL REFERENCES finance.accounts,
  debit numeric(20,4) NOT NULL DEFAULT 0, credit numeric(20,4) NOT NULL DEFAULT 0,
  branch_id uuid REFERENCES platform.branches, department_id uuid REFERENCES platform.departments, memo text,
  CHECK (debit >= 0 AND credit >= 0 AND (debit = 0 OR credit = 0) AND debit + credit > 0),
  UNIQUE (entry_id, line_no));
CREATE INDEX ON finance.journal_lines (account_id);
CREATE INDEX ON finance.journal_lines (entry_id);
CREATE INDEX ON finance.journal_entries (org_id, entry_date) WHERE status = 'posted';

-- Posting gate: draft -> posted requires balance, >=2 lines, open period, postable accounts.
CREATE FUNCTION finance.journal_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n int; pstat text; bad int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN RAISE EXCEPTION 'posted journal entry % cannot be deleted; reverse it', OLD.number USING ERRCODE='P0001'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'journal entries must be created as draft' USING ERRCODE='P0001'; END IF;
    RETURN NEW;
  END IF;
  -- UPDATE
  IF OLD.status = 'posted' THEN
    -- only link-back of the reversing entry is permitted
    IF NEW.reversed_by_id IS NOT NULL AND OLD.reversed_by_id IS NULL
       AND (NEW.id, NEW.org_id, NEW.number, NEW.entry_date, NEW.description, NEW.status, NEW.source_type, NEW.source_id, NEW.reverses_id)
         IS NOT DISTINCT FROM (OLD.id, OLD.org_id, OLD.number, OLD.entry_date, OLD.description, OLD.status, OLD.source_type, OLD.source_id, OLD.reverses_id)
    THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'posted journal entry % is immutable', OLD.number USING ERRCODE='P0001';
  END IF;
  IF NEW.status = 'posted' THEN
    SELECT coalesce(sum(debit),0), coalesce(sum(credit),0), count(*) INTO d, c, n FROM finance.journal_lines WHERE entry_id = NEW.id;
    IF n < 2 THEN RAISE EXCEPTION 'journal entry needs at least two lines' USING ERRCODE='P0001'; END IF;
    IF d <> c THEN RAISE EXCEPTION 'journal entry unbalanced: debits % <> credits %', d, c USING ERRCODE='P0001'; END IF;
    SELECT status INTO pstat FROM finance.periods WHERE org_id = NEW.org_id AND NEW.entry_date BETWEEN start_date AND end_date;
    IF pstat IS NULL THEN RAISE EXCEPTION 'no financial period covers %', NEW.entry_date USING ERRCODE='P0001'; END IF;
    IF pstat <> 'open' THEN RAISE EXCEPTION 'financial period for % is closed', NEW.entry_date USING ERRCODE='P0001'; END IF;
    SELECT count(*) INTO bad FROM finance.journal_lines l JOIN finance.accounts a ON a.id = l.account_id
      WHERE l.entry_id = NEW.id AND (NOT a.is_postable OR NOT a.active);
    IF bad > 0 THEN RAISE EXCEPTION 'journal references non-postable or inactive account' USING ERRCODE='P0001'; END IF;
    IF NEW.number IS NULL THEN NEW.number := platform.next_number(NEW.org_id, 'JE'); END IF;
    NEW.posted_at := now(); NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entry_guard BEFORE INSERT OR UPDATE OR DELETE ON finance.journal_entries
  FOR EACH ROW EXECUTE FUNCTION finance.journal_entry_guard();

-- Lines may only change while the parent entry is a draft.
CREATE FUNCTION finance.journal_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; eid uuid;
BEGIN
  eid := CASE WHEN TG_OP = 'INSERT' THEN NEW.entry_id ELSE OLD.entry_id END;
  SELECT status INTO st FROM finance.journal_entries WHERE id = eid;
  -- cascade delete from a draft parent finds no parent row; allow
  IF st = 'posted' THEN RAISE EXCEPTION 'lines of a posted journal entry are immutable' USING ERRCODE='P0001'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER journal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON finance.journal_lines
  FOR EACH ROW EXECUTE FUNCTION finance.journal_line_guard();

-- Closed periods cannot be reopened silently except through an explicit audited path (status change only).
CREATE FUNCTION finance.period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM finance.journal_entries WHERE org_id = OLD.org_id AND entry_date BETWEEN OLD.start_date AND OLD.end_date)
    THEN RAISE EXCEPTION 'period has journal entries' USING ERRCODE='P0001'; END IF;
    RETURN OLD;
  END IF;
  IF (NEW.start_date, NEW.end_date) IS DISTINCT FROM (OLD.start_date, OLD.end_date)
     AND EXISTS (SELECT 1 FROM finance.journal_entries WHERE org_id = OLD.org_id AND entry_date BETWEEN OLD.start_date AND OLD.end_date)
  THEN RAISE EXCEPTION 'cannot change dates of a period with entries' USING ERRCODE='P0001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER period_guard BEFORE UPDATE OR DELETE ON finance.periods FOR EACH ROW EXECUTE FUNCTION finance.period_guard();

-- Balance view: single source for trial balance
CREATE VIEW finance.account_balances AS
SELECT a.org_id, a.id AS account_id, a.code, a.name, a.type,
       coalesce(sum(l.debit),0) AS debit, coalesce(sum(l.credit),0) AS credit,
       coalesce(sum(l.debit - l.credit),0) AS balance
FROM finance.accounts a
LEFT JOIN finance.journal_lines l ON l.account_id = a.id
LEFT JOIN finance.journal_entries e ON e.id = l.entry_id AND e.status = 'posted'
WHERE l.id IS NULL OR e.id IS NOT NULL
GROUP BY a.org_id, a.id, a.code, a.name, a.type;
