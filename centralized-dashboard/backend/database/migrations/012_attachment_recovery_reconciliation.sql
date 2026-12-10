-- NiteOps V2
-- Migration 012: Attachment recovery reconciliation

ALTER TABLE attachment_upload_tracking

    ADD COLUMN first_cleanup_at TIMESTAMPTZ,

    ADD COLUMN last_cleanup_at TIMESTAMPTZ,

    ADD COLUMN cleanup_successes INTEGER
        NOT NULL DEFAULT 0;

ALTER TABLE attachment_upload_tracking

    ADD CONSTRAINT upload_tracking_cleanup_progress_valid

    CHECK (

        (
            cleanup_successes = 0

            AND first_cleanup_at IS NULL

            AND last_cleanup_at IS NULL
        )

        OR

        (
            cleanup_successes > 0

            AND first_cleanup_at IS NOT NULL

            AND last_cleanup_at IS NOT NULL

            AND first_cleanup_at >= created_at

            AND last_cleanup_at >= first_cleanup_at

            AND cleanup_successes <= cleanup_attempts
        )
    );
