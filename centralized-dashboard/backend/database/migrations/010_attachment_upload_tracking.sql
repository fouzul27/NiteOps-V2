-- NiteOps V2
-- Migration 010: Durable attachment upload tracking

CREATE TABLE attachment_upload_tracking (

    storage_key VARCHAR(36) PRIMARY KEY,

    upload_id UUID NOT NULL,

    organization_id UUID NOT NULL,

    ticket_id UUID NOT NULL,

    uploaded_by UUID NOT NULL,

    size_bytes INTEGER NOT NULL,

    checksum_sha256 VARCHAR(64) NOT NULL,

    status VARCHAR(20) NOT NULL
        DEFAULT 'pending',

    created_at TIMESTAMPTZ NOT NULL
        DEFAULT clock_timestamp(),

    lease_expires_at TIMESTAMPTZ NOT NULL,

    cleanup_attempts INTEGER NOT NULL
        DEFAULT 0,

    next_cleanup_at TIMESTAMPTZ,

    last_error_code VARCHAR(100),

    CONSTRAINT upload_tracking_key_format
        CHECK (
            storage_key ~
            '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        ),

    CONSTRAINT upload_tracking_size_limit
        CHECK (
            size_bytes BETWEEN 1 AND 10485760
        ),

    CONSTRAINT upload_tracking_checksum_format
        CHECK (
            checksum_sha256 ~ '^[0-9a-f]{64}$'
        ),

    CONSTRAINT upload_tracking_status_valid
        CHECK (
            status IN (
                'pending',
                'cleanup_pending',
                'cleaning'
            )
        ),

    CONSTRAINT upload_tracking_lease_valid
        CHECK (
            lease_expires_at > created_at
        ),

    CONSTRAINT upload_tracking_attempts_valid
        CHECK (
            cleanup_attempts >= 0
        )
);

CREATE INDEX attachment_upload_tracking_batch_idx
    ON attachment_upload_tracking (upload_id);

CREATE INDEX attachment_upload_tracking_ticket_idx
    ON attachment_upload_tracking (
        organization_id,
        ticket_id
    );

CREATE INDEX attachment_upload_tracking_recovery_idx
    ON attachment_upload_tracking (
        status,
        lease_expires_at,
        next_cleanup_at
    );
