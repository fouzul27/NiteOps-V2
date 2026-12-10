-- NiteOps V2
-- License notification support and duplicate prevention

ALTER TABLE notifications
ADD COLUMN deduplication_key TEXT;

ALTER TABLE notifications
DROP CONSTRAINT notifications_notification_type_check;

ALTER TABLE notifications
ADD CONSTRAINT notifications_notification_type_check
CHECK (
    notification_type IN (
        'ticket_created',
        'ticket_assigned',
        'ticket_updated',
        'ticket_reply',
        'ticket_resolved',
        'ticket_reopened',
        'ticket_closed',
        'sla_warning',
        'sla_breached',
        'license_expiring',
        'license_expired',
        'license_renewed',
        'license_suspended',
        'license_reactivated',
        'system'
    )
);

ALTER TABLE notifications
ADD CONSTRAINT notifications_deduplication_key_check
CHECK (
    deduplication_key IS NULL
    OR (
        LENGTH(deduplication_key) BETWEEN 1 AND 500
        AND LENGTH(TRIM(deduplication_key)) > 0
    )
);

CREATE UNIQUE INDEX notifications_deduplication_idx
ON notifications (user_id, deduplication_key)
WHERE deduplication_key IS NOT NULL;
