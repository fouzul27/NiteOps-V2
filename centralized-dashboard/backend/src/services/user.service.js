import { rollbackTransaction } from '../utils/database-transaction.js';
const failedTransactionClients = new WeakMap();

import pool from '../config/database.js';
import { hashPassword } from '../utils/password.js';
import { isKnownRole } from '../utils/roles.js';
import { createNotification } from './notification.service.js';

import {
    createClientSchema,
    createTeamMemberSchema,
    userOrganizationSchema,
    userIdSchema
} from '../validators/user.validator.js';

function serviceError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

// Accounts a Team Lead may create inside their own organization.
const CREATABLE_ROLES = Object.freeze({
    client: 'client_created',
    team_member: 'team_member_created'
});

export async function createClient(
    actorId,
    organizationId,
    input,
    role = 'client',
    targetTeamId = null
) {
    if (!Object.hasOwn(CREATABLE_ROLES, role)) {
        throw serviceError(
            'ACCESS_DENIED',
            'This account type cannot be created'
        );
    }

    userIdSchema.parse({id: actorId});

    userOrganizationSchema.parse({
        organizationId
    });

    if (targetTeamId !== null) {
        userIdSchema.parse({ id: targetTeamId });
    }

    const data = role === 'team_member'
        ? createTeamMemberSchema.parse(input)
        : createClientSchema.parse(input);

    const requestedTeamId = targetTeamId ?? data.teamId ?? null;

    const passwordHash = await hashPassword(
        data.password
    );

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        // Lock organization before checking capacity.

        const organizationResult = await db.query(`
            SELECT id, name, status
            FROM organizations
            WHERE id = $1
            FOR UPDATE
        `, [organizationId]);

        // Verify the actor from the database.

        const actorResult = await db.query(`
            SELECT
                id,
                role,
                organization_id,
                team_id,
                status,
                must_change_password
            FROM users
            WHERE id = $1
            FOR SHARE
        `, [actorId]);

        const actor = actorResult.rows[0];

        const allowedActor =
            actor &&
            actor.status === 'active' &&
            !actor.must_change_password &&
            (
                actor.role === 'administrator' ||
                (role === 'team_member' && actor.role === 'super_admin')
            );

        if (!allowedActor) {
            throw serviceError(
                'ACCESS_DENIED',
                role === 'team_member'
                    ? 'Team member creation is not permitted'
                    : 'Client creation is not permitted'
            );
        }

        if (
            actor.role === 'administrator' &&
            actor.organization_id !== organizationId
        ) {
            throw serviceError(
                'ORGANIZATION_ACCESS_DENIED',
                'Access to this organization is denied'
            );
        }

        let resolvedTeamId;

        if (actor.role === 'administrator') {
            if (!actor.team_id) {
                throw serviceError(
                    'ACCESS_DENIED',
                    'Team membership is required'
                );
            }

            if (requestedTeamId && requestedTeamId !== actor.team_id) {
                throw serviceError(
                    'TEAM_ACCESS_DENIED',
                    'Access to this support team is denied'
                );
            }

            resolvedTeamId = actor.team_id;
        } else {
            if (!requestedTeamId) {
                throw serviceError(
                    'TEAM_REQUIRED',
                    'A target support team ID is required'
                );
            }

            resolvedTeamId = requestedTeamId;
        }

        if (organizationResult.rowCount !== 1) {
            throw serviceError(
                'ORGANIZATION_NOT_FOUND',
                'Organization not found'
            );
        }

        const organization =
            organizationResult.rows[0];

        if (organization.status !== 'active') {
            throw serviceError(
                'ORGANIZATION_INACTIVE',
                'Organization is not active'
            );
        }

        const teamResult = await db.query(`
            SELECT id, status
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
            FOR SHARE
        `, [resolvedTeamId, organizationId]);

        if (teamResult.rowCount !== 1) {
            throw serviceError(
                'TEAM_NOT_FOUND',
                'Support team not found'
            );
        }

        if (teamResult.rows[0].status !== 'active') {
            throw serviceError(
                'TEAM_INACTIVE',
                'Support team is not active'
            );
        }

        // Lock the license to serialize capacity checks.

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
            throw serviceError(
                'LICENSE_NOT_FOUND',
                'Organization license not found'
            );
        }

        const license = licenseResult.rows[0];

        const licenseState = await db.query(`
            SELECT
                CASE
                    WHEN is_suspended
                        THEN 'suspended'
                    WHEN clock_timestamp() < starts_at
                        THEN 'scheduled'
                    WHEN clock_timestamp() >= expires_at
                        THEN 'expired'
                    ELSE 'active'
                END AS status
            FROM organization_licenses
            WHERE id = $1
        `, [license.id]);

        const status = licenseState.rows[0].status;

        if (status === 'suspended') {
            throw serviceError(
                'LICENSE_SUSPENDED',
                'Organization license is suspended'
            );
        }

        if (status === 'scheduled') {
            throw serviceError(
                'LICENSE_NOT_ACTIVE',
                'Organization license is not yet active'
            );
        }

        if (status === 'expired') {
            throw serviceError(
                'LICENSE_EXPIRED',
                'License expired. Read-only access is enabled.'
            );
        }

        // Count every existing organization account.

        const countResult = await db.query(`
            SELECT COUNT(*)::int AS total
            FROM users
            WHERE organization_id = $1
        `, [organizationId]);

        const existingUsers =
            countResult.rows[0].total;

        if (
            license.max_users !== null &&
            existingUsers >= license.max_users
        ) {
            throw serviceError(
                'USER_LIMIT_REACHED',
                'Organization user limit has been reached'
            );
        }

        // Role and status are controlled by the backend.

        const result = await db.query(`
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
                $7,
                'active',
                TRUE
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
            organizationId,
            resolvedTeamId,
            data.name,
            data.username,
            data.email,
            passwordHash,
            role
        ]);

        const user = result.rows[0];

        // Audit records must never contain passwords.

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
                $5,
                'user',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organizationId,
            actorId,
            user.id,
            JSON.stringify(user),
            CREATABLE_ROLES[role]
        ]);

        await db.query('COMMIT');

        return {
            user,
            capacity: {
                maxUsers: license.max_users,
                usedUsers: existingUsers + 1,
                availableSlots:
                    license.max_users === null
                        ? null
                        : license.max_users -
                            existingUsers - 1
            }
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }


        if (error.code === '23505') {
            throw serviceError(
                'USER_ALREADY_EXISTS',
                'Username or email already exists'
            );
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}

import {
    userListSchema
} from '../validators/user.validator.js';

const USER_SORT_COLUMNS = Object.freeze({
    name: 'u.name',
    username: 'u.username',
    email: 'u.email',
    role: 'u.role',
    status: 'u.status',
    createdAt: 'u.created_at',
    lastLoginAt: 'u.last_login_at'
});

export async function listUsers(
    actorId,
    input = {},
    organizationId = null
) {
    userIdSchema.parse({id: actorId});

    const filters = userListSchema.parse(input);

    if (organizationId !== null) {
        userOrganizationSchema.parse({
            organizationId
        });
    }

    const db = await pool.connect();

    try {
        await db.query(`
            BEGIN ISOLATION LEVEL
            REPEATABLE READ READ ONLY
        `);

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
            !['super_admin', 'administrator']
                .includes(actor.role)
        ) {
            throw serviceError(
                'ACCESS_DENIED',
                'User directory access is not permitted'
            );
        }

        let targetOrganization = organizationId;
        let targetTeam = filters.teamId ?? null;

        if (actor.role === 'administrator') {

            if (
                organizationId !== null &&
                organizationId !== actor.organization_id
            ) {
                throw serviceError(
                    'ORGANIZATION_ACCESS_DENIED',
                    'Access to this organization is denied'
                );
            }

            if (
                filters.teamId &&
                filters.teamId !== actor.team_id
            ) {
                throw serviceError(
                    'TEAM_ACCESS_DENIED',
                    'Access to this support team is denied'
                );
            }

            if (
                actor.organization_status !== 'active'
            ) {
                throw serviceError(
                    'ORGANIZATION_INACTIVE',
                    'Organization is not active'
                );
            }

            if (
                !actor.team_id ||
                actor.team_status !== 'active'
            ) {
                throw serviceError(
                    'TEAM_INACTIVE',
                    'Support team is not active'
                );
            }

            targetOrganization =
                actor.organization_id;
            targetTeam =
                actor.team_id;

            const licenseResult = await db.query(`
                SELECT license_status
                FROM organization_license_status
                WHERE organization_id = $1
            `, [targetOrganization]);

            if (licenseResult.rowCount !== 1) {
                throw serviceError(
                    'LICENSE_NOT_FOUND',
                    'Organization license not found'
                );
            }

            const licenseStatus =
                licenseResult.rows[0].license_status;

            if (licenseStatus === 'suspended') {
                throw serviceError(
                    'LICENSE_SUSPENDED',
                    'Organization license is suspended'
                );
            }

            if (licenseStatus === 'scheduled') {
                throw serviceError(
                    'LICENSE_NOT_ACTIVE',
                    'Organization license is not yet active'
                );
            }

            if (
                ![
                    'active',
                    'expiring_soon',
                    'expired'
                ].includes(licenseStatus)
            ) {
                throw serviceError(
                    'LICENSE_ACCESS_DENIED',
                    'License access denied'
                );
            }
        }

        const values = [];
        const conditions = [];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }

        if (targetOrganization !== null) {
            conditions.push(
                `u.organization_id = ${
                    parameter(targetOrganization)
                }::uuid`
            );
        }

        if (targetTeam !== null) {
            conditions.push(
                `u.team_id = ${
                    parameter(targetTeam)
                }::uuid`
            );
        }

        if (filters.role !== 'all') {
            conditions.push(
                `u.role = ${parameter(filters.role)}`
            );
        }

        if (filters.status !== 'all') {
            conditions.push(
                `u.status = ${parameter(filters.status)}`
            );
        }

        if (filters.search) {
            const search = parameter(
                filters.search.toLowerCase()
            );

            conditions.push(`
                (
                    STRPOS(LOWER(u.name), ${search}) > 0
                    OR STRPOS(LOWER(u.username), ${search}) > 0
                    OR STRPOS(LOWER(u.email), ${search}) > 0
                )
            `);
        }

        const where = conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : '';

        const countResult = await db.query(`
            SELECT COUNT(*)::int AS total
            FROM users u
            ${where}
        `, values);

        const total = countResult.rows[0].total;

        const sortColumn =
            USER_SORT_COLUMNS[filters.sortBy];

        const sortDirection =
            filters.sortOrder === 'asc'
                ? 'ASC'
                : 'DESC';

        const offset =
            (filters.page - 1) * filters.limit;

        const limitParameter =
            parameter(filters.limit);

        const offsetParameter =
            parameter(offset);

        const result = await db.query(`
            SELECT
                u.id,
                u.organization_id,
                o.name AS organization_name,
                o.code AS organization_code,
                u.team_id,
                st.name AS team_name,
                u.name,
                u.username,
                u.email,
                u.role,
                u.status,
                u.must_change_password,
                u.last_login_at,
                u.created_at,
                u.updated_at
            FROM users u
            LEFT JOIN organizations o
                ON o.id = u.organization_id
            LEFT JOIN support_teams st
                ON st.id = u.team_id
               AND st.organization_id = u.organization_id
            ${where}
            ORDER BY
                ${sortColumn} ${sortDirection} NULLS LAST,
                u.id ${sortDirection}
            LIMIT ${limitParameter}
            OFFSET ${offsetParameter}
        `, values);

        await db.query('COMMIT');

        return {
            users: result.rows,
            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages: Math.ceil(
                    total / filters.limit
                ),
                hasNextPage:
                    filters.page * filters.limit < total,
                hasPreviousPage:
                    filters.page > 1
            }
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}

const USER_PUBLIC_COLUMNS = `
    u.id,
    u.organization_id,
    o.name AS organization_name,
    o.code AS organization_code,
    u.team_id,
    st.name AS team_name,
    u.name,
    u.username,
    u.email,
    u.role,
    u.status,
    u.must_change_password,
    u.last_login_at,
    u.created_at,
    u.updated_at
`;

export async function getUserDetails(actorId, userId) {
    userIdSchema.parse({id: actorId});
    userIdSchema.parse({id: userId});

    const db = await pool.connect();

    try {
        await db.query(`
            BEGIN ISOLATION LEVEL
            REPEATABLE READ READ ONLY
        `);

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
            !isKnownRole(actor.role)
        ) {
            throw serviceError(
                'ACCESS_DENIED',
                'User details access is not permitted'
            );
        }

        // Clients and team members see only their own profile.

        if (
            ['client', 'team_member'].includes(actor.role) &&
            actor.id !== userId
        ) {
            throw serviceError(
                'ACCESS_DENIED',
                'You can only access your own profile'
            );
        }

        if (actor.role !== 'super_admin') {
            if (
                actor.organization_status !== 'active'
            ) {
                throw serviceError(
                    'ORGANIZATION_INACTIVE',
                    'Organization is not active'
                );
            }

            if (
                !actor.team_id ||
                actor.team_status !== 'active'
            ) {
                throw serviceError(
                    'TEAM_INACTIVE',
                    'Support team is not active'
                );
            }

            const licenseResult = await db.query(`
                SELECT license_status
                FROM organization_license_status
                WHERE organization_id = $1
            `, [actor.organization_id]);

            if (licenseResult.rowCount !== 1) {
                throw serviceError(
                    'LICENSE_NOT_FOUND',
                    'Organization license not found'
                );
            }

            const status =
                licenseResult.rows[0].license_status;

            if (status === 'suspended') {
                throw serviceError(
                    'LICENSE_SUSPENDED',
                    'Organization license is suspended'
                );
            }

            if (status === 'scheduled') {
                throw serviceError(
                    'LICENSE_NOT_ACTIVE',
                    'Organization license is not yet active'
                );
            }

            if (![
                'active',
                'expiring_soon',
                'expired'
            ].includes(status)) {
                throw serviceError(
                    'LICENSE_ACCESS_DENIED',
                    'License access denied'
                );
            }
        }

        const values = [userId];

        let scope = '';

        if (actor.role !== 'super_admin') {
            values.push(actor.organization_id);

            scope = 'AND u.organization_id = $2';

            if (actor.role === 'administrator') {
                values.push(actor.team_id);
                scope += ' AND u.team_id = $3';
            }
        }

        const result = await db.query(`
            SELECT ${USER_PUBLIC_COLUMNS}
            FROM users u
            LEFT JOIN organizations o
                ON o.id = u.organization_id
            LEFT JOIN support_teams st
                ON st.id = u.team_id
               AND st.organization_id = u.organization_id
            WHERE u.id = $1
            ${scope}
        `, values);

        if (result.rowCount !== 1) {
            throw serviceError(
                'USER_NOT_FOUND',
                'User not found'
            );
        }

        await db.query('COMMIT');

        return result.rows[0];

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}

import {
    updateUserSchema
} from '../validators/user.validator.js';

const USER_UPDATE_COLUMNS = Object.freeze({
    name: 'name',
    username: 'username',
    email: 'email'
});

async function lockClientForManagement(
    db,
    actorId,
    userId,
    allowAdministratorRecovery = false
) {
    // ADMINISTRATOR_RECOVERY_ENABLED
    // Resolve target organization without exposing
    // unauthorized user information.

    const lookup = await db.query(`
        SELECT organization_id, team_id, role
        FROM users
        WHERE id = $1
          AND (
              role IN ('client', 'team_member')
              OR ($2::boolean AND role = 'administrator')
          )
    `, [userId, allowAdministratorRecovery]);

    if (lookup.rowCount !== 1) {
        throw serviceError(
            'USER_NOT_FOUND',
            'User not found'
        );
    }

    const organizationId =
        lookup.rows[0].organization_id;
    const teamId =
        lookup.rows[0].team_id;

    // Follow organization -> actor -> license
    // lock ordering used by client creation.

    const organization = await db.query(`
        SELECT id, status
        FROM organizations
        WHERE id = $1
        FOR UPDATE
    `, [organizationId]);

    const actorResult = await db.query(`
        SELECT
            id,
            role,
            organization_id,
            team_id,
            status,
            must_change_password
        FROM users
        WHERE id = $1
        FOR SHARE
    `, [actorId]);

    const actor = actorResult.rows[0];

    if (
        lookup.rows[0].role === 'administrator' &&
        actor?.role !== 'super_admin'
    ) {
        throw serviceError(
            'USER_NOT_FOUND',
            'User not found'
        );
    }

    if (
        !actor ||
        actor.status !== 'active' ||
        actor.must_change_password ||
        !['super_admin', 'administrator']
            .includes(actor.role)
    ) {
        throw serviceError(
            'ACCESS_DENIED',
            'User management is not permitted'
        );
    }

    if (
        actor.role === 'administrator' &&
        (
            actor.organization_id !== organizationId ||
            actor.team_id !== teamId
        )
    ) {
        throw serviceError(
            'USER_NOT_FOUND',
            'User not found'
        );
    }

    if (
        organization.rowCount !== 1 ||
        organization.rows[0].status !== 'active'
    ) {
        throw serviceError(
            'ORGANIZATION_INACTIVE',
            'Organization is not active'
        );
    }

    const license = await db.query(`
        SELECT id
        FROM organization_licenses
        WHERE organization_id = $1
        FOR UPDATE
    `, [organizationId]);

    if (license.rowCount !== 1) {
        throw serviceError(
            'LICENSE_NOT_FOUND',
            'Organization license not found'
        );
    }

    const licenseState = await db.query(`
        SELECT
            CASE
                WHEN is_suspended
                    THEN 'suspended'
                WHEN clock_timestamp() < starts_at
                    THEN 'scheduled'
                WHEN clock_timestamp() >= expires_at
                    THEN 'expired'
                ELSE 'active'
            END AS status
        FROM organization_licenses
        WHERE id = $1
    `, [license.rows[0].id]);

    const status = licenseState.rows[0].status;

    if (status === 'suspended') {
        throw serviceError(
            'LICENSE_SUSPENDED',
            'Organization license is suspended'
        );
    }

    if (status === 'scheduled') {
        throw serviceError(
            'LICENSE_NOT_ACTIVE',
            'Organization license is not yet active'
        );
    }

    if (status === 'expired') {
        throw serviceError(
            'LICENSE_EXPIRED',
            'License expired. Read-only access is enabled.'
        );
    }

    const target = await db.query(`
        SELECT
            id,
            organization_id,
            team_id,
            name,
            username,
            email,
            role,
            status,
            must_change_password,
            last_login_at,
            created_at,
            updated_at
        FROM users
        WHERE id = $1
          AND organization_id = $2
          AND team_id = $3
          AND role = $4
        FOR UPDATE
    `, [userId, organizationId, teamId, lookup.rows[0].role]);

    if (target.rowCount !== 1) {
        throw serviceError(
            'USER_NOT_FOUND',
            'User not found'
        );
    }

    const teamResult = await db.query(`
        SELECT id, status
        FROM support_teams
        WHERE id = $1
          AND organization_id = $2
        FOR SHARE
    `, [teamId, organizationId]);

    if (
        teamResult.rowCount !== 1 ||
        (actor.role === 'administrator' && teamResult.rows[0].status !== 'active')
    ) {
        throw serviceError(
            'TEAM_INACTIVE',
            'Support team is not active'
        );
    }

    const validLicense = await db.query(`
        SELECT expires_at > clock_timestamp() AS valid
        FROM organization_licenses
        WHERE id = $1
    `, [license.rows[0].id]);

    if (!validLicense.rows[0]?.valid) {
        throw serviceError(
            'LICENSE_EXPIRED',
            'License expired. Read-only access is enabled.'
        );
    }

    return {
        actor,
        organizationId,
        teamId,
        teamStatus: teamResult.rows[0].status,
        user: target.rows[0]
    };
}

export async function updateUserProfile(
    actorId,
    userId,
    input
) {
    userIdSchema.parse({id: actorId});
    userIdSchema.parse({id: userId});

    const data = updateUserSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const context = await lockClientForManagement(
            db,
            actorId,
            userId
        );

        const previous = context.user;

        const changes = Object.entries(data)
            .filter(([key, value]) =>
                previous[key] !== value
            );

        // Avoid unnecessary updates and audit entries.

        if (changes.length === 0) {
            await db.query('COMMIT');

            return {
                user: previous,
                changed: false,
                changedFields: []
            };
        }

        const values = [
            userId,
            context.organizationId
        ];

        const assignments = changes.map(
            ([key, value]) => {
                values.push(value);

                return `${
                    USER_UPDATE_COLUMNS[key]
                } = $${values.length}`;
            }
        );

        const result = await db.query(`
            UPDATE users
            SET
                ${assignments.join(', ')},
                updated_at = NOW()
            WHERE id = $1
              AND organization_id = $2
              AND role IN ('client', 'team_member')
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
                last_login_at,
                created_at,
                updated_at
        `, values);

        const updated = result.rows[0];

        const previousValues = {};
        const newValues = {};

        for (const [key] of changes) {
            previousValues[key] = previous[key];
            newValues[key] = updated[key];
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
                'user_profile_updated',
                'user',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            context.organizationId,
            actorId,
            userId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);

        await db.query('COMMIT');

        return {
            user: updated,
            changed: true,
            changedFields: changes.map(
                ([key]) => key
            )
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }


        if (error.code === '23505') {
            throw serviceError(
                'USER_ALREADY_EXISTS',
                'Username or email already exists'
            );
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}

import {
    updateUserStatusSchema
} from '../validators/user.validator.js';

export async function updateUserStatus(
    actorId,
    userId,
    input
) {
    userIdSchema.parse({id: actorId});
    userIdSchema.parse({id: userId});

    const data = updateUserStatusSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        // Reuse transactional authorization and
        // organization/license enforcement.

        const context = await lockClientForManagement(
            db,
            actorId,
            userId,
            true
        );

        const previous = context.user;

        // Repeated requests must be idempotent.

        if (previous.status === data.status) {
            await db.query('COMMIT');

            return {
                user: previous,
                changed: false,
                revokedSessions: 0,
                reassignedTicketsCount: 0,
                reassignedTicketIds: [],
                reassignedTo: null
            };
        }

        const disabling = ['inactive', 'suspended'].includes(data.status);

        if (
            previous.role === 'administrator' &&
            disabling &&
            context.teamStatus === 'active'
        ) {
            throw serviceError(
                'TEAM_LEAD_REQUIRED',
                'Cannot suspend or deactivate the Team Lead of an active support team'
            );
        }

        let teamLead = null;
        let ticketsToReassign = [];

        if (previous.role === 'team_member' && disabling) {
            const leadResult = await db.query(`
                SELECT id, name
                FROM users
                WHERE organization_id = $1
                  AND team_id = $2
                  AND role = 'administrator'
                  AND status = 'active'
                FOR SHARE
            `, [context.organizationId, context.teamId]);

            if (leadResult.rowCount !== 1) {
                throw serviceError(
                    'TEAM_LEAD_REQUIRED',
                    'Cannot reassign active tickets: no active Team Lead exists for this support team'
                );
            }

            teamLead = leadResult.rows[0];

            const activeTicketsResult = await db.query(`
                SELECT
                    id,
                    ticket_number,
                    status,
                    created_by,
                    version
                FROM tickets
                WHERE organization_id = $1
                  AND team_id = $2
                  AND assigned_to = $3
                  AND status NOT IN ('resolved', 'closed')
                ORDER BY id
                FOR UPDATE
            `, [
                context.organizationId,
                context.teamId,
                userId
            ]);

            ticketsToReassign = activeTicketsResult.rows;
        }

        const result = await db.query(`
            UPDATE users
            SET
                status = $3,
                updated_at = NOW()
            WHERE id = $1
              AND organization_id = $2
              AND role IN ('client', 'team_member', 'administrator')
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
                last_login_at,
                created_at,
                updated_at
        `, [
            userId,
            context.organizationId,
            data.status
        ]);

        const updated = result.rows[0];

        let revokedSessions = 0;

        // Revoke existing sessions when access
        // is disabled or subsequently restored.

        const revoked = await db.query(`
            UPDATE sessions
            SET revoked_at = NOW()
            WHERE user_id = $1
              AND revoked_at IS NULL
        `, [userId]);

        revokedSessions = revoked.rowCount;

        const reassignedTicketIds = [];

        for (const ticket of ticketsToReassign) {
            const updatedTicketResult = await db.query(`
                UPDATE tickets
                SET assigned_to = $2,
                    assigned_by = $6,
                    assigned_at = clock_timestamp(),
                    version = version + 1,
                    updated_at = NOW()
                WHERE id = $1
                  AND organization_id = $3
                  AND team_id = $4
                  AND version = $5
                RETURNING version
            `, [
                ticket.id,
                teamLead.id,
                context.organizationId,
                context.teamId,
                ticket.version,
                actorId
            ]);

            if (updatedTicketResult.rowCount !== 1) {
                throw serviceError(
                    'VERSION_CONFLICT',
                    'Concurrent ticket modification occurred during member reassignment'
                );
            }

            const newVersion = updatedTicketResult.rows[0].version;
            reassignedTicketIds.push(ticket.id);

            const previousValues = {
                assignedTo: userId,
                status: ticket.status,
                version: ticket.version
            };

            const newValues = {
                assignedTo: teamLead.id,
                status: ticket.status,
                version: newVersion,
                reason: data.reason,
                automaticReassignment: true,
                triggerStatus: data.status
            };

            await db.query(`
                INSERT INTO ticket_history (
                    organization_id,
                    ticket_id,
                    performed_by,
                    action,
                    previous_values,
                    new_values
                )
                VALUES (
                    $1, $2, $3,
                    'ticket_assigned',
                    $4::jsonb,
                    $5::jsonb
                )
            `, [
                context.organizationId,
                ticket.id,
                actorId,
                JSON.stringify(previousValues),
                JSON.stringify(newValues)
            ]);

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
                    $1, $2,
                    'ticket_auto_reassigned',
                    'ticket',
                    $3,
                    'success',
                    $4::jsonb,
                    $5::jsonb,
                    $6::jsonb
                )
            `, [
                context.organizationId,
                actorId,
                ticket.id,
                JSON.stringify(previousValues),
                JSON.stringify(newValues),
                JSON.stringify({
                    reason: data.reason,
                    previousAssigneeId: userId,
                    newAssigneeId: teamLead.id,
                    triggerStatus: data.status
                })
            ]);

            const recipients = new Set([
                teamLead.id,
                ticket.created_by
            ]);
            recipients.delete(actorId);
            recipients.delete(userId);
            recipients.delete(null);

            for (const recipientId of recipients) {
                await createNotification({
                    organizationId: context.organizationId,
                    userId: recipientId,
                    ticketId: ticket.id,
                    type: 'ticket_assigned',
                    title: `Ticket #${ticket.ticket_number} reassigned`,
                    message: recipientId === teamLead.id
                        ? `Ticket #${ticket.ticket_number} was automatically reassigned to you after team member ${data.status}.`
                        : 'Your ticket has been reassigned to the Team Lead.',
                    deduplicationKey: `ticket:${ticket.id}:auto_reassigned:${newVersion}`
                }, db);
            }
        }

        const actions = {
            active: 'user_activated',
            inactive: 'user_deactivated',
            suspended: 'user_suspended'
        };

        // Record the status transition without
        // exposing authentication credentials.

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
                'user',
                $4,
                'success',
                $5::jsonb,
                $6::jsonb,
                $7::jsonb
            )
        `, [
            context.organizationId,
            actorId,
            actions[data.status],
            userId,
            JSON.stringify({
                status: previous.status
            }),
            JSON.stringify({
                status: updated.status
            }),
            JSON.stringify({
                reason: data.reason,
                revokedSessions,
                reassignedTicketsCount: reassignedTicketIds.length,
                reassignedTicketIds,
                reassignedTo: teamLead?.id ?? null
            })
        ]);

        await db.query('COMMIT');

        return {
            user: updated,
            changed: true,
            revokedSessions,
            reassignedTicketsCount: reassignedTicketIds.length,
            reassignedTicketIds,
            reassignedTo: teamLead?.id ?? null
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}

import {
    resetUserPasswordSchema
} from '../validators/user.validator.js';

import {
    verifyPassword
} from '../utils/password.js';

export async function resetUserPassword(
    actorId,
    userId,
    input
) {
    userIdSchema.parse({id: actorId});
    userIdSchema.parse({id: userId});

    const data = resetUserPasswordSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        // Enforce transactional authorization,
        // organization isolation and license restrictions.

        const context = await lockClientForManagement(
            db,
            actorId,
            userId,
            true
        );

        const credentials = await db.query(`
            SELECT password_hash
            FROM users
            WHERE id = $1
              AND organization_id = $2
              AND role IN ('client', 'team_member', 'administrator')
        `, [
            userId,
            context.organizationId
        ]);

        if (credentials.rowCount !== 1) {
            throw serviceError(
                'USER_NOT_FOUND',
                'User not found'
            );
        }

        // Prevent resetting to the current password.

        const samePassword = await verifyPassword(
            data.password,
            credentials.rows[0].password_hash
        );

        if (samePassword) {
            throw serviceError(
                'PASSWORD_UNCHANGED',
                'Temporary password must differ from current password'
            );
        }

        const passwordHash = await hashPassword(
            data.password
        );

        const result = await db.query(`
            UPDATE users
            SET
                password_hash = $3,
                must_change_password = TRUE,
                updated_at = NOW()
            WHERE id = $1
              AND organization_id = $2
              AND role IN ('client', 'team_member', 'administrator')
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
                last_login_at,
                created_at,
                updated_at
        `, [
            userId,
            context.organizationId,
            passwordHash
        ]);

        // Revoke every existing unrevoked session.

        const revoked = await db.query(`
            UPDATE sessions
            SET revoked_at = NOW()
            WHERE user_id = $1
              AND revoked_at IS NULL
        `, [userId]);

        const revokedSessions = revoked.rowCount;

        // Never include passwords or password hashes
        // in audit records or response objects.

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
                'user_password_reset',
                'user',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            context.organizationId,
            actorId,
            userId,
            JSON.stringify({
                must_change_password:
                    context.user.must_change_password
            }),
            JSON.stringify({
                must_change_password: true
            }),
            JSON.stringify({
                reason: data.reason,
                revokedSessions
            })
        ]);

        await db.query('COMMIT');

        return {
            user: result.rows[0],
            passwordReset: true,
            revokedSessions,
            mustChangePassword: true
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }

        throw error;


    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}
