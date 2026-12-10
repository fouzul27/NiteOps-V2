import pool from '../config/database.js';
import { hashPassword } from '../utils/password.js';
import { rollbackTransaction } from '../utils/database-transaction.js';
import {
    createTeamSchema,
    listTeamsSchema,
    teamIdParamSchema,
    updateTeamSchema,
    updateTeamStatusSchema,
    teamMembersQuerySchema
} from '../validators/team.validator.js';

const failedTransactionClients = new WeakMap();

function serviceError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

const TEAM_SORT_COLUMNS = Object.freeze({
    name: 'st.name',
    status: 'st.status',
    createdAt: 'st.created_at',
    updatedAt: 'st.updated_at'
});

const MEMBER_SORT_COLUMNS = Object.freeze({
    name: 'u.name',
    username: 'u.username',
    email: 'u.email',
    role: 'u.role',
    status: 'u.status',
    createdAt: 'u.created_at',
    lastLoginAt: 'u.last_login_at'
});

async function resolveTeamReadAccess(db, actorId, requestedTeamId = null) {
    const actorResult = await db.query(`
        SELECT
            u.id,
            u.role,
            u.organization_id,
            u.team_id,
            u.status,
            u.must_change_password,
            o.status AS organization_status,
            st.status AS team_status
        FROM users u
        LEFT JOIN organizations o
            ON o.id = u.organization_id
        LEFT JOIN support_teams st
            ON st.id = u.team_id
           AND st.organization_id = u.organization_id
        WHERE u.id = $1
    `, [actorId]);

    const actor = actorResult.rows[0];

    if (
        !actor ||
        actor.status !== 'active' ||
        actor.must_change_password ||
        !['super_admin', 'administrator'].includes(actor.role)
    ) {
        throw serviceError('ACCESS_DENIED', 'Team access denied');
    }

    if (actor.role === 'super_admin') {
        return { actor, licenseStatus: null, readOnly: false };
    }

    if (!actor.organization_id || !actor.team_id) {
        throw serviceError('ACCESS_DENIED', 'Team membership required');
    }

    if (requestedTeamId && requestedTeamId !== actor.team_id) {
        throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
    }

    if (actor.organization_status !== 'active') {
        throw serviceError('ORGANIZATION_INACTIVE', 'Organization is not active');
    }

    if (actor.team_status !== 'active') {
        throw serviceError('TEAM_INACTIVE', 'Support team is not active');
    }

    const licenseResult = await db.query(`
        SELECT license_status
        FROM organization_license_status
        WHERE organization_id = $1
    `, [actor.organization_id]);

    if (licenseResult.rowCount !== 1) {
        throw serviceError('LICENSE_NOT_FOUND', 'Organization license not found');
    }

    const licenseStatus = licenseResult.rows[0].license_status;

    if (licenseStatus === 'suspended') {
        throw serviceError('LICENSE_SUSPENDED', 'Organization license is suspended');
    }

    if (licenseStatus === 'scheduled') {
        throw serviceError('LICENSE_NOT_ACTIVE', 'Organization license is not yet active');
    }

    if (!['active', 'expiring_soon', 'expired'].includes(licenseStatus)) {
        throw serviceError('LICENSE_ACCESS_DENIED', 'License access denied');
    }

    return {
        actor,
        licenseStatus,
        readOnly: licenseStatus === 'expired'
    };
}

async function assertWritableLicense(db, organizationId) {
    const licenseResult = await db.query(`
        SELECT
            id,
            max_users,
            starts_at,
            expires_at,
            is_suspended
        FROM organization_licenses
        WHERE organization_id = $1
        FOR UPDATE
    `, [organizationId]);

    if (licenseResult.rowCount !== 1) {
        throw serviceError('LICENSE_NOT_FOUND', 'Organization license not found');
    }

    const license = licenseResult.rows[0];

    const state = await db.query(`
        SELECT
            CASE
                WHEN is_suspended THEN 'suspended'
                WHEN clock_timestamp() < starts_at THEN 'scheduled'
                WHEN clock_timestamp() >= expires_at THEN 'expired'
                ELSE 'active'
            END AS status
        FROM organization_licenses
        WHERE id = $1
    `, [license.id]);

    const status = state.rows[0].status;

    if (status === 'suspended') {
        throw serviceError('LICENSE_SUSPENDED', 'Organization license is suspended');
    }

    if (status === 'scheduled') {
        throw serviceError('LICENSE_NOT_ACTIVE', 'Organization license is not yet active');
    }

    if (status === 'expired') {
        throw serviceError('LICENSE_EXPIRED', 'License expired. Read-only access is enabled.');
    }

    return license;
}

