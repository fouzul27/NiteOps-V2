-- ============================================================
-- NITEOPS V2
-- Migration 014: Foreign Key Index Optimization
-- ============================================================

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX attachments_uploaded_by_idx
    ON attachments (uploaded_by);

CREATE INDEX license_history_performed_by_idx
    ON license_history (performed_by);

CREATE INDEX notifications_ticket_idx
    ON notifications (organization_id, ticket_id);

CREATE INDEX organization_licenses_created_by_idx
    ON organization_licenses (created_by);

CREATE INDEX ticket_history_performed_by_idx
    ON ticket_history (performed_by);

CREATE INDEX ticket_messages_author_idx
    ON ticket_messages (author_id);

CREATE INDEX tickets_sla_policy_idx
    ON tickets (organization_id, sla_policy_id);

-- ============================================================
-- END OF MIGRATION 014
-- ============================================================
