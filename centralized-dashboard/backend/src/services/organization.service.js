import { rollbackTransaction } from '../utils/database-transaction.js';
const failedTransactionClients = new WeakMap();

import {
    initializeDefaultSlaPolicies
} from './sla-policy.service.js';

import pool from '../config/database.js';
import { hashPassword } from '../utils/password.js';
import { generateOrganizationCode } from '../utils/organization-code.js';
import {
    registerOrganizationSchema,
    listOrganizationsSchema,
    organizationIdSchema,
    updateOrganizationSchema
} from '../validators/organization.validator.js';
export async function registerOrganization(input, actorId) {
    const data = registerOrganizationSchema.parse(input);

    const passwordHash = await hashPassword(
        data.administrator.password
    );

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        // 1. Verify Super Admin authorization
        const actor = await db.query(
            `SELECT id
             FROM users
             WHERE id = $1
               AND role = 'super_admin'
               AND status = 'active'
               AND must_change_password = FALSE
             FOR SHARE`,
            [actorId]
        );

        if (actor.rowCount !== 1) {
            const error = new Error('Access denied');
            error.status = 403;
            throw error;
        }

        // 2. Create organization with unique code
        let organization;

        for (let attempt = 0; attempt < 5; attempt++) {
            const code = generateOrganizationCode(data.name);

            const result = await db.query(
                `INSERT INTO organizations
                    (code, name, email, phone, status)
                 VALUES ($1, $2, $3, $4, 'active')
                 ON CONFLICT (code) DO NOTHING
                 RETURNING id, code, name, email,
                           phone, status, created_at`,
                [
                    code,
                    data.name,
                    data.email,
                    data.phone ?? null
                ]
            );

            if (result.rowCount === 1) {
                organization = result.rows[0];
                break;
            }
        }

        if (!organization) {
            throw new Error(
                'Unable to generate unique organization code'
            );
        }

        // 3. Create initial support team and Team Lead
        const teamResult = await db.query(
            `INSERT INTO support_teams
                (organization_id, name, description, status)
             VALUES ($1, $2, $3, 'active')
             RETURNING id, organization_id, name,
                       description, status, created_at`,
            [
                organization.id,
                data.teamName ?? 'Default Support Team',
                'Initial organization support team'
            ]
        );

        const team = teamResult.rows[0];

        const adminResult = await db.query(
            `INSERT INTO users
                (organization_id, team_id, name, username,
                 email, password_hash, role,
                 status, must_change_password)
             VALUES
                ($1, $2, $3, $4, $5, $6,
                 'administrator', 'active', TRUE)
             RETURNING id, organization_id, team_id, name,
                       username, email, role,
                       status, must_change_password`,
            [
                organization.id,
                team.id,
                data.administrator.name,
                data.administrator.username,
                data.administrator.email,
                passwordHash
            ]
        );

        const administrator = adminResult.rows[0];

        // 4. Create organization license
        const licenseResult = await db.query(
            `INSERT INTO organization_licenses
                (organization_id, starts_at,
                 expires_at, max_users, created_by)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, organization_id,
                       license_code, starts_at,
                       expires_at, max_users,
                       is_suspended`,
            [
                organization.id,
                data.license.startsAt,
                data.license.expiresAt,
                data.license.maxUsers ?? null,
                actorId
            ]
        );

        const license = licenseResult.rows[0];

        // 5. Record license creation history
        await db.query(
            `INSERT INTO license_history
                (license_id, performed_by,
                 action, new_values, reason)
             VALUES ($1, $2, 'created', $3, $4)`,
            [
                license.id,
                actorId,
                JSON.stringify(license),
                'Initial organization registration'
            ]
        );

        // 6. Record registration audit log
        await db.query(
            `INSERT INTO audit_logs
                (organization_id, actor_id,
                 action, resource_type,
                 resource_id, outcome, new_values)
             VALUES
                ($1, $2, 'organization_registered',
                 'organization', $1, 'success', $3)`,
            [
                organization.id,
                actorId,
                JSON.stringify({
                    organization,
                    team,
                    administrator,
                    licenseId: license.id
                })
            ]
        );

        // Initialize organization SLA policies
        await initializeDefaultSlaPolicies(
            db,
            organization.id
        );

        // 7. Commit all records together
        await db.query('COMMIT');

        return {
            organization,
            team,
            administrator,
            license
        };

    } catch (error) {
        const rollback = await rollbackTransaction(db, error);

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );

            throw rollback.error;
        }

        if (error.code === '23505') {
            const conflict = new Error(
                'Administrator username or email already exists'
            );

            conflict.status = 409;
            conflict.code = 'REGISTRATION_CONFLICT';

            throw conflict;
        }

        throw error;

    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}