export async function createSupportTeam(actorId, input) {
    teamIdParamSchema.parse({ id: actorId });
    const data = createTeamSchema.parse(input);
    const passwordHash = await hashPassword(data.lead.password);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const organizationResult = await db.query(`
            SELECT id, name, status
            FROM organizations
            WHERE id = $1
            FOR UPDATE
        `, [data.organizationId]);

        const actorResult = await db.query(`
            SELECT id, role, status, must_change_password
            FROM users
            WHERE id = $1
            FOR SHARE
        `, [actorId]);

        const actor = actorResult.rows[0];

        if (
            !actor ||
            actor.status !== 'active' ||
            actor.must_change_password ||
            actor.role !== 'super_admin'
        ) {
            throw serviceError('ACCESS_DENIED', 'Only Super Admin can create support teams');
        }

        if (organizationResult.rowCount !== 1) {
            throw serviceError('ORGANIZATION_NOT_FOUND', 'Organization not found');
        }

        const organization = organizationResult.rows[0];

        if (organization.status !== 'active') {
            throw serviceError('ORGANIZATION_INACTIVE', 'Organization is not active');
        }

        const license = await assertWritableLicense(db, organization.id);

        const countResult = await db.query(`
            SELECT COUNT(*)::int AS total
            FROM users
            WHERE organization_id = $1
        `, [organization.id]);

        const existingUsers = countResult.rows[0].total;

        if (license.max_users !== null && existingUsers >= license.max_users) {
            throw serviceError('USER_LIMIT_REACHED', 'Organization user limit has been reached');
        }

        let team;
        try {
            const teamResult = await db.query(`
                INSERT INTO support_teams (
                    organization_id,
                    name,
                    description,
                    status
                )
                VALUES ($1, $2, $3, 'active')
                RETURNING
                    id,
                    organization_id,
                    name,
                    description,
                    status,
                    created_at,
                    updated_at
            `, [
                organization.id,
                data.name,
                data.description ?? null
            ]);
            team = teamResult.rows[0];
        } catch (error) {
            if (error.code === '23505') {
                throw serviceError(
                    'TEAM_ALREADY_EXISTS',
                    'A support team with this name already exists in the organization'
                );
            }
            throw error;
        }

        let lead;
        try {
            const leadResult = await db.query(`
                INSERT INTO users (
                    organization_id,
                    team_id,
                    name,
                    username,
                    email,
                    password_hash,
                    role,
                    status,
                    must_change_password
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    'administrator', 'active', TRUE
                )
                RETURNING
                    id,
                    organization_id,
                    team_id,
                    name,
                    username,
                    email,
                    role,
                    status,
                    must_change_password,
                    created_at,
                    updated_at
            `, [
                organization.id,
                team.id,
                data.lead.name,
                data.lead.username,
                data.lead.email,
                passwordHash
            ]);
            lead = leadResult.rows[0];
        } catch (error) {
            if (error.code === '23505') {
                throw serviceError(
                    'USER_ALREADY_EXISTS',
                    'Username or email already exists'
                );
            }
            throw error;
        }

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                new_values
            )
            VALUES (
                $1,
                $2,
                'team_created',
                'support_team',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organization.id,
            actorId,
            team.id,
            JSON.stringify({ team, lead })
        ]);

        await db.query('COMMIT');

        return {
            team,
            lead,
            capacity: {
                maxUsers: license.max_users,
                usedUsers: existingUsers + 1,
                availableSlots:
                    license.max_users === null
                        ? null
                        : license.max_users - existingUsers - 1
            }
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function listSupportTeams(actorId, input = {}) {
    teamIdParamSchema.parse({ id: actorId });
    const filters = listTeamsSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        const scope = await resolveTeamReadAccess(db, actorId);
        const { actor } = scope;

        if (
            actor.role === 'administrator' &&
            filters.organizationId &&
            filters.organizationId !== actor.organization_id
        ) {
            throw serviceError('ORGANIZATION_ACCESS_DENIED', 'Access to this organization is denied');
        }

        const values = [];
        const conditions = [];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }

        if (actor.role === 'administrator') {
            conditions.push(`st.id = ${parameter(actor.team_id)}::uuid`);
            conditions.push(`st.organization_id = ${parameter(actor.organization_id)}::uuid`);
        } else if (filters.organizationId) {
            conditions.push(`st.organization_id = ${parameter(filters.organizationId)}::uuid`);
        }

        if (filters.status !== 'all') {
            conditions.push(`st.status = ${parameter(filters.status)}`);
        }

        if (filters.search) {
            const search = parameter(filters.search.toLowerCase());
            conditions.push(`(
                STRPOS(LOWER(st.name), ${search}) > 0
                OR STRPOS(LOWER(o.name), ${search}) > 0
                OR STRPOS(LOWER(COALESCE(lead.name, '')), ${search}) > 0
                OR STRPOS(LOWER(COALESCE(lead.username, '')), ${search}) > 0
            )`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

        const baseFrom = `
            FROM support_teams st
            JOIN organizations o
                ON o.id = st.organization_id
            LEFT JOIN users lead
                ON lead.team_id = st.id
               AND lead.organization_id = st.organization_id
               AND lead.role = 'administrator'
        `;

        const countResult = await db.query(`
            SELECT COUNT(*)::int AS total
            ${baseFrom}
            ${where}
        `, values);

        const total = countResult.rows[0].total;
        const sortColumn = TEAM_SORT_COLUMNS[filters.sortBy];
        const sortDirection = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';
        const offset = (filters.page - 1) * filters.limit;

        const limitParam = parameter(filters.limit);
        const offsetParam = parameter(offset);

        const result = await db.query(`
            SELECT
                st.id,
                st.organization_id,
                o.name AS organization_name,
                o.code AS organization_code,
                o.status AS organization_status,
                st.name,
                st.description,
                st.status,
                st.created_at,
                st.updated_at,

                lead.id AS lead_id,
                lead.name AS lead_name,
                lead.username AS lead_username,
                lead.email AS lead_email,
                lead.status AS lead_status,

                (
                    SELECT COUNT(*)::int
                    FROM users m
                    WHERE m.team_id = st.id
                      AND m.organization_id = st.organization_id
                      AND m.role = 'team_member'
                ) AS member_count,

                (
                    SELECT COUNT(*)::int
                    FROM users m
                    WHERE m.team_id = st.id
                      AND m.organization_id = st.organization_id
                      AND m.role = 'team_member'
                      AND m.status = 'active'
                ) AS active_member_count,

                (
                    SELECT COUNT(*)::int
                    FROM users c
                    WHERE c.team_id = st.id
                      AND c.organization_id = st.organization_id
                      AND c.role = 'client'
                ) AS client_count,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.team_id = st.id
                      AND t.organization_id = st.organization_id
                      AND t.status NOT IN ('resolved', 'closed')
                ) AS open_ticket_count
            ${baseFrom}
            ${where}
            ORDER BY ${sortColumn} ${sortDirection}, st.id ${sortDirection}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        `, values);

        await db.query('COMMIT');

        return {
            teams: result.rows,
            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages: Math.ceil(total / filters.limit),
                hasNextPage: filters.page * filters.limit < total,
                hasPreviousPage: filters.page > 1
            }
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function getSupportTeamDetails(actorId, teamId) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });

    const db = await pool.connect();

    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        await resolveTeamReadAccess(db, actorId, teamId);

        const result = await db.query(`
            SELECT
                st.id,
                st.organization_id,
                o.name AS organization_name,
                o.code AS organization_code,
                o.status AS organization_status,
                st.name,
                st.description,
                st.status,
                st.created_at,
                st.updated_at,

                lead.id AS lead_id,
                lead.name AS lead_name,
                lead.username AS lead_username,
                lead.email AS lead_email,
                lead.status AS lead_status,
                lead.last_login_at AS lead_last_login,

                (
                    SELECT COUNT(*)::int
                    FROM users m
                    WHERE m.team_id = st.id
                      AND m.organization_id = st.organization_id
                      AND m.role = 'team_member'
                ) AS total_members,

                (
                    SELECT COUNT(*)::int
                    FROM users m
                    WHERE m.team_id = st.id
                      AND m.organization_id = st.organization_id
                      AND m.role = 'team_member'
                      AND m.status = 'active'
                ) AS active_members,

                (
                    SELECT COUNT(*)::int
                    FROM users c
                    WHERE c.team_id = st.id
                      AND c.organization_id = st.organization_id
                      AND c.role = 'client'
                ) AS total_clients,

                (
                    SELECT COUNT(*)::int
                    FROM users c
                    WHERE c.team_id = st.id
                      AND c.organization_id = st.organization_id
                      AND c.role = 'client'
                      AND c.status = 'active'
                ) AS active_clients,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.team_id = st.id
                      AND t.organization_id = st.organization_id
                ) AS total_tickets,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.team_id = st.id
                      AND t.organization_id = st.organization_id
                      AND t.status NOT IN ('resolved', 'closed')
                ) AS open_tickets,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.team_id = st.id
                      AND t.organization_id = st.organization_id
                      AND t.assigned_to IS NULL
                      AND t.status NOT IN ('resolved', 'closed')
                ) AS unassigned_tickets,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.team_id = st.id
                      AND t.organization_id = st.organization_id
                      AND t.status = 'resolved'
                ) AS pending_review_tickets
            FROM support_teams st
            JOIN organizations o
                ON o.id = st.organization_id
            LEFT JOIN users lead
                ON lead.team_id = st.id
               AND lead.organization_id = st.organization_id
               AND lead.role = 'administrator'
            WHERE st.id = $1
        `, [teamId]);

        if (result.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        await db.query('COMMIT');

        return result.rows[0];
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function updateSupportTeam(actorId, teamId, input) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });
    const data = updateTeamSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const teamLookup = await db.query(`
            SELECT id, organization_id
            FROM support_teams
            WHERE id = $1
        `, [teamId]);

        if (teamLookup.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const organizationId = teamLookup.rows[0].organization_id;

        const orgResult = await db.query(`
            SELECT id, status
            FROM organizations
            WHERE id = $1
            FOR UPDATE
        `, [organizationId]);

        const actorResult = await db.query(`
            SELECT id, role, organization_id, team_id, status, must_change_password
            FROM users
            WHERE id = $1
            FOR SHARE
        `, [actorId]);

        const actor = actorResult.rows[0];

        if (
            !actor ||
            actor.status !== 'active' ||
            actor.must_change_password ||
            !['super_admin', 'administrator'].includes(actor.role)
        ) {
            throw serviceError('ACCESS_DENIED', 'Support team update denied');
        }

        if (
            actor.role === 'administrator' &&
            (actor.organization_id !== organizationId || actor.team_id !== teamId)
        ) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        if (orgResult.rowCount !== 1 || orgResult.rows[0].status !== 'active') {
            throw serviceError('ORGANIZATION_INACTIVE', 'Organization is not active');
        }

        if (actor.role !== 'super_admin') {
            await assertWritableLicense(db, organizationId);
        }

        const existingResult = await db.query(`
            SELECT id, organization_id, name, description, status, created_at, updated_at
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
            FOR UPDATE
        `, [teamId, organizationId]);

        if (existingResult.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const previous = existingResult.rows[0];

        if (actor.role === 'administrator' && previous.status !== 'active') {
            throw serviceError('TEAM_INACTIVE', 'Support team is not active');
        }

        const changes = Object.entries(data).filter(
            ([field, value]) => previous[field] !== value
        );

        if (changes.length === 0) {
            await db.query('COMMIT');
            return {
                team: previous,
                changed: false,
                changedFields: []
            };
        }

        const values = [teamId, organizationId];
        const assignments = changes.map(([field, value]) => {
            values.push(value);
            return `${field} = $${values.length}`;
        });

        let updated;
        try {
            const updateResult = await db.query(`
                UPDATE support_teams
                SET ${assignments.join(', ')},
                    updated_at = NOW()
                WHERE id = $1
                  AND organization_id = $2
                RETURNING
                    id,
                    organization_id,
                    name,
                    description,
                    status,
                    created_at,
                    updated_at
            `, values);
            updated = updateResult.rows[0];
        } catch (error) {
            if (error.code === '23505') {
                throw serviceError(
                    'TEAM_ALREADY_EXISTS',
                    'A support team with this name already exists in the organization'
                );
            }
            throw error;
        }

        const previousValues = {};
        const newValues = {};
        for (const [field] of changes) {
            previousValues[field] = previous[field];
            newValues[field] = updated[field];
        }

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                previous_values,
                new_values
            )
            VALUES (
                $1,
                $2,
                'team_updated',
                'support_team',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            actorId,
            teamId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);

        await db.query('COMMIT');

        return {
            team: updated,
            changed: true,
            changedFields: changes.map(([field]) => field)
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function updateSupportTeamStatus(actorId, teamId, input) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });
    const data = updateTeamStatusSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const actorResult = await db.query(`
            SELECT id, role, status, must_change_password
            FROM users
            WHERE id = $1
            FOR SHARE
        `, [actorId]);

        const actor = actorResult.rows[0];

        if (
            !actor ||
            actor.status !== 'active' ||
            actor.must_change_password ||
            actor.role !== 'super_admin'
        ) {
            throw serviceError('ACCESS_DENIED', 'Only Super Admin can manage team status');
        }

        const teamLookup = await db.query(`
            SELECT id, organization_id
            FROM support_teams
            WHERE id = $1
        `, [teamId]);

        if (teamLookup.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const organizationId = teamLookup.rows[0].organization_id;

        const orgResult = await db.query(`
            SELECT id, status
            FROM organizations
            WHERE id = $1
            FOR UPDATE
        `, [organizationId]);

        const existingResult = await db.query(`
            SELECT id, organization_id, name, description, status, created_at, updated_at
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
            FOR UPDATE
        `, [teamId, organizationId]);

        if (existingResult.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const previous = existingResult.rows[0];

        if (previous.status === data.status) {
            await db.query('COMMIT');
            return {
                team: previous,
                changed: false,
                revokedSessions: 0
            };
        }

        if (data.status === 'active') {
            if (orgResult.rowCount !== 1 || orgResult.rows[0].status !== 'active') {
                throw serviceError(
                    'ORGANIZATION_INACTIVE',
                    'Cannot activate a team inside an inactive organization'
                );
            }

            const activeLead = await db.query(`
                SELECT id
                FROM users
                WHERE organization_id = $1
                  AND team_id = $2
                  AND role = 'administrator'
                  AND status = 'active'
                FOR SHARE
            `, [organizationId, teamId]);

            if (activeLead.rowCount !== 1) {
                throw serviceError(
                    'TEAM_LEAD_REQUIRED',
                    'Cannot activate team without an active Team Lead'
                );
            }
        } else {
            const activeTickets = await db.query(`
                SELECT COUNT(*)::int AS total
                FROM tickets
                WHERE organization_id = $1
                  AND team_id = $2
                  AND status <> 'closed'
            `, [organizationId, teamId]);

            if (activeTickets.rows[0].total > 0) {
                throw serviceError(
                    'TEAM_HAS_ACTIVE_TICKETS',
                    'Cannot deactivate or suspend a support team with non-closed tickets'
                );
            }
        }

        const updatedResult = await db.query(`
            UPDATE support_teams
            SET status = $3,
                updated_at = NOW()
            WHERE id = $1
              AND organization_id = $2
            RETURNING
                id,
                organization_id,
                name,
                description,
                status,
                created_at,
                updated_at
        `, [teamId, organizationId, data.status]);

        const updated = updatedResult.rows[0];
        let revokedSessions = 0;

        if (data.status !== 'active') {
            const revoked = await db.query(`
                UPDATE sessions s
                SET revoked_at = NOW()
                FROM users u
                WHERE s.user_id = u.id
                  AND u.organization_id = $1
                  AND u.team_id = $2
                  AND s.revoked_at IS NULL
            `, [organizationId, teamId]);

            revokedSessions = revoked.rowCount;
        }

        const actions = {
            active: 'team_activated',
            inactive: 'team_deactivated',
            suspended: 'team_suspended'
        };

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                previous_values,
                new_values,
                metadata
            )
            VALUES (
                $1,
                $2,
                $3,
                'support_team',
                $4,
                'success',
                $5::jsonb,
                $6::jsonb,
                $7::jsonb
            )
        `, [
            organizationId,
            actorId,
            actions[data.status],
            teamId,
            JSON.stringify({ status: previous.status }),
            JSON.stringify({ status: updated.status }),
            JSON.stringify({ reason: data.reason, revokedSessions })
        ]);

        await db.query('COMMIT');

        return {
            team: updated,
            changed: true,
            revokedSessions
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function listSupportTeamMembers(actorId, teamId, input = {}) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });
    const filters = teamMembersQuerySchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        await resolveTeamReadAccess(db, actorId, teamId);

        const teamResult = await db.query(`
            SELECT id, organization_id, name, status
            FROM support_teams
            WHERE id = $1
        `, [teamId]);

        if (teamResult.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const team = teamResult.rows[0];
        const values = [team.organization_id, team.id];
        const conditions = [
            'u.organization_id = $1',
            'u.team_id = $2'
        ];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }

        if (filters.role !== 'all') {
            conditions.push(`u.role = ${parameter(filters.role)}`);
        }

        if (filters.status !== 'all') {
            conditions.push(`u.status = ${parameter(filters.status)}`);
        }

        if (filters.search) {
            const search = parameter(filters.search.toLowerCase());
            conditions.push(`(
                STRPOS(LOWER(u.name), ${search}) > 0
                OR STRPOS(LOWER(u.username), ${search}) > 0
                OR STRPOS(LOWER(u.email), ${search}) > 0
            )`);
        }

        const where = `WHERE ${conditions.join(' AND ')}`;

        const countResult = await db.query(`
            SELECT COUNT(*)::int AS total
            FROM users u
            ${where}
        `, values);

        const total = countResult.rows[0].total;
        const sortColumn = MEMBER_SORT_COLUMNS[filters.sortBy];
        const sortDirection = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';
        const offset = (filters.page - 1) * filters.limit;

        const limitParam = parameter(filters.limit);
        const offsetParam = parameter(offset);

        const result = await db.query(`
            SELECT
                u.id,
                u.organization_id,
                u.team_id,
                u.name,
                u.username,
                u.email,
                u.role,
                u.status,
                u.must_change_password,
                u.last_login_at,
                u.created_at,
                u.updated_at,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.organization_id = u.organization_id
                      AND t.team_id = u.team_id
                      AND t.assigned_to = u.id
                      AND t.status NOT IN ('resolved', 'closed')
                ) AS active_assigned_tickets,

                (
                    SELECT COUNT(*)::int
                    FROM tickets t
                    WHERE t.organization_id = u.organization_id
                      AND t.team_id = u.team_id
                      AND t.assigned_to = u.id
                      AND t.status IN ('resolved', 'closed')
                ) AS completed_tickets
            FROM users u
            ${where}
            ORDER BY ${sortColumn} ${sortDirection} NULLS LAST, u.id ${sortDirection}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        `, values);

        await db.query('COMMIT');

        return {
            team,
            members: result.rows,
            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages: Math.ceil(total / filters.limit),
                hasNextPage: filters.page * filters.limit < total,
                hasPreviousPage: filters.page > 1
            }
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function getTeamAssignmentCandidates(actorId, teamId) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });

    const db = await pool.connect();

    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        await resolveTeamReadAccess(db, actorId, teamId);

        const teamResult = await db.query(`
            SELECT id, organization_id, name, status
            FROM support_teams
            WHERE id = $1
        `, [teamId]);

        if (teamResult.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const team = teamResult.rows[0];

        const result = await db.query(`
            SELECT
                u.id,
                u.organization_id,
                u.team_id,
                u.name,
                u.username,
                u.email,
                u.role,
                u.status,
                COUNT(t.id) FILTER (
                    WHERE t.status NOT IN ('resolved', 'closed')
                )::int AS active_assigned_tickets
            FROM users u
            LEFT JOIN tickets t
                ON t.assigned_to = u.id
               AND t.organization_id = u.organization_id
               AND t.team_id = u.team_id
            WHERE u.organization_id = $1
              AND u.team_id = $2
              AND u.role IN ('administrator', 'team_member')
              AND u.status = 'active'
            GROUP BY u.id
            ORDER BY
                (u.role = 'administrator') DESC,
                LOWER(u.name),
                u.id
        `, [team.organization_id, team.id]);

        await db.query('COMMIT');

        return {
            team,
            candidates: result.rows
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function getSupportTeamWorkload(actorId, teamId) {
    teamIdParamSchema.parse({ id: actorId });
    teamIdParamSchema.parse({ id: teamId });

    const db = await pool.connect();

    try {
        await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        await resolveTeamReadAccess(db, actorId, teamId);

        const teamResult = await db.query(`
            SELECT id, organization_id, name, status
            FROM support_teams
            WHERE id = $1
        `, [teamId]);

        if (teamResult.rowCount !== 1) {
            throw serviceError('TEAM_NOT_FOUND', 'Support team not found');
        }

        const team = teamResult.rows[0];

        const memberResult = await db.query(`
            SELECT
                u.id,
                u.name,
                u.username,
                u.role,
                u.status,
                COUNT(t.id) FILTER (
                    WHERE t.status NOT IN ('resolved', 'closed')
                )::int AS open,
                COUNT(t.id) FILTER (
                    WHERE t.status = 'assigned'
                )::int AS assigned,
                COUNT(t.id) FILTER (
                    WHERE t.status = 'in_progress'
                )::int AS in_progress,
                COUNT(t.id) FILTER (
                    WHERE t.status = 'resolving'
                )::int AS resolving,
                COUNT(t.id) FILTER (
                    WHERE t.status IN ('waiting_client', 'waiting_internal')
                )::int AS waiting,
                COUNT(t.id) FILTER (
                    WHERE t.status = 'reopened'
                )::int AS reopened,
                COUNT(t.id) FILTER (
                    WHERE t.status = 'resolved'
                )::int AS pending_review,
                COUNT(t.id) FILTER (
                    WHERE t.status IN ('resolved', 'closed')
                )::int AS completed,
                MAX(t.updated_at) AS last_activity_at
            FROM users u
            LEFT JOIN tickets t
                ON t.assigned_to = u.id
               AND t.organization_id = u.organization_id
               AND t.team_id = u.team_id
            WHERE u.organization_id = $1
              AND u.team_id = $2
              AND u.role IN ('administrator', 'team_member')
            GROUP BY u.id
            ORDER BY
                (u.role = 'administrator') DESC,
                LOWER(u.name),
                u.id
        `, [team.organization_id, team.id]);

        const queueSummary = await db.query(`
            SELECT
                COUNT(*) FILTER (
                    WHERE assigned_to IS NULL
                      AND status NOT IN ('resolved', 'closed')
                )::int AS unassigned,
                COUNT(*) FILTER (
                    WHERE status = 'resolved'
                )::int AS pending_review,
                COUNT(*) FILTER (
                    WHERE status = 'reopened'
                )::int AS reopened
            FROM tickets
            WHERE organization_id = $1
              AND team_id = $2
        `, [team.organization_id, team.id]);

        await db.query('COMMIT');

        const totals = queueSummary.rows[0];

        return {
            team,
            unassigned: totals.unassigned,
            pendingReview: totals.pending_review,
            reopened: totals.reopened,
            members: memberResult.rows.map(row => ({
                id: row.id,
                name: row.name,
                username: row.username,
                role: row.role,
                status: row.status,
                lastActivityAt: row.last_activity_at,
                open: row.open,
                assigned: row.assigned,
                inProgress: row.in_progress,
                resolving: row.resolving,
                waiting: row.waiting,
                reopened: row.reopened,
                pendingReview: row.pending_review,
                completed: row.completed
            }))
        };
    } catch (error) {
        const rollback = await rollbackTransaction(db, error);
        if (rollback.releaseError) {
            failedTransactionClients.set(db, rollback.releaseError);
        }
        throw rollback.error;
    } finally {
        db.release(failedTransactionClients.get(db));
    }
}

export async function getTeamOrganizationId(teamId) {
    teamIdParamSchema.parse({ id: teamId });

    const result = await pool.query(`
        SELECT organization_id
        FROM support_teams
        WHERE id = $1
    `, [teamId]);

    return result.rows[0]?.organization_id ?? null;
}

