-- ============================================================
-- NITEOPS V2
-- Migration 015: Ticket Search and Listing Optimization
-- ============================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Enable indexed substring search.

CREATE EXTENSION IF NOT EXISTS pg_trgm
    WITH SCHEMA public;

-- Case-insensitive subject search.

CREATE INDEX tickets_subject_trgm_idx
    ON public.tickets
    USING GIN (
        LOWER(subject) public.gin_trgm_ops
    );

-- Case-insensitive description search.

CREATE INDEX tickets_description_trgm_idx
    ON public.tickets
    USING GIN (
        LOWER(description) public.gin_trgm_ops
    );

-- Preserve partial ticket number matching.

CREATE INDEX tickets_number_trgm_idx
    ON public.tickets
    USING GIN (
        (ticket_number::text) public.gin_trgm_ops
    );

-- Organization-level ticket listing.

CREATE INDEX tickets_org_created_idx
    ON public.tickets (
        organization_id,
        created_at DESC,
        id DESC
    );

-- Platform-level ticket listing.

CREATE INDEX tickets_global_created_idx
    ON public.tickets (
        created_at DESC,
        id DESC
    );

-- ============================================================
-- END OF MIGRATION 015
-- ============================================================
