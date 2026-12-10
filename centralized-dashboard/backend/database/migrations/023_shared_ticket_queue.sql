-- NiteOps V2
-- Migration 023: Shared Organization Ticket Queue and Team Ownership Assignment
--
-- Transitions ticket creation from automatic client-team routing to a centralized
-- organization-level shared queue:
--   * Unassigned tickets have team_id = NULL, assigned_to = NULL, assigned_by = NULL, assigned_at = NULL.
--   * Once any eligible active Team Lead assigns a ticket (to themselves or an active
--     Team Member of their own support team), team_id is established atomically and
--     remains immutable afterward.
--   * Preserves existing assigned tickets, ticket history, attachments, audit logs,
--     and strict organization isolation.

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_roles
        WHERE rolname = 'niteops_runtime'
    ) THEN
        RAISE EXCEPTION 'Required runtime role is missing';
    END IF;
END
$$;

LOCK TABLE organizations, support_teams, users, tickets IN ACCESS EXCLUSIVE MODE;

-- 1. Relax tickets.team_id NOT NULL and creator same-team constraint while preserving
--    organization boundary and assigned-staff team constraints. Add assignment metadata.

ALTER TABLE tickets
    DROP CONSTRAINT IF EXISTS tickets_creator_team_fk;

ALTER TABLE tickets
    ALTER COLUMN team_id DROP NOT NULL,
    ADD COLUMN assigned_by UUID,
    ADD COLUMN assigned_at TIMESTAMPTZ;

ALTER TABLE tickets
    ADD CONSTRAINT tickets_creator_org_fk
        FOREIGN KEY (organization_id, created_by)
        REFERENCES users (organization_id, id),
    ADD CONSTRAINT tickets_assigned_by_team_fk
        FOREIGN KEY (organization_id, team_id, assigned_by)
        REFERENCES users (organization_id, team_id, id);

-- 2. Backfill existing records safely:
--    * Existing assigned tickets retain their team_id and assigned_to.
--    * Existing unassigned tickets move into the shared queue (team_id = NULL).

ALTER TABLE tickets DISABLE TRIGGER tickets_team_immutable;

UPDATE tickets
SET
    team_id = NULL,
    assigned_by = NULL,
    assigned_at = NULL
WHERE assigned_to IS NULL;

UPDATE tickets
SET
    assigned_at = COALESCE(assigned_at, updated_at, created_at)
WHERE assigned_to IS NOT NULL
  AND assigned_at IS NULL;

ALTER TABLE tickets ENABLE TRIGGER tickets_team_immutable;

-- 3. Enforce invariant: unassigned <=> no owning team; assigned <=> valid owning team.

ALTER TABLE tickets
    ADD CONSTRAINT tickets_shared_queue_ownership_check
        CHECK (
            (
                team_id IS NULL
                AND assigned_to IS NULL
                AND assigned_by IS NULL
                AND assigned_at IS NULL
            )
            OR
            (
                team_id IS NOT NULL
                AND assigned_to IS NOT NULL
            )
        );

CREATE INDEX tickets_org_shared_unassigned_idx
    ON tickets (organization_id, created_at DESC)
    WHERE team_id IS NULL AND assigned_to IS NULL;

-- 4. Allow initial shared-queue team assignment (NULL -> team_id), while keeping
--    ticket organization_id and already-established team_id immutable.

CREATE OR REPLACE FUNCTION prevent_cross_team_ticket_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.organization_id IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'Ticket organization is immutable'
            USING ERRCODE = '23514';
    END IF;

    IF OLD.team_id IS NOT NULL AND NEW.team_id IS DISTINCT FROM OLD.team_id THEN
        RAISE EXCEPTION 'Ticket team ownership is immutable once assigned'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

-- 5. Enforce valid same-team assignment and prohibit partial/mismatched assignment state.

CREATE OR REPLACE FUNCTION validate_ticket_assignment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.assigned_to IS NULL THEN
        IF NEW.team_id IS NOT NULL
           OR NEW.assigned_by IS NOT NULL
           OR NEW.assigned_at IS NOT NULL THEN
            RAISE EXCEPTION
                'Unassigned ticket cannot retain team ownership or assignment metadata'
                USING ERRCODE = '23514';
        END IF;

        RETURN NEW;
    END IF;

    IF NEW.team_id IS NULL THEN
        RAISE EXCEPTION
            'Assigned ticket requires a support team'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM users
        WHERE id = NEW.assigned_to
          AND organization_id = NEW.organization_id
          AND team_id = NEW.team_id
          AND role IN ('administrator', 'team_member')
          AND (
              status = 'active'
              OR (TG_OP = 'UPDATE' AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to)
          )
    ) THEN
        RAISE EXCEPTION
            'Ticket must be assigned to an active member of its owning support team'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

-- 6. Update validate_ticket_actor so Clients can interact with their own tickets
--    regardless of team_id, while staff writes require owning-team membership.

CREATE OR REPLACE FUNCTION validate_ticket_actor(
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
    v_team_id UUID;
    v_ticket_creator UUID;
    v_ticket_assignee UUID;
    v_ticket_team_id UUID;
BEGIN
    SELECT role, organization_id, team_id
    INTO v_role, v_organization_id, v_team_id
    FROM users
    WHERE id = p_actor_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid ticket actor'
            USING ERRCODE = '23503';
    END IF;

    SELECT created_by, assigned_to, team_id
    INTO v_ticket_creator, v_ticket_assignee, v_ticket_team_id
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

    IF v_role = 'client'
       OR (v_role = 'administrator' AND v_ticket_team_id IS NULL AND v_ticket_creator = p_actor_id) THEN
        IF v_ticket_creator IS DISTINCT FROM p_actor_id THEN
            RAISE EXCEPTION 'Client cannot access another client ticket'
                USING ERRCODE = '23514';
        END IF;

        IF p_visibility = 'internal' THEN
            RAISE EXCEPTION 'Internal content is not permitted for unassigned or client actions'
                USING ERRCODE = '23514';
        END IF;

        RETURN;
    END IF;

    IF v_ticket_team_id IS NULL OR v_team_id IS DISTINCT FROM v_ticket_team_id THEN
        RAISE EXCEPTION 'Cross-team ticket activity denied'
            USING ERRCODE = '23514';
    END IF;

    IF v_role = 'team_member' THEN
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

