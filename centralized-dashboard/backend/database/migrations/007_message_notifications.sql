-- NiteOps V2
-- Internal note notification support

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
        'ticket_internal_note',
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
ADD CONSTRAINT notifications_internal_note_context_check
CHECK (
    notification_type <> 'ticket_internal_note'
    OR (
        organization_id IS NOT NULL
        AND ticket_id IS NOT NULL
        AND deduplication_key IS NOT NULL
    )
);

CREATE FUNCTION validate_internal_note_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW.notification_type = 'ticket_internal_note' THEN

        IF NOT EXISTS (
            SELECT 1
            FROM users u
            WHERE u.id = NEW.user_id
              AND u.status = 'active'
              AND (
                  u.role = 'super_admin'
                  OR (
                      u.role = 'administrator'
                      AND u.organization_id = NEW.organization_id
                  )
              )
        ) THEN

            RAISE EXCEPTION
                'Internal note notifications require authorized staff'
                USING ERRCODE = '23514';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER notifications_internal_note_security
BEFORE INSERT OR UPDATE OF
    notification_type,
    user_id,
    organization_id,
    ticket_id
ON notifications
FOR EACH ROW
EXECUTE FUNCTION validate_internal_note_notification();