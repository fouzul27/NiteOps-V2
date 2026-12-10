-- NiteOps V2
-- Migration 022: Multi-Team Support Architecture
--
-- Introduces genuine support_teams within organizations, binds Team Leads
-- ('administrator'), Team Members ('team_member'), Clients ('client') and
-- tickets to a specific team, enforces exactly one active Team Lead per
-- operational team, replaces the one-administrator-per-organization
-- restriction, and enforces cross-team isolation at the database layer.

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

LOCK TABLE organizations, users, tickets IN ACCESS EXCLUSIVE MODE;

-- 1. Migration preflight: detect missing, ambiguous, or invalid Team Leads
--    and any orphaned non-super-admin accounts before modifying constraints.

DO $$
DECLARE
    v_org RECORD;
    v_admin_count INTEGER;
    v_active_admin_count INTEGER;
    v_invalid_users INTEGER;
BEGIN
    SELECT COUNT(*)
    INTO v_invalid_users
    FROM users
    WHERE (role = 'super_admin' AND organization_id IS NOT NULL)
       OR (role <> 'super_admin' AND organization_id IS NULL);

    IF v_invalid_users > 0 THEN
        RAISE EXCEPTION
            'Migration 022 preflight failed: found % user(s) with invalid role/organization association',
            v_invalid_users;
    END IF;

    FOR v_org IN
        SELECT id, name, status
        FROM organizations
        ORDER BY created_at, id
    LOOP
        SELECT
            COUNT(*),
            COUNT(*) FILTER (WHERE status = 'active')
        INTO v_admin_count, v_active_admin_count
        FROM users
        WHERE organization_id = v_org.id
          AND role = 'administrator';

        IF v_admin_count = 0 THEN
            RAISE EXCEPTION
                'Migration 022 preflight failed: organization "%" (%) has no Team Lead (administrator)',
                v_org.name,
                v_org.id;
        END IF;

        IF v_admin_count > 1 THEN
            RAISE EXCEPTION
                'Migration 022 preflight failed: organization "%" (%) has ambiguous Team Leads (%)',
                v_org.name,
                v_org.id,
                v_admin_count;
        END IF;

        IF v_org.status = 'active' AND v_active_admin_count <> 1 THEN
            RAISE EXCEPTION
                'Migration 022 preflight failed: active organization "%" (%) does not have an active Team Lead',
                v_org.name,
                v_org.id;
        END IF;
    END LOOP;
END
$$;

-- 2. Support teams table.

CREATE TABLE support_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id),
    name VARCHAR(150) NOT NULL
        CHECK (LENGTH(TRIM(name)) >= 2),
    description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'suspended')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX support_teams_org_name_unique
    ON support_teams (organization_id, LOWER(TRIM(name)));

CREATE INDEX support_teams_org_status_idx
    ON support_teams (organization_id, status, created_at DESC);

-- 3. Add team_id to users and tickets, and backfill existing organizations
--    into default support teams preserving existing IDs and relationships.

ALTER TABLE users
    ADD COLUMN team_id UUID;

ALTER TABLE tickets
    ADD COLUMN team_id UUID,
    ADD COLUMN resolved_by UUID,
    ADD COLUMN review_status VARCHAR(30),
    ADD COLUMN reviewed_by UUID,
    ADD COLUMN reviewed_at TIMESTAMPTZ,
    ADD COLUMN review_reason TEXT;

DO $$
DECLARE
    v_org RECORD;
    v_team_id UUID;
    v_missing_users INTEGER;
    v_missing_tickets INTEGER;
BEGIN
    FOR v_org IN
        SELECT id, status
        FROM organizations
        ORDER BY created_at, id
    LOOP
        INSERT INTO support_teams (
            organization_id,
            name,
            description,
            status
        )
        VALUES (
            v_org.id,
            'Default Support Team',
            'Default support team backfilled from initial organization administrator',
            v_org.status
        )
        RETURNING id INTO v_team_id;

        UPDATE users
        SET team_id = v_team_id
        WHERE organization_id = v_org.id
          AND role <> 'super_admin';

        UPDATE tickets
        SET team_id = v_team_id
        WHERE organization_id = v_org.id;
    END LOOP;

    SELECT COUNT(*)
    INTO v_missing_users
    FROM users
    WHERE role <> 'super_admin'
      AND team_id IS NULL;

    IF v_missing_users > 0 THEN
        RAISE EXCEPTION
            'Migration 022 backfill failed: % non-super-admin user(s) missing team_id',
            v_missing_users;
    END IF;

    SELECT COUNT(*)
    INTO v_missing_tickets
    FROM tickets
    WHERE team_id IS NULL;

    IF v_missing_tickets > 0 THEN
        RAISE EXCEPTION
            'Migration 022 backfill failed: % ticket(s) missing team_id',
            v_missing_tickets;
    END IF;
