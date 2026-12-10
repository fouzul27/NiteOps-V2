import {
    SLA_PRIORITIES,
    DEFAULT_SLA_POLICIES,
    SLA_DEFAULTS
} from '../config/sla.config.js';

import {
    slaOrganizationSchema,
    slaPolicySchema
} from '../validators/sla.validator.js';

// Internal helper. Must be called inside an existing
// database transaction by a trusted backend service.

export async function initializeDefaultSlaPolicies(
    db,
    organizationId
) {

    slaOrganizationSchema.parse({
        organizationId
    });

    const created = [];

    for (const priority of SLA_PRIORITIES) {

        const policy = slaPolicySchema.parse({
            priority,
            ...DEFAULT_SLA_POLICIES[priority],
            ...SLA_DEFAULTS
        });

        const result = await db.query(`
            INSERT INTO sla_policies (
                organization_id,
                priority,
                first_response_minutes,
                resolution_minutes,
                warning_percentage,
                pause_on_waiting_client,
                is_active
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT (organization_id, priority)
            DO NOTHING
            RETURNING
                id,
                organization_id,
                priority,
                first_response_minutes,
                resolution_minutes,
                warning_percentage,
                pause_on_waiting_client,
                is_active
        `, [
            organizationId,
            policy.priority,
            policy.firstResponseMinutes,
            policy.resolutionMinutes,
            policy.warningPercentage,
            policy.pauseOnWaitingClient,
            policy.isActive
        ]);

        created.push(...result.rows);
    }

    return {
        createdCount: created.length,
        policies: created
    };
}


import pool from '../config/database.js';

import {
    slaPrioritySchema,
    slaPolicyUpdateSchema
} from '../validators/sla.validator.js';

import { z } from 'zod';

function slaError(code, message) {
    return Object.assign(
        new Error(message),
        { code }
    );
}

async function authorizeSlaAccess(
    db,
    actorId,
    organizationId,
    write = false
) {
    z.uuid().parse(actorId);
    slaOrganizationSchema.parse({ organizationId });

    const organization = await db.query(`
        SELECT id, status
        FROM organizations
        WHERE id = $1
        FOR SHARE
    `, [organizationId]);

    const result = await db.query(`
        SELECT id, organization_id, role
        FROM users
        WHERE id = $1
          AND status = 'active'
          AND must_change_password = FALSE
        FOR SHARE
    `, [actorId]);

    const actor = result.rows[0];

    if (
        !actor ||
        !['super_admin', 'administrator'].includes(actor.role)
    ) {
        throw slaError(
            'ACCESS_DENIED',
            'Access denied'
        );
    }

    if (
        actor.role !== 'super_admin' &&
        actor.organization_id !== organizationId
    ) {
        throw slaError(
            'ACCESS_DENIED',
            'Access denied'
        );
    }

    if (organization.rowCount !== 1) {
        throw slaError(
            'ORGANIZATION_NOT_FOUND',
            'Organization not found'
        );
    }

    if (
        actor.role === 'super_admin' &&
        !write
    ) {
        return {
            actor,
            licenseStatus: null,
            readOnly: false
        };
    }

    if (organization.rows[0].status !== 'active') {
        throw slaError(
            'ORGANIZATION_INACTIVE',
            'Organization is not active'
        );
    }

    const license = await db.query(`
        SELECT id
        FROM organization_licenses
        WHERE organization_id = $1
        FOR SHARE
    `, [organizationId]);

    if (license.rowCount !== 1) {
        throw slaError(
            'LICENSE_NOT_FOUND',
            'License not found'
        );
    }

    const statusResult = await db.query(`
        SELECT CASE
            WHEN is_suspended THEN 'suspended'
            WHEN starts_at > clock_timestamp()
                THEN 'scheduled'
            WHEN expires_at <= clock_timestamp()
                THEN 'expired'
            WHEN expires_at <=
                clock_timestamp() + INTERVAL '7 days'
                THEN 'expiring_soon'
            ELSE 'active'
        END AS status
        FROM organization_licenses
        WHERE id = $1
    `, [license.rows[0].id]);

    const status = statusResult.rows[0].status;

    if (status === 'suspended') {
        throw slaError(
            'LICENSE_SUSPENDED',
            'License suspended'
        );
    }

    if (status === 'scheduled') {
        throw slaError(
            'LICENSE_NOT_ACTIVE',
            'License not active'
        );
    }

    if (write && status === 'expired') {
        throw slaError(
            'LICENSE_EXPIRED',
            'License expired'
        );
    }

    return {
        actor,
        licenseStatus: status,
        readOnly: status === 'expired'
    };
}

