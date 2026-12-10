-- Make the audit trail append-only for the application's database role.
--
-- Run once per production database, as the migration/owner role, AFTER the
-- migrations have been applied:
--
--   psql -h <host> -U <migration_user> -d <database> \
--        -v ON_ERROR_STOP=1 -f database/hardening/append-only-audit.sql
--
-- It is deliberately not a numbered migration. Many integration tests clean
-- up their fixtures through the runtime role, so applying it automatically
-- would break them. The application itself never updates or deletes these
-- tables: it only inserts and reads. After this runs, a compromised API
-- process, or SQL injection through it, can add audit rows but cannot edit
-- or erase the history.
--
-- Retention and purging then become a job for the owner role. Do not give
-- that job to niteops_runtime.
--
-- Safe to run more than once.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_roles WHERE rolname = 'niteops_runtime'
    ) THEN
        RAISE EXCEPTION 'Required runtime role is missing';
    END IF;
END
$$;

REVOKE UPDATE, DELETE, TRUNCATE
ON audit_logs, ticket_history, license_history, sla_events
FROM niteops_runtime;

REVOKE TRUNCATE
ON ALL TABLES IN SCHEMA public
FROM niteops_runtime;

-- Rows must still be addable and readable.
GRANT SELECT, INSERT
ON audit_logs, ticket_history, license_history, sla_events
TO niteops_runtime;

COMMIT;
