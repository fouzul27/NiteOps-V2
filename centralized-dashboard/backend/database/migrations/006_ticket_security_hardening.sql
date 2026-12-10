-- NiteOps V2
-- Ticket security and tenant isolation hardening

ALTER TABLE tickets
    ADD CONSTRAINT tickets_subject_not_empty
        CHECK (LENGTH(TRIM(subject)) > 0),
    ADD CONSTRAINT tickets_description_not_empty
        CHECK (LENGTH(TRIM(description)) > 0);

-- Validate ticket assignment.

CREATE FUNCTION validate_ticket_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.assigned_to IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1
            FROM users
            WHERE id = NEW.assigned_to
              AND organization_id = NEW.organization_id
              AND role = 'administrator'
        ) THEN
            RAISE EXCEPTION
                'Ticket must be assigned to its organization administrator'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER tickets_assignment_security
BEFORE INSERT OR UPDATE OF assigned_to, organization_id
ON tickets
FOR EACH ROW
EXECUTE FUNCTION validate_ticket_assignment();


-- Shared ticket actor validation.

CREATE FUNCTION validate_ticket_actor(
    p_actor_id UUID,
    p_organization_id UUID,
    p_ticket_id UUID,
    p_visibility TEXT
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_role TEXT;
    v_organization_id UUID;
    v_ticket_creator UUID;
BEGIN
    SELECT role, organization_id
    INTO v_role, v_organization_id
    FROM users
    WHERE id = p_actor_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid ticket actor'
            USING ERRCODE = '23503';
    END IF;

    SELECT created_by
    INTO v_ticket_creator
    FROM tickets
    WHERE id = p_ticket_id
      AND organization_id = p_organization_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid ticket relationship'
            USING ERRCODE = '23503';
    END IF;

    IF v_role = 'super_admin' THEN
        RETURN;
    END IF;

    IF v_organization_id IS DISTINCT FROM p_organization_id THEN
        RAISE EXCEPTION 'Cross-organization ticket activity denied'
            USING ERRCODE = '23514';
    END IF;

    IF v_role = 'client' THEN

        IF v_ticket_creator IS DISTINCT FROM p_actor_id THEN
            RAISE EXCEPTION 'Client cannot access another client ticket'
                USING ERRCODE = '23514';
        END IF;

        IF p_visibility = 'internal' THEN
            RAISE EXCEPTION 'Client cannot create internal ticket content'
                USING ERRCODE = '23514';
        END IF;

    ELSIF v_role <> 'administrator' THEN
        RAISE EXCEPTION 'Invalid ticket actor role'
            USING ERRCODE = '23514';
    END IF;
END;
$$;


-- Ticket message security.

CREATE FUNCTION validate_ticket_message()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM validate_ticket_actor(
        NEW.author_id,
        NEW.organization_id,
        NEW.ticket_id,
        NEW.visibility
    );

    IF TG_OP = 'UPDATE' THEN
        IF NEW.visibility IS DISTINCT FROM OLD.visibility
           OR NEW.author_id IS DISTINCT FROM OLD.author_id
           OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
           OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
           OR NEW.id IS DISTINCT FROM OLD.id THEN

            RAISE EXCEPTION 'Ticket message identity and visibility cannot be changed'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_messages_actor_security
BEFORE INSERT OR UPDATE
ON ticket_messages
FOR EACH ROW
EXECUTE FUNCTION validate_ticket_message();


-- Ticket history security.

CREATE FUNCTION validate_ticket_history()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM validate_ticket_actor(
        NEW.performed_by,
        NEW.organization_id,
        NEW.ticket_id,
        'public'
    );

    RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_history_actor_security
BEFORE INSERT OR UPDATE
ON ticket_history
FOR EACH ROW
EXECUTE FUNCTION validate_ticket_history();


-- Attachment security.

CREATE FUNCTION validate_ticket_attachment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_message_visibility TEXT;
BEGIN
    PERFORM validate_ticket_actor(
        NEW.uploaded_by,
        NEW.organization_id,
        NEW.ticket_id,
        NEW.visibility
    );

    IF NEW.message_id IS NOT NULL THEN

        SELECT visibility
        INTO v_message_visibility
        FROM ticket_messages
        WHERE id = NEW.message_id
          AND ticket_id = NEW.ticket_id
          AND organization_id = NEW.organization_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid attachment message relationship'
                USING ERRCODE = '23503';
        END IF;

        IF NEW.visibility IS DISTINCT FROM v_message_visibility THEN
            RAISE EXCEPTION 'Attachment visibility must match message visibility'
                USING ERRCODE = '23514';
        END IF;

    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER attachments_actor_security
BEFORE INSERT OR UPDATE
ON attachments
FOR EACH ROW
EXECUTE FUNCTION validate_ticket_attachment();
