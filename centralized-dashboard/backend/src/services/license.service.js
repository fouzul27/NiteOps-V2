import { rollbackTransaction } from '../utils/database-transaction.js';
const failedTransactionClients = new WeakMap();

import { notifyLicenseEvent } from './license-event.service.js';
import pool from '../config/database.js';

import {
    licenseOrganizationIdSchema,
    renewLicenseSchema,
    suspendLicenseSchema,
    reactivateLicenseSchema
} from '../validators/license.validator.js';

// Retrieve organization license details
export async function getLicenseDetails(organizationId) {

    const validation = licenseOrganizationIdSchema.parse({
        organizationId
    });

    const result = await pool.query(
        `
        SELECT
            l.id AS license_id,
            l.organization_id,
            l.license_code,
            l.starts_at,
            l.expires_at,
            l.is_suspended,
            l.max_users,
            l.created_at,
            l.updated_at,

            o.name AS organization_name,
            o.code AS organization_code,
            o.status AS organization_status,

            ls.license_status,
            ls.remaining_days,

            (
                SELECT COUNT(*)::INTEGER
                FROM users u
                WHERE u.organization_id = o.id
            ) AS total_users,

            (
                SELECT COUNT(*)::INTEGER
                FROM users u
                WHERE u.organization_id = o.id
                  AND u.status = 'active'
            ) AS active_users,

            (
                SELECT COUNT(*)::INTEGER
                FROM users u
                WHERE u.organization_id = o.id
                  AND u.role = 'client'
            ) AS total_clients

        FROM organization_licenses l

        JOIN organizations o
            ON o.id = l.organization_id

        JOIN organization_license_status ls
            ON ls.id = l.id

        WHERE l.organization_id = $1
        `,
        [validation.organizationId]
    );

    if (result.rowCount === 0) {
        return null;
    }

    const license = result.rows[0];

    const organizationActive =
        license.organization_status === 'active';

    const readable = [
        'active',
        'expiring_soon',
        'expired'
    ].includes(license.license_status);

    const writable = [
        'active',
        'expiring_soon'
    ].includes(license.license_status);

    return {
        ...license,

        unlimited_users: license.max_users === null,

        available_user_slots:
            license.max_users === null
                ? null
                : Math.max(
                    0,
                    license.max_users - license.total_users
                ),

        access: {
            canRead: organizationActive && readable,
            canWrite: organizationActive && writable,
            readOnly:
                organizationActive &&
                license.license_status === 'expired'
        }
    };
}
// Transactional license renewal
export async function renewLicense(
    organizationId,
    input,
    actorId
) {
    const params = licenseOrganizationIdSchema.parse({
        organizationId
    });

    const data = renewLicenseSchema.parse(input);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Verify Super Admin permissions
        const actor = await client.query(
            `
            SELECT id
            FROM users
            WHERE id = $1
              AND role = 'super_admin'
              AND status = 'active'
              AND must_change_password = FALSE
            FOR SHARE
            `,
            [actorId]
        );

        if (actor.rowCount === 0) {
            throw Object.assign(
                new Error('Insufficient permissions'),
                {
                    code: 'ACCESS_DENIED',
                    status: 403
                }
            );
        }

        // Lock the license against concurrent updates
        const existing = await client.query(
            `
            SELECT
                id,
                organization_id,
                license_code,
                starts_at,
                expires_at,
                is_suspended,
                max_users,
                created_at,
                updated_at
            FROM organization_licenses
            WHERE organization_id = $1
            FOR UPDATE
            `,
            [params.organizationId]
        );

        if (existing.rowCount === 0) {
            throw Object.assign(
                new Error('Organization license not found'),
                {
                    code: 'LICENSE_NOT_FOUND',
                    status: 404
                }
            );
        }

        const previous = existing.rows[0];

        // Extend validity only
        if (
            Date.parse(data.expiresAt) <=
            new Date(previous.expires_at).getTime()
        ) {
            throw Object.assign(
                new Error(
                    'New expiry must be after the existing expiry'
                ),
                {
                    code: 'INVALID_LICENSE_EXPIRY',
                    status: 400
                }
            );
        }

        // Update the license
        const updated = await client.query(
            `
            UPDATE organization_licenses
            SET
                expires_at = $1,
                updated_at = NOW()
            WHERE id = $2
              AND $1::TIMESTAMPTZ > expires_at
              AND $1::TIMESTAMPTZ > clock_timestamp()
            RETURNING
                id,
                organization_id,
                license_code,
                starts_at,
                expires_at,
                is_suspended,
                max_users,
                created_at,
                updated_at
            `,
            [
                data.expiresAt,
                previous.id
            ]
        );

        if (updated.rowCount !== 1) {
            throw Object.assign(
                new Error('Invalid license expiry'),
                {
                    code: 'INVALID_LICENSE_EXPIRY',
                    status: 400
                }
            );
        }

        const license = updated.rows[0];

        // Preserve license modification history
        const history = await client.query(
            `
            INSERT INTO license_history (
                license_id,
                performed_by,
                action,
                previous_values,
                new_values,
                reason
            )
            VALUES (
                $1, $2, 'renewed',
                $3::JSONB, $4::JSONB, $5
            )
            RETURNING id
            `,
            [
                license.id,
                actorId,
                JSON.stringify(previous),
                JSON.stringify(license),
                data.reason
            ]
        );
        await notifyLicenseEvent({
            organizationId: license.organization_id,
            licenseId: license.id,
            eventId: history.rows[0].id,
            action: 'renewed'
        }, client);

        // Record platform audit event
        await client.query(
            `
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
                'license_renewed',
                'license',
                $3,
                'success',
                $4::JSONB,
                $5::JSONB,
                $6::JSONB
            )
            `,
            [
                params.organizationId,
                actorId,
                license.id,
                JSON.stringify(previous),
                JSON.stringify(license),
                JSON.stringify({
                    reason: data.reason
                })
            ]
        );

        // Retrieve calculated license status
        const status = await client.query(
            `
            SELECT
                license_status,
                remaining_days
            FROM organization_license_status
            WHERE id = $1
            `,
            [license.id]
        );

        await client.query('COMMIT');

        return {
            license: {
                ...license,
                ...status.rows[0]
            },
            previousExpiry: previous.expires_at,
            renewed: true
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            client, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                client, rollback.releaseError
            );
        }

        throw rollback.error;
    } finally {
        client.release(
            failedTransactionClients.get(client)
        );
    }
}
// Shared license suspension and reactivation service
async function changeLicenseSuspension(
    organizationId,
    input,
    actorId,
    suspend
) {
    const params = licenseOrganizationIdSchema.parse({
        organizationId
    });

    const schema = suspend
        ? suspendLicenseSchema
        : reactivateLicenseSchema;

    const data = schema.parse(input);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Verify Super Admin permissions
        const actor = await client.query(
            `
            SELECT id
            FROM users
            WHERE id = $1
              AND role = 'super_admin'
              AND status = 'active'
              AND must_change_password = FALSE
            FOR SHARE
            `,
            [actorId]
        );

        if (actor.rowCount === 0) {
            throw Object.assign(
                new Error('Insufficient permissions'),
                {
                    code: 'ACCESS_DENIED',
                    status: 403
                }
            );
        }

        // Lock organization license
        const existing = await client.query(
            `
            SELECT *
            FROM organization_licenses
            WHERE organization_id = $1
            FOR UPDATE
            `,
            [params.organizationId]
        );

        if (existing.rowCount === 0) {
            throw Object.assign(
                new Error('Organization license not found'),
                {
                    code: 'LICENSE_NOT_FOUND',
                    status: 404
                }
            );
        }

        const previous = existing.rows[0];

        // Prevent duplicate state changes
        if (previous.is_suspended === suspend) {
            await client.query('COMMIT');

            return {
                license: previous,
                changed: false,
                revokedSessions: 0
            };
        }

        // Update suspension status
        const updated = await client.query(
            `
            UPDATE organization_licenses
            SET
                is_suspended = $1,
                updated_at = NOW()
            WHERE id = $2
            RETURNING *
            `,
            [suspend, previous.id]
        );

        const license = updated.rows[0];

        let revokedSessions = 0;

        // Revoke existing organization sessions
        // when suspending the license
        if (suspend) {
            const revoked = await client.query(
                `
                UPDATE sessions s
                SET revoked_at = NOW()
                FROM users u
                WHERE s.user_id = u.id
                  AND u.organization_id = $1
                  AND s.revoked_at IS NULL
                `,
                [params.organizationId]
            );

            revokedSessions = revoked.rowCount;
        }

        const historyAction = suspend
            ? 'suspended'
            : 'reactivated';

        const auditAction = suspend
            ? 'license_suspended'
            : 'license_reactivated';

        // Preserve license history
        const history = await client.query(
            `
            INSERT INTO license_history (
                license_id,
                performed_by,
                action,
                previous_values,
                new_values,
                reason
            )
            VALUES (
                $1, $2, $3,
                $4::JSONB, $5::JSONB, $6
            )
            RETURNING id
            `,
            [
                license.id,
                actorId,
                historyAction,
                JSON.stringify(previous),
                JSON.stringify(license),
                data.reason
            ]
        );
        await notifyLicenseEvent({
            organizationId: license.organization_id,
            licenseId: license.id,
            eventId: history.rows[0].id,
            action: historyAction
        }, client);

        // Record audit event
        await client.query(
            `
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
                $1, $2, $3,
                'license', $4, 'success',
                $5::JSONB, $6::JSONB, $7::JSONB
            )
            `,
            [
                params.organizationId,
                actorId,
                auditAction,
                license.id,
                JSON.stringify(previous),
                JSON.stringify(license),
                JSON.stringify({
                    reason: data.reason,
                    revokedSessions
                })
            ]
        );

        // Retrieve calculated license status
        const status = await client.query(
            `
            SELECT
                license_status,
                remaining_days
            FROM organization_license_status
            WHERE id = $1
            `,
            [license.id]
        );

        await client.query('COMMIT');

        return {
            license: {
                ...license,
                ...status.rows[0]
            },
            changed: true,
            revokedSessions
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            client, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                client, rollback.releaseError
            );
        }

        throw rollback.error;
    } finally {
        client.release(
            failedTransactionClients.get(client)
        );
    }
}

