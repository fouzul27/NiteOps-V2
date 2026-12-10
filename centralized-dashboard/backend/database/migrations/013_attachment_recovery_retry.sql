-- NiteOps V2
-- Migration 013: Attachment recovery retry management

ALTER TABLE attachment_upload_tracking

    ADD COLUMN consecutive_cleanup_failures INTEGER
        NOT NULL DEFAULT 0,

    ADD COLUMN last_cleanup_failure_at TIMESTAMPTZ;

ALTER TABLE attachment_upload_tracking

    ADD CONSTRAINT upload_tracking_retry_progress_valid

    CHECK (

        consecutive_cleanup_failures >= 0

        AND consecutive_cleanup_failures <=
            cleanup_attempts - cleanup_successes

        AND (

            (
                consecutive_cleanup_failures = 0

                AND last_cleanup_failure_at IS NULL
            )

            OR

            (
                consecutive_cleanup_failures > 0

                AND last_cleanup_failure_at IS NOT NULL

                AND last_cleanup_failure_at >= created_at
            )
        )
    );
