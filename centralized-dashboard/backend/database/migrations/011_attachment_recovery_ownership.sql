-- NiteOps V2
-- Migration 011: Attachment recovery ownership

ALTER TABLE attachment_upload_tracking

    ADD COLUMN recovery_token UUID,

    ADD COLUMN recovery_lease_expires_at TIMESTAMPTZ,

    ADD COLUMN recovery_started_at TIMESTAMPTZ;

ALTER TABLE attachment_upload_tracking

    ADD CONSTRAINT upload_tracking_recovery_ownership_valid

    CHECK (

        (
            status = 'cleaning'

            AND recovery_token IS NOT NULL

            AND recovery_lease_expires_at IS NOT NULL

            AND recovery_started_at IS NOT NULL

            AND recovery_lease_expires_at >
                recovery_started_at
        )

        OR

        (
            status IN ('pending', 'cleanup_pending')

            AND recovery_token IS NULL

            AND recovery_lease_expires_at IS NULL

            AND recovery_started_at IS NULL
        )
    );

CREATE INDEX attachment_upload_tracking_reclaim_idx

    ON attachment_upload_tracking (
        recovery_lease_expires_at,
        storage_key
    )

    WHERE status = 'cleaning';

CREATE UNIQUE INDEX attachment_upload_tracking_token_idx

    ON attachment_upload_tracking (recovery_token)

    WHERE recovery_token IS NOT NULL;
