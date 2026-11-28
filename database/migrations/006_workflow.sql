-- 006 approvals, workflows (saga), outbox, jobs, documents, integrations
CREATE TABLE platform.approval_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  doc_type text NOT NULL, department_id uuid REFERENCES platform.departments,
  min_amount numeric(20,4) NOT NULL DEFAULT 0, required_role text NOT NULL REFERENCES platform.roles);
CREATE TABLE platform.approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  doc_type text NOT NULL, doc_id uuid NOT NULL, amount numeric(20,4) NOT NULL, department_id uuid,
  requested_by uuid NOT NULL REFERENCES platform.users, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by uuid REFERENCES platform.users, decided_at timestamptz, comment text, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decided_by IS NULL OR decided_by <> requested_by));         -- no self-approval, enforced in DB
CREATE UNIQUE INDEX one_pending_approval ON platform.approval_requests (doc_type, doc_id) WHERE status = 'pending';

CREATE TABLE platform.workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  type text NOT NULL, subject_id uuid NOT NULL, correlation_id text NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running','completed','failed','compensating','compensated','stuck')),
  step text NOT NULL, context jsonb NOT NULL DEFAULT '{}', attempts int NOT NULL DEFAULT 0, last_error text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (type, subject_id));
CREATE TABLE platform.workflow_steps (
  id bigserial PRIMARY KEY, workflow_id uuid NOT NULL REFERENCES platform.workflows, step text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('done','failed','compensated')), detail jsonb, at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, step, outcome));          -- a step completes at most once: duplicate execution is a no-op

CREATE TABLE platform.outbox_events (
  id bigserial PRIMARY KEY, event_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE, topic text NOT NULL, payload jsonb NOT NULL,
  correlation_id text, created_at timestamptz NOT NULL DEFAULT now(), dispatched_at timestamptz);
CREATE INDEX ON platform.outbox_events (id) WHERE dispatched_at IS NULL;
CREATE TABLE platform.processed_events (consumer text NOT NULL, event_id uuid NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (consumer, event_id));

CREATE TABLE platform.jobs (
  id bigserial PRIMARY KEY, queue text NOT NULL, payload jsonb NOT NULL, dedupe_key text UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','dead')),
  attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 5, run_at timestamptz NOT NULL DEFAULT now(),
  last_error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ON platform.jobs (run_at) WHERE status = 'queued';

CREATE TABLE platform.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  entity text NOT NULL, entity_id uuid NOT NULL, filename text NOT NULL, content_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0), sha256 text NOT NULL, storage_key text NOT NULL,
  uploaded_by uuid REFERENCES platform.users, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE platform.integration_logs (
  id bigserial PRIMARY KEY, integration text NOT NULL, direction text NOT NULL, status text NOT NULL,
  external_id text, detail jsonb, at timestamptz NOT NULL DEFAULT now(), UNIQUE (integration, direction, external_id));
CREATE TABLE finance.bank_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  batch_id uuid NOT NULL, line_date date NOT NULL, amount numeric(20,4) NOT NULL, reference text NOT NULL,
  matched_doc_type text, matched_doc_id uuid, UNIQUE (org_id, reference, line_date, amount));
