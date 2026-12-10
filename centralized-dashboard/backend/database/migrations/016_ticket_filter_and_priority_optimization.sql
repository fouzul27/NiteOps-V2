-- Migration 016
-- Ticket category filtering and priority sorting optimization.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Organization-level case-insensitive category filtering.
-- Supports category counts and creation-date sorting.

CREATE INDEX tickets_org_category_created_idx
ON public.tickets (
    organization_id,
    LOWER(category),
    created_at DESC,
    id DESC
);

-- Organization-level priority severity sorting.
-- Supports forward and backward index scans.

CREATE INDEX tickets_org_priority_severity_idx
ON public.tickets (
    organization_id,
    (
        CASE priority
            WHEN 'low' THEN 1
            WHEN 'medium' THEN 2
            WHEN 'high' THEN 3
            WHEN 'critical' THEN 4
        END
    ) DESC,
    id DESC
);

-- Global priority severity sorting for super administrators.

CREATE INDEX tickets_global_priority_severity_idx
ON public.tickets (
    (
        CASE priority
            WHEN 'low' THEN 1
            WHEN 'medium' THEN 2
            WHEN 'high' THEN 3
            WHEN 'critical' THEN 4
        END
    ) DESC,
    id DESC
);