END
$$;

-- 4. Replace one-administrator-per-organization with one-Team-Lead-per-team
--    and enforce organization/team consistency on users.

DROP INDEX IF EXISTS one_administrator_per_organization;

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS valid_role_organization;

ALTER TABLE users
    ADD CONSTRAINT valid_role_organization_team
        CHECK (
            (role = 'super_admin' AND organization_id IS NULL AND team_id IS NULL)
            OR
            (
                role IN ('administrator', 'team_member', 'client')
                AND organization_id IS NOT NULL
                AND team_id IS NOT NULL
            )
        ),
    ADD CONSTRAINT users_org_team_id_unique
        UNIQUE (organization_id, team_id, id),
    ADD CONSTRAINT users_team_fk
        FOREIGN KEY (organization_id, team_id)
        REFERENCES support_teams (organization_id, id);

CREATE UNIQUE INDEX one_team_lead_per_team
    ON users (team_id)
    WHERE role = 'administrator';

CREATE INDEX users_org_team_role_status_idx
    ON users (organization_id, team_id, role, status);

CREATE INDEX users_team_idx
    ON users (team_id, status);

-- 5. Enforce organization/team consistency, review metadata, and indexes on tickets.

ALTER TABLE tickets
    ALTER COLUMN team_id SET NOT NULL;

ALTER TABLE tickets
    ADD CONSTRAINT tickets_review_status_check
        CHECK (
            review_status IS NULL
            OR review_status IN ('pending_review', 'approved', 'rework_requested')
        ),
    ADD CONSTRAINT tickets_org_team_id_unique
        UNIQUE (organization_id, team_id, id),
    ADD CONSTRAINT tickets_team_fk
        FOREIGN KEY (organization_id, team_id)
        REFERENCES support_teams (organization_id, id),
    ADD CONSTRAINT tickets_creator_team_fk
        FOREIGN KEY (organization_id, team_id, created_by)
        REFERENCES users (organization_id, team_id, id),
    ADD CONSTRAINT tickets_assignee_team_fk
        FOREIGN KEY (organization_id, team_id, assigned_to)
        REFERENCES users (organization_id, team_id, id),
    ADD CONSTRAINT tickets_resolved_by_team_fk
        FOREIGN KEY (organization_id, team_id, resolved_by)
        REFERENCES users (organization_id, team_id, id),
    ADD CONSTRAINT tickets_reviewed_by_team_fk
        FOREIGN KEY (organization_id, team_id, reviewed_by)
        REFERENCES users (organization_id, team_id, id);

CREATE INDEX tickets_org_team_status_idx
    ON tickets (organization_id, team_id, status, created_at DESC);

CREATE INDEX tickets_org_team_created_idx
    ON tickets (organization_id, team_id, created_at DESC, id DESC);

CREATE INDEX tickets_org_team_assignee_status_idx
    ON tickets (organization_id, team_id, assigned_to, status)
    WHERE assigned_to IS NOT NULL;

CREATE INDEX tickets_team_unassigned_idx
    ON tickets (organization_id, team_id, created_at DESC)
    WHERE assigned_to IS NULL;

CREATE INDEX tickets_org_team_review_idx
    ON tickets (organization_id, team_id, resolved_at DESC)
    WHERE status = 'resolved';

-- 6. Prevent unsupported cross-team transfers on users and tickets.

CREATE OR REPLACE FUNCTION prevent_cross_team_user_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.organization_id IS DISTINCT FROM NEW.organization_id
       OR OLD.team_id IS DISTINCT FROM NEW.team_id THEN
        RAISE EXCEPTION 'Cross-team user transfer is not supported'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER users_team_immutable
    BEFORE UPDATE OF organization_id, team_id
    ON users
    FOR EACH ROW
    EXECUTE FUNCTION prevent_cross_team_user_transfer();

CREATE OR REPLACE FUNCTION prevent_cross_team_ticket_transfer()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.organization_id IS DISTINCT FROM NEW.organization_id
       OR OLD.team_id IS DISTINCT FROM NEW.team_id THEN
        RAISE EXCEPTION 'Ticket team routing is immutable'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER tickets_team_immutable
    BEFORE UPDATE OF organization_id, team_id
    ON tickets
    FOR EACH ROW
    EXECUTE FUNCTION prevent_cross_team_ticket_transfer();