// Suspend organization license
export async function suspendLicense(
    organizationId,
    input,
    actorId
) {
    return changeLicenseSuspension(
        organizationId,
        input,
        actorId,
        true
    );
}

// Reactivate organization license
export async function reactivateLicense(
    organizationId,
    input,
    actorId
) {
    return changeLicenseSuspension(
        organizationId,
        input,
        actorId,
        false
    );
}
import {
    updateLicenseLimitSchema as limitValidation
} from '../validators/license.validator.js';

export async function updateLicenseLimit(
    organizationId,
    input,
    actorId
) {
    const params = licenseOrganizationIdSchema.parse({
        organizationId
    });

    const data = limitValidation.parse(input);
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const actor = await client.query(
            `SELECT id FROM users
             WHERE id = $1
               AND role = 'super_admin'
               AND status = 'active'
               AND must_change_password = FALSE
             FOR SHARE`,
            [actorId]
        );

        if (actor.rowCount === 0) {
            throw Object.assign(
                new Error('Insufficient permissions'),
                { code: 'ACCESS_DENIED', status: 403 }
            );
        }

        const existing = await client.query(
            `SELECT *
             FROM organization_licenses
             WHERE organization_id = $1
             FOR UPDATE`,
            [params.organizationId]
        );

        if (existing.rowCount === 0) {
            throw Object.assign(
                new Error('License not found'),
                { code: 'LICENSE_NOT_FOUND', status: 404 }
            );
        }

        const previous = existing.rows[0];

        const count = await client.query(
            `SELECT COUNT(*)::INTEGER AS total
             FROM users
             WHERE organization_id = $1`,
            [params.organizationId]
        );

        const totalUsers = count.rows[0].total;

        if (
            data.maxUsers !== null &&
            data.maxUsers < totalUsers
        ) {
            throw Object.assign(
                new Error('User limit below existing user count'),
                { code: 'USER_LIMIT_TOO_LOW', status: 409 }
            );
        }

        const availableUserSlots =
            data.maxUsers === null
                ? null
                : Math.max(0, data.maxUsers - totalUsers);

        if (previous.max_users === data.maxUsers) {
            await client.query('COMMIT');

            return {
                license: previous,
                changed: false,
                totalUsers,
                availableUserSlots
            };
        }

        const updated = await client.query(
            `UPDATE organization_licenses
             SET max_users = $1,
                 updated_at = NOW()
             WHERE id = $2
             RETURNING *`,
            [data.maxUsers, previous.id]
        );

        const license = updated.rows[0];

        await client.query(
            `INSERT INTO license_history (
                license_id,
                performed_by,
                action,
                previous_values,
                new_values,
                reason
             )
             VALUES (
                $1, $2, 'modified',
                $3::JSONB, $4::JSONB, $5
             )`,
            [
                license.id,
                actorId,
                JSON.stringify(previous),
                JSON.stringify(license),
                data.reason
            ]
        );

        await client.query(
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
                'license_user_limit_updated',
                'license', $3, 'success',
                $4::JSONB, $5::JSONB, $6::JSONB
             )`,
            [
                params.organizationId,
                actorId,
                license.id,
                JSON.stringify(previous),
                JSON.stringify(license),
                JSON.stringify({
                    reason: data.reason,
                    totalUsers
                })
            ]
        );

        await client.query('COMMIT');

        return {
            license,
            changed: true,
            totalUsers,
            availableUserSlots
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            client, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                client, rollback.releaseError
            );
        }

        throw rollback.error;
    } finally {
        client.release(
            failedTransactionClients.get(client)
        );
    }
}


import {
    licenseHistorySchema as historyValidation
} from '../validators/license.validator.js';

export async function getLicenseHistory(
    organizationId,
    input = {}
) {
    const params = licenseOrganizationIdSchema.parse({
        organizationId
    });

    const filters = historyValidation.parse(input);

    const offset = (filters.page - 1) * filters.limit;

    const client = await pool.connect();

    try {
        await client.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const licenseResult = await client.query(
            `SELECT id
             FROM organization_licenses
             WHERE organization_id = $1`,
            [params.organizationId]
        );

        if (licenseResult.rowCount === 0) {
            throw Object.assign(
                new Error('Organization license not found'),
                {
                    code: 'LICENSE_NOT_FOUND',
                    status: 404
                }
            );
        }

        const licenseId = licenseResult.rows[0].id;

        const values = [licenseId];

        let condition = 'h.license_id = $1';

        if (filters.action !== 'all') {
            values.push(filters.action);
            condition += ` AND h.action = $${values.length}`;
        }

        const countResult = await client.query(
            `SELECT COUNT(*)::INTEGER AS total
             FROM license_history h
             WHERE ${condition}`,
            values
        );

        const total = countResult.rows[0].total;

        const queryValues = [
            ...values,
            filters.limit,
            offset
        ];

        const result = await client.query(
            `SELECT
                h.id,
                h.license_id,
                h.action,
                h.previous_values,
                h.new_values,
                h.reason,
                h.created_at,
                h.performed_by,
                u.name AS performed_by_name,
                u.role AS performed_by_role
             FROM license_history h
             LEFT JOIN users u
                ON u.id = h.performed_by
             WHERE ${condition}
             ORDER BY h.created_at DESC, h.id DESC
             LIMIT $${values.length + 1}
             OFFSET $${values.length + 2}`,
            queryValues
        );

        await client.query('COMMIT');

        return {
            organizationId: params.organizationId,
            licenseId,
            history: result.rows,
            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages: Math.ceil(
                    total / filters.limit
                ),
                hasNextPage:
                    filters.page * filters.limit < total,
                hasPreviousPage: filters.page > 1
            }
        };

    } catch (error) {
        const rollback = await rollbackTransaction(
            client, error
        );

        if (rollback.releaseError) {
            failedTransactionClients.set(
                client, rollback.releaseError
            );
        }

        throw rollback.error;
    } finally {
        client.release(
            failedTransactionClients.get(client)
        );
    }
}
