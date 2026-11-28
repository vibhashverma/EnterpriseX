-- 001 platform: org structure, users, roles, scopes, audit, sequences, idempotency
CREATE SCHEMA platform; CREATE SCHEMA finance; CREATE SCHEMA procurement; CREATE SCHEMA inventory; CREATE SCHEMA sales;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE platform.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE,
  base_currency char(3) NOT NULL DEFAULT 'USD', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE platform.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  code text NOT NULL, name text NOT NULL, UNIQUE (org_id, code));
CREATE TABLE platform.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), branch_id uuid NOT NULL REFERENCES platform.branches,
  code text NOT NULL, name text NOT NULL, budget numeric(20,4) NOT NULL DEFAULT 0 CHECK (budget >= 0), UNIQUE (branch_id, code));
CREATE TABLE platform.warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), branch_id uuid NOT NULL REFERENCES platform.branches,
  code text NOT NULL, name text NOT NULL, allow_negative_stock boolean NOT NULL DEFAULT false, UNIQUE (branch_id, code));

CREATE TABLE platform.roles (
  code text PRIMARY KEY, name text NOT NULL);
CREATE TABLE platform.role_permissions (
  role_code text NOT NULL REFERENCES platform.roles, permission text NOT NULL, PRIMARY KEY (role_code, permission));

CREATE TABLE platform.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES platform.organizations,
  email text NOT NULL UNIQUE, full_name text NOT NULL, password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true, failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());

-- A scope row grants a role over an org/branch/department/warehouse. NULL = all at that level.
-- approval_limit is per role grant (NULL = cannot approve).
CREATE TABLE platform.user_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  role_code text NOT NULL REFERENCES platform.roles,
  branch_id uuid REFERENCES platform.branches, department_id uuid REFERENCES platform.departments,
  warehouse_id uuid REFERENCES platform.warehouses,
  approval_limit numeric(20,4) CHECK (approval_limit IS NULL OR approval_limit >= 0));
CREATE INDEX ON platform.user_scopes (user_id);

CREATE TABLE platform.refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES platform.users ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE, family_id uuid NOT NULL, expires_at timestamptz NOT NULL,
  revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE platform.audit_logs (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor_id uuid, request_id text,
  action text NOT NULL, entity text NOT NULL, entity_id text, before jsonb, after jsonb, detail jsonb);
CREATE INDEX ON platform.audit_logs (entity, entity_id);
CREATE INDEX ON platform.audit_logs (at);

CREATE TABLE platform.number_sequences (
  org_id uuid NOT NULL REFERENCES platform.organizations, doc_type text NOT NULL, prefix text NOT NULL,
  next_value bigint NOT NULL DEFAULT 1 CHECK (next_value > 0), PRIMARY KEY (org_id, doc_type));

CREATE TABLE platform.idempotency_keys (
  key text NOT NULL, scope text NOT NULL, request_hash text NOT NULL, response jsonb, status_code int,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (scope, key));

-- generic helpers
CREATE FUNCTION platform.next_number(p_org uuid, p_type text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v bigint; p text;
BEGIN
  UPDATE platform.number_sequences SET next_value = next_value + 1
   WHERE org_id = p_org AND doc_type = p_type RETURNING next_value - 1, prefix INTO v, p;
  IF v IS NULL THEN RAISE EXCEPTION 'no number sequence for %', p_type USING ERRCODE = 'P0002'; END IF;
  RETURN p || '-' || lpad(v::text, 6, '0');
END $$;

-- audit log is append-only
CREATE FUNCTION platform.deny_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% on %.% is not allowed (append-only / posted record)', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME USING ERRCODE = 'P0001'; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON platform.audit_logs
  FOR EACH ROW EXECUTE FUNCTION platform.deny_mutation();