async function slaTransaction(operation) {

    const db = await pool.connect();
    let releaseError;

    try {

        await db.query('BEGIN');

        const result = await operation(db);

        await db.query('COMMIT');

        return result;

    } catch (error) {

        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'SLA transaction failed'
            );
        }

        throw error;

    } finally {

        db.release(releaseError);
    }
}

export async function listSlaPolicies(
    actorId,
    organizationId
) {
    return slaTransaction(async db => {

        const access = await authorizeSlaAccess(
            db,
            actorId,
            organizationId
        );

        const result = await db.query(`
            SELECT
                id,
                organization_id,
                priority,
                first_response_minutes,
                resolution_minutes,
                warning_percentage,
                pause_on_waiting_client,
                is_active,
                created_at,
                updated_at
            FROM sla_policies
            WHERE organization_id = $1
            ORDER BY CASE priority
                WHEN 'critical' THEN 1
                WHEN 'high' THEN 2
                WHEN 'medium' THEN 3
                WHEN 'low' THEN 4
            END
        `, [organizationId]);

        return {
            policies: result.rows,
            access: {
                licenseStatus: access.licenseStatus,
                readOnly: access.readOnly
            }
        };
    });
}

export async function updateSlaPolicy(
    actorId,
    organizationId,
    priority,
    input
) {
    slaPrioritySchema.parse(priority);

    const data = slaPolicyUpdateSchema.parse(input);

    return slaTransaction(async db => {

        await authorizeSlaAccess(
            db,
            actorId,
            organizationId,
            true
        );

        const current = await db.query(`
            SELECT *
            FROM sla_policies
            WHERE organization_id = $1
              AND priority = $2
            FOR UPDATE
        `, [organizationId, priority]);

        if (current.rowCount !== 1) {
            throw slaError(
                'SLA_POLICY_NOT_FOUND',
                'SLA policy not found'
            );
        }

        const previous = current.rows[0];

        const unchanged =
            previous.first_response_minutes ===
                data.firstResponseMinutes &&
            previous.resolution_minutes ===
                data.resolutionMinutes &&
            previous.warning_percentage ===
                data.warningPercentage &&
            previous.pause_on_waiting_client ===
                data.pauseOnWaitingClient &&
            previous.is_active === data.isActive;

        if (unchanged) {
            return {
                policy: previous,
                changed: false
            };
        }

        // Recheck expiry after acquiring the policy lock.
        const license = await db.query(`
            SELECT
                expires_at > clock_timestamp() AS valid
            FROM organization_licenses
            WHERE organization_id = $1
        `, [organizationId]);

        if (
            license.rowCount !== 1 ||
            !license.rows[0].valid
        ) {
            throw slaError(
                'LICENSE_EXPIRED',
                'License expired'
            );
        }

        const updated = await db.query(`
            UPDATE sla_policies
            SET first_response_minutes = $3,
                resolution_minutes = $4,
                warning_percentage = $5,
                pause_on_waiting_client = $6,
                is_active = $7,
                updated_at = clock_timestamp()
            WHERE organization_id = $1
              AND priority = $2
            RETURNING *
        `, [
            organizationId,
            priority,
            data.firstResponseMinutes,
            data.resolutionMinutes,
            data.warningPercentage,
            data.pauseOnWaitingClient,
            data.isActive
        ]);

        const policy = updated.rows[0];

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
                $1,$2,'sla_policy_updated',
                'sla_policy',$3,'success',
                $4::jsonb,$5::jsonb
            )
        `, [
            organizationId,
            actorId,
            policy.id,
            JSON.stringify(previous),
            JSON.stringify(policy)
        ]);

        return {
            policy,
            changed: true
        };
    });
}