-- 7. Enforce that every operational ('active') support team always has
--    exactly one active designated Team Lead ('administrator').
--    Deferred constraint triggers allow atomic team + initial lead creation
--    inside a transaction while rejecting any commit that leaves an active
--    team without a valid active lead.

CREATE OR REPLACE FUNCTION validate_operational_team_lead()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_team_id UUID;
    v_team RECORD;
    v_active_lead_count INTEGER;
BEGIN
    IF TG_TABLE_NAME = 'support_teams' THEN
        IF NEW.status = 'active' THEN
            SELECT COUNT(*)
            INTO v_active_lead_count
            FROM users u
            WHERE u.team_id = NEW.id
              AND u.organization_id = NEW.organization_id
              AND u.role = 'administrator'
              AND u.status = 'active';

            IF v_active_lead_count <> 1 THEN
                RAISE EXCEPTION
                    'Operational support team must have exactly one active Team Lead'
                    USING ERRCODE = '23514';
            END IF;
        END IF;

        RETURN NULL;
    END IF;

    -- Triggered from users table.
    FOR v_team_id IN
        SELECT DISTINCT candidate_id
        FROM (
            VALUES
                (CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.team_id END),
                (CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.team_id END)
        ) AS candidates(candidate_id)
        WHERE candidate_id IS NOT NULL
    LOOP
        SELECT id, organization_id, status
        INTO v_team
        FROM support_teams
        WHERE id = v_team_id;

        IF FOUND AND v_team.status = 'active' THEN
            SELECT COUNT(*)
            INTO v_active_lead_count
            FROM users u
            WHERE u.team_id = v_team.id
              AND u.organization_id = v_team.organization_id
              AND u.role = 'administrator'
              AND u.status = 'active';

            IF v_active_lead_count <> 1 THEN
                RAISE EXCEPTION
                    'Operational support team must have exactly one active Team Lead'
                    USING ERRCODE = '23514';
            END IF;
        END IF;
    END LOOP;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER support_teams_lead_invariant
    AFTER INSERT OR UPDATE OF status, organization_id
    ON support_teams
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION validate_operational_team_lead();

CREATE CONSTRAINT TRIGGER users_team_lead_invariant
    AFTER INSERT OR UPDATE OF role, status, team_id, organization_id OR DELETE
    ON users
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    EXECUTE FUNCTION validate_operational_team_lead();

-- 8. Enforce same-team ticket assignment and same-team actor checks.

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
              AND team_id = NEW.team_id
              AND role IN ('administrator', 'team_member')
              AND (
                  status = 'active'
                  OR (TG_OP = 'UPDATE' AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to)
              )
        ) THEN
            RAISE EXCEPTION
                'Ticket must be assigned to an active member of its support team'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tickets_assignment_security ON tickets;

CREATE TRIGGER tickets_assignment_security
    BEFORE INSERT OR UPDATE OF assigned_to, organization_id, team_id
    ON tickets
    FOR EACH ROW
    EXECUTE FUNCTION validate_ticket_assignment();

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

    IF v_team_id IS DISTINCT FROM v_ticket_team_id THEN
        RAISE EXCEPTION 'Cross-team ticket activity denied'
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

CREATE OR REPLACE FUNCTION validate_internal_note_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.notification_type = 'ticket_internal_note' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM users u
            JOIN tickets t
              ON t.id = NEW.ticket_id
             AND t.organization_id = NEW.organization_id
            WHERE u.id = NEW.user_id
              AND u.status = 'active'
              AND (
                  u.role = 'super_admin'
                  OR (
                      u.organization_id = NEW.organization_id
                      AND u.team_id = t.team_id
                      AND (
                          u.role = 'administrator'
                          OR (
                              u.role = 'team_member'
                              AND t.assigned_to = u.id
                          )
                      )
                  )
              )
        ) THEN
            RAISE EXCEPTION
                'Internal note notifications require authorized team staff'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- 9. Runtime role permissions and safe table-level hardening.

GRANT SELECT, INSERT, UPDATE, DELETE
ON public.support_teams
TO niteops_runtime;

REVOKE TRUNCATE
ON ALL TABLES IN SCHEMA public
FROM niteops_runtime;

GRANT EXECUTE ON FUNCTION validate_ticket_actor(
    UUID, UUID, UUID, TEXT, BOOLEAN
) TO niteops_runtime;