// List registered organizations
export async function listOrganizations(input = {}) {
    const filters = listOrganizationsSchema.parse(input);

    const {
        search,
        status,
        licenseStatus,
        page,
        limit,
        sortBy,
        sortOrder
    } = filters;

    const conditions = [];
    const values = [];

    // Search organizations, teams and Team Leads
    if (search) {
        values.push(search);

        const position = values.length;

        conditions.push(`
            (
                STRPOS(LOWER(o.name), LOWER($${position})) > 0
                OR STRPOS(LOWER(o.code), LOWER($${position})) > 0
                OR STRPOS(LOWER(o.email), LOWER($${position})) > 0
                OR EXISTS (
                    SELECT 1
                    FROM users su
                    WHERE su.organization_id = o.id
                      AND su.role = 'administrator'
                      AND STRPOS(LOWER(su.username), LOWER($${position})) > 0
                )
                OR EXISTS (
                    SELECT 1
                    FROM support_teams st
                    WHERE st.organization_id = o.id
                      AND STRPOS(LOWER(st.name), LOWER($${position})) > 0
                )
            )
        `);
    }

    // Organization status filter
    if (status !== 'all') {
        values.push(status);
        conditions.push(`o.status = $${values.length}`);
    }

    // License status filter
    if (licenseStatus !== 'all') {
        values.push(licenseStatus);
        conditions.push(
            `l.license_status = $${values.length}`
        );
    }

    const whereClause = conditions.length
        ? `WHERE ${conditions.join(' AND ')}`
        : '';

    // Explicit sorting allowlist
    const allowedSortColumns = {
        name: 'o.name',
        code: 'o.code',
        created_at: 'o.created_at',
        expires_at: 'l.expires_at',
        remaining_days: 'l.remaining_days'
    };

    const sortColumn = allowedSortColumns[sortBy];

    const direction = sortOrder === 'asc'
        ? 'ASC'
        : 'DESC';

    const offset = (page - 1) * limit;

    const baseQuery = `
        FROM organizations o

        LEFT JOIN LATERAL (
            SELECT
                st.id AS team_id,
                st.name AS team_name,
                lu.id AS administrator_id,
                lu.name AS administrator_name,
                lu.username,
                lu.email AS administrator_email,
                lu.status AS administrator_status
            FROM support_teams st
            LEFT JOIN users lu
                ON lu.team_id = st.id
               AND lu.organization_id = st.organization_id
               AND lu.role = 'administrator'
            WHERE st.organization_id = o.id
            ORDER BY st.created_at ASC, st.id ASC
            LIMIT 1
        ) u ON TRUE

        LEFT JOIN organization_license_status l
            ON l.organization_id = o.id
    `;

    const db = await pool.connect();

    try {
        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        // Count matching organizations
        const countResult = await db.query(
            `
                SELECT COUNT(*)::INTEGER AS total
                ${baseQuery}
                ${whereClause}
            `,
            values
        );

        const total = countResult.rows[0].total;

        // Retrieve paginated records
        const result = await db.query(
            `
                SELECT
                    o.id,
                    o.code,
                    o.name,
                    o.email,
                    o.phone,
                    o.status,
                    o.created_at,
                    o.updated_at,

                    u.team_id AS primary_team_id,
                    u.team_name AS primary_team_name,
                    u.administrator_id,
                    u.administrator_name,
                    u.username,
                    u.administrator_email,
                    u.administrator_status,

                    (
                        SELECT COUNT(*)::INTEGER
                        FROM support_teams st
                        WHERE st.organization_id = o.id
                    ) AS total_teams,

                    l.license_status,
                    l.starts_at,
                    l.expires_at,
                    l.remaining_days,
                    l.max_users

                ${baseQuery}
                ${whereClause}

                ORDER BY
                    ${sortColumn} ${direction} NULLS LAST,
                    o.id ASC

                LIMIT $${values.length + 1}
                OFFSET $${values.length + 2}
            `,
            [...values, limit, offset]
        );

        await db.query('COMMIT');

        return {
            organizations: result.rows,

            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1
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
        }

        throw rollback.error;
    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}
// Retrieve individual organization details
export async function getOrganizationById(organizationId) {
    const result = await pool.query(
        `
        SELECT
            o.id,
            o.code,
            o.name,
            o.email,
            o.phone,
            o.status,
            o.created_at,
            o.updated_at,

            u.team_id AS primary_team_id,
            u.team_name AS primary_team_name,
            u.administrator_id,
            u.administrator_name,
            u.username,
            u.administrator_email,
            u.administrator_status,
            u.administrator_last_login,
            u.must_change_password,

            l.id AS license_id,
            l.license_code,
            l.license_status,
            l.starts_at,
            l.expires_at,
            l.remaining_days,
            l.max_users,

            (
                SELECT COUNT(*)::INTEGER
                FROM support_teams st
                WHERE st.organization_id = o.id
            ) AS total_teams,

            (
                SELECT COUNT(*)::INTEGER
                FROM support_teams st
                WHERE st.organization_id = o.id
                  AND st.status = 'active'
            ) AS active_teams,

            (
                SELECT COUNT(*)::INTEGER
                FROM users tm
                WHERE tm.organization_id = o.id
                  AND tm.role = 'team_member'
            ) AS total_team_members,

            (
                SELECT COUNT(*)::INTEGER
                FROM users cu
                WHERE cu.organization_id = o.id
                  AND cu.role = 'client'
            ) AS total_clients,

            (
                SELECT COUNT(*)::INTEGER
                FROM users cu
                WHERE cu.organization_id = o.id
                  AND cu.role = 'client'
                  AND cu.status = 'active'
            ) AS active_clients,

            (
                SELECT COUNT(*)::INTEGER
                FROM tickets t
                WHERE t.organization_id = o.id
            ) AS total_tickets,

            COALESCE(
                (
                    SELECT json_agg(
                        json_build_object(
                            'id', st.id,
                            'name', st.name,
                            'status', st.status,
                            'leadId', lu.id,
                            'leadName', lu.name,
                            'leadUsername', lu.username,
                            'leadStatus', lu.status
                        )
                        ORDER BY st.created_at ASC, st.id ASC
                    )
                    FROM support_teams st
                    LEFT JOIN users lu
                        ON lu.team_id = st.id
                       AND lu.organization_id = st.organization_id
                       AND lu.role = 'administrator'
                    WHERE st.organization_id = o.id
                ),
                '[]'::json
            ) AS teams

        FROM organizations o

        LEFT JOIN LATERAL (
            SELECT
                st.id AS team_id,
                st.name AS team_name,
                lu.id AS administrator_id,
                lu.name AS administrator_name,
                lu.username,
                lu.email AS administrator_email,
                lu.status AS administrator_status,
                lu.last_login_at AS administrator_last_login,
                lu.must_change_password
            FROM support_teams st
            LEFT JOIN users lu
                ON lu.team_id = st.id
               AND lu.organization_id = st.organization_id
               AND lu.role = 'administrator'
            WHERE st.organization_id = o.id
            ORDER BY st.created_at ASC, st.id ASC
            LIMIT 1
        ) u ON TRUE

        LEFT JOIN organization_license_status l
            ON l.organization_id = o.id

        WHERE o.id = $1
        `,
        [organizationId]
    );

    if (result.rowCount === 0) {
        return null;
    }

    return result.rows[0];
}
// Organization dashboard summary
export async function getOrganizationSummary() {
    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::INTEGER
                FROM organizations
            ) AS total_organizations,

            (
                SELECT COUNT(*)::INTEGER
                FROM organizations
                WHERE status = 'active'
            ) AS active_organizations,

            (
                SELECT COUNT(*)::INTEGER
                FROM organizations
                WHERE status = 'inactive'
            ) AS inactive_organizations,

            (
                SELECT COUNT(*)::INTEGER
                FROM organizations
                WHERE status = 'suspended'
            ) AS suspended_organizations,

            (
                SELECT COUNT(*)::INTEGER
                FROM organization_license_status
                WHERE license_status = 'active'
            ) AS active_licenses,

            (
                SELECT COUNT(*)::INTEGER
                FROM organization_license_status
                WHERE license_status = 'expired'
            ) AS expired_licenses,

            (
                SELECT COUNT(*)::INTEGER
                FROM organization_license_status
                WHERE license_status = 'expiring_soon'
            ) AS expiring_licenses,

            (
                SELECT COUNT(*)::INTEGER
                FROM organization_license_status
                WHERE license_status = 'suspended'
            ) AS suspended_licenses,

            (
                SELECT COUNT(*)::INTEGER
                FROM organization_license_status
                WHERE license_status = 'scheduled'
            ) AS scheduled_licenses,

            (
                SELECT COUNT(*)::INTEGER
                FROM support_teams
            ) AS total_teams,

            (
                SELECT COUNT(*)::INTEGER
                FROM support_teams
                WHERE status = 'active'
            ) AS active_teams,

            (
                SELECT COUNT(*)::INTEGER
                FROM users
                WHERE role = 'administrator'
            ) AS total_administrators,

            (
                SELECT COUNT(*)::INTEGER
                FROM users
                WHERE role = 'team_member'
            ) AS total_team_members,

            (
                SELECT COUNT(*)::INTEGER
                FROM users
                WHERE role = 'client'
            ) AS total_clients,

            (
                SELECT COUNT(*)::INTEGER
                FROM tickets
            ) AS total_tickets
    `);

    return result.rows[0];
}
// Update organization with transactional audit logging
export async function updateOrganization(
    organizationId,
    input,
    actorId
) {
    const { id } = organizationIdSchema.parse({
        id: organizationId
    });

    const data = updateOrganizationSchema.parse(input);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        // Verify Super Admin permissions
        const actor = await db.query(
            `SELECT id
             FROM users
             WHERE id = $1
               AND role = 'super_admin'
               AND status = 'active'
               AND must_change_password = FALSE
             FOR SHARE`,
            [actorId]
        );

        if (actor.rowCount !== 1) {
            throw Object.assign(
                new Error('Insufficient permissions'),
                {
                    status: 403,
                    code: 'ACCESS_DENIED'
                }
            );
        }

        // Lock organization during update
        const existing = await db.query(
            `SELECT id, code, name, email, phone,
                    status, created_at, updated_at
             FROM organizations
             WHERE id = $1
             FOR UPDATE`,
            [id]
        );

        if (existing.rowCount === 0) {
            throw Object.assign(
                new Error('Organization not found'),
                {
                    status: 404,
                    code: 'ORGANIZATION_NOT_FOUND'
                }
            );
        }

        const previous = existing.rows[0];

        const allowedFields = [
            'name',
            'email',
            'phone',
            'status'
        ];

        const changes = allowedFields.filter(
            field =>
                Object.hasOwn(data, field) &&
                data[field] !== previous[field]
        );

        // Avoid unnecessary updates
        if (changes.length === 0) {
            await db.query('COMMIT');

            return {
                organization: previous,
                changed: false,
                revokedSessions: 0
            };
        }

        const values = changes.map(
            field => data[field]
        );

        const assignments = changes.map(
            (field, index) =>
                `${field} = $${index + 1}`
        );

        values.push(id);

        const updated = await db.query(
            `UPDATE organizations
             SET ${assignments.join(', ')},
                 updated_at = NOW()
             WHERE id = $${values.length}
             RETURNING id, code, name, email,
                       phone, status,
                       created_at, updated_at`,
            values
        );

        const organization = updated.rows[0];

        let revokedSessions = 0;

        // Revoke organization sessions when disabled
        if (
            changes.includes('status') &&
            ['inactive', 'suspended'].includes(
                organization.status
            )
        ) {
            const revoked = await db.query(
                `UPDATE sessions s
                 SET revoked_at = NOW()
                 FROM users u
                 WHERE s.user_id = u.id
                   AND u.organization_id = $1
                   AND s.revoked_at IS NULL`,
                [id]
            );

            revokedSessions = revoked.rowCount;
        }

        // Record modification in audit history
        await db.query(
            `INSERT INTO audit_logs (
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
                'organization_updated',
                'organization',
                $1,
                'success',
                $3::jsonb,
                $4::jsonb,
                $5::jsonb
             )`,
            [
                id,
                actorId,
                JSON.stringify(previous),
                JSON.stringify(organization),
                JSON.stringify({
                    changedFields: changes,
                    revokedSessions
                })
            ]
        );

        await db.query('COMMIT');

        return {
            organization,
            changed: true,
            revokedSessions
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            db, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                db, rollback.releaseError
            );
        }

        throw rollback.error;
    } finally {
        db.release(
            failedTransactionClients.get(db)
        );
    }
}