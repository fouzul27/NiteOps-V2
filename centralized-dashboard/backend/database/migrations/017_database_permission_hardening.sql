SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Runtime role must be provisioned before migration.

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_roles
        WHERE rolname = 'niteops_runtime'
    ) THEN
        RAISE EXCEPTION
            'Required runtime role is missing';
    END IF;
END
$$;

-- Reporting views must remain read-only.

REVOKE ALL PRIVILEGES
ON public.organization_license_status
FROM niteops_runtime;

GRANT SELECT
ON public.organization_license_status
TO niteops_runtime;

-- Protect migration history.

REVOKE ALL PRIVILEGES
ON public.schema_migrations
FROM niteops_runtime;

GRANT SELECT
ON public.schema_migrations
TO niteops_runtime;

REVOKE ALL PRIVILEGES
ON SEQUENCE public.schema_migrations_id_seq
FROM niteops_runtime;

-- Restrict ticket sequence access.

REVOKE ALL PRIVILEGES
ON SEQUENCE public.ticket_number_seq
FROM niteops_runtime;

GRANT USAGE, SELECT
ON SEQUENCE public.ticket_number_seq
TO niteops_runtime;

-- Future functions require explicit execution grants.

ALTER DEFAULT PRIVILEGES
REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Future tables, views and sequences must receive
-- explicit runtime grants within their migrations.
