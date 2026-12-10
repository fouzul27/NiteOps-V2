-- NiteOps V2
-- Migration 008: Attachment security hardening

LOCK TABLE tickets, attachments IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM attachments) THEN
        RAISE EXCEPTION
            'Existing attachments require checksum backfill';
    END IF;
END;
$$;

ALTER TABLE attachments
    ADD COLUMN checksum_sha256 VARCHAR(64) NOT NULL,

    ADD CONSTRAINT attachments_checksum_format
        CHECK (
            checksum_sha256 ~ '^[0-9a-f]{64}$'
        ),

    ADD CONSTRAINT attachments_maximum_size
        CHECK (
            size_bytes BETWEEN 1 AND 10485760
        ),

    ADD CONSTRAINT attachments_storage_key_format
        CHECK (
            storage_key ~
            '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        ),

    ADD CONSTRAINT attachments_filename_not_empty
        CHECK (
            LENGTH(TRIM(original_filename)) > 0
            AND OCTET_LENGTH(original_filename) <= 255
        );

ALTER TABLE tickets
    ADD COLUMN attachment_count INTEGER
        NOT NULL DEFAULT 0,

    ADD CONSTRAINT tickets_attachment_count_limit
        CHECK (
            attachment_count BETWEEN 0 AND 20
        );

CREATE FUNCTION prevent_attachment_metadata_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    IF NEW IS DISTINCT FROM OLD THEN

        RAISE EXCEPTION
            'Attachment metadata is immutable'
            USING ERRCODE = '23514';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER attachments_metadata_immutable
    BEFORE UPDATE ON attachments
    FOR EACH ROW
    EXECUTE FUNCTION
        prevent_attachment_metadata_update();

CREATE FUNCTION reserve_ticket_attachment_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    UPDATE tickets
    SET attachment_count = attachment_count + 1
    WHERE id = NEW.ticket_id
      AND organization_id = NEW.organization_id
      AND attachment_count < 20;

    IF NOT FOUND THEN

        RAISE EXCEPTION
            'Ticket attachment capacity exceeded or ticket unavailable'
            USING ERRCODE = '23514';

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER attachments_capacity_reservation
    AFTER INSERT ON attachments
    FOR EACH ROW
    EXECUTE FUNCTION
        reserve_ticket_attachment_capacity();

CREATE FUNCTION release_ticket_attachment_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    UPDATE tickets
    SET attachment_count = attachment_count - 1
    WHERE id = OLD.ticket_id
      AND organization_id = OLD.organization_id
      AND attachment_count > 0;

    RETURN OLD;

END;
$$;

CREATE TRIGGER attachments_capacity_release
    AFTER DELETE ON attachments
    FOR EACH ROW
    EXECUTE FUNCTION
        release_ticket_attachment_capacity();
