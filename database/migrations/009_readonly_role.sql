-- 009 least-privilege read-only role for the analytics service (FastAPI never writes).
-- The role is created NOLOGIN here; operators enable login with a secret-store password:
--   ALTER ROLE erp_readonly LOGIN PASSWORD '<from secret store>';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_readonly') THEN CREATE ROLE erp_readonly NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA platform, finance, procurement, inventory, sales TO erp_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA finance, procurement, inventory, sales TO erp_readonly;
GRANT SELECT ON platform.organizations, platform.branches, platform.departments, platform.warehouses TO erp_readonly;   -- no users, tokens, audit or documents
ALTER DEFAULT PRIVILEGES IN SCHEMA finance, procurement, inventory, sales GRANT SELECT ON TABLES TO erp_readonly;
-- the analytics queries never need vendor bank references:
REVOKE ALL ON procurement.vendors FROM erp_readonly;
GRANT SELECT (id, org_id, code, name, active) ON procurement.vendors TO erp_readonly;
