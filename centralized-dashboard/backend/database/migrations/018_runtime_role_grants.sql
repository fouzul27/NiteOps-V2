SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Grant the runtime role the access the API needs.
-- Before this migration these grants had to be applied by hand.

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

GRANT USAGE ON SCHEMA public TO niteops_runtime;

GRANT SELECT, INSERT, UPDATE, DELETE
ON ALL TABLES IN SCHEMA public
TO niteops_runtime;

GRANT USAGE, SELECT
ON ALL SEQUENCES IN SCHEMA public
TO niteops_runtime;

-- Keep the restrictions from 017.

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
ON public.schema_migrations, public.organization_license_status
FROM niteops_runtime;

REVOKE ALL PRIVILEGES
ON SEQUENCE public.schema_migrations_id_seq
FROM niteops_runtime;

REVOKE ALL PRIVILEGES
ON SEQUENCE public.ticket_number_seq
FROM niteops_runtime;

GRANT USAGE, SELECT
ON SEQUENCE public.ticket_number_seq
TO niteops_runtime;
