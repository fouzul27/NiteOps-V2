-- NiteOps V2
-- Team Lead / Team Member roles.
--
-- The stored role 'administrator' is presented as "Team Lead".
-- A new 'team_member' role works the tickets its Team Lead assigns.
-- Both belong to exactly one organization (the support team).


-- 1. Roles.

ALTER TABLE users
    DROP CONSTRAINT users_role_check,
    DROP CONSTRAINT valid_role_organization;

ALTER TABLE users
    ADD CONSTRAINT users_role_check
        CHECK (role IN (
            'super_admin',
            'administrator',
            'team_member',
            'client'
        )) NOT VALID,
    ADD CONSTRAINT valid_role_organization
        CHECK (
            (role = 'super_admin' AND organization_id IS NULL)
            OR
            (role IN ('administrator', 'team_member', 'client')
             AND organization_id IS NOT NULL)
        ) NOT VALID;

ALTER TABLE users VALIDATE CONSTRAINT users_role_check;
ALTER TABLE users VALIDATE CONSTRAINT valid_role_organization;


-- 2. Ticket status: "resolving" sits between in_progress and resolved.

ALTER TABLE tickets
    DROP CONSTRAINT tickets_status_check;

ALTER TABLE tickets
    ADD CONSTRAINT tickets_status_check
        CHECK (status IN (
            'new',
            'assigned',
            'in_progress',
            'resolving',
            'waiting_client',
            'waiting_internal',
            'resolved',
            'reopened',
            'closed'
        )) NOT VALID;

ALTER TABLE tickets VALIDATE CONSTRAINT tickets_status_check;


-- 3. Tickets may be assigned to the Team Lead or a Team Member
--    of the same organization.

CREATE OR REPLACE FUNCTION validate_ticket_assignment()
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
              AND role IN ('administrator', 'team_member')
        ) THEN
            RAISE EXCEPTION
                'Ticket must be assigned to a member of its support team'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;


-- 4. Actor validation: a Team Member may only add content to a ticket
--    that is assigned to them.
--
--    Assignment changes over a ticket's life, so it is enforced on
--    INSERT only. Later UPDATEs (attachment scanning, recovery
--    workers) must keep working after a reassignment.

CREATE FUNCTION validate_ticket_actor(
    p_actor_id UUID,
    p_organization_id UUID,
    p_ticket_id UUID,
    p_visibility TEXT,
    p_enforce_assignment BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_role TEXT;
    v_organization_id UUID;
    v_ticket_creator UUID;
    v_ticket_assignee UUID;
BEGIN
    SELECT role, organization_id
    INTO v_role, v_organization_id
    FROM users
    WHERE id = p_actor_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid ticket actor'
            USING ERRCODE = '23503';
    END IF;

    SELECT created_by, assigned_to
    INTO v_ticket_creator, v_ticket_assignee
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

    ELSIF v_role = 'team_member' THEN

        IF p_enforce_assignment
           AND v_ticket_assignee IS DISTINCT FROM p_actor_id THEN
            RAISE EXCEPTION 'Team member can only act on tickets assigned to them'
                USING ERRCODE = '23514';
        END IF;

    ELSIF v_role <> 'administrator' THEN
        RAISE EXCEPTION 'Invalid ticket actor role'
            USING ERRCODE = '23514';
    END IF;
END;
$$;


-- Migration 017 revokes default EXECUTE on new functions. The
-- message, history and attachment triggers run as the caller, so
-- the runtime role must be able to execute this helper.

GRANT EXECUTE ON FUNCTION validate_ticket_actor(
    UUID, UUID, UUID, TEXT, BOOLEAN
) TO niteops_runtime;


CREATE OR REPLACE FUNCTION validate_ticket_message()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM validate_ticket_actor(
        NEW.author_id,
        NEW.organization_id,
        NEW.ticket_id,
        NEW.visibility,
        TG_OP = 'INSERT'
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


CREATE OR REPLACE FUNCTION validate_ticket_history()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM validate_ticket_actor(
        NEW.performed_by,
        NEW.organization_id,
        NEW.ticket_id,
        'public',
        TG_OP = 'INSERT'
    );

    RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION validate_ticket_attachment()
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
        NEW.visibility,
        TG_OP = 'INSERT'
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


-- The four-argument version has no remaining callers.

DROP FUNCTION validate_ticket_actor(UUID, UUID, UUID, TEXT);


-- 5. Internal-note notifications may also reach the assigned
--    Team Member of the same organization.

CREATE OR REPLACE FUNCTION validate_internal_note_notification()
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
                      u.role IN ('administrator', 'team_member')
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


-- 6. Team Member ticket queues filter by assignee within an
--    organization; keep that lookup indexed.

CREATE INDEX tickets_org_assignee_status_idx
    ON tickets (organization_id, assigned_to, status)
    WHERE assigned_to IS NOT NULL;
