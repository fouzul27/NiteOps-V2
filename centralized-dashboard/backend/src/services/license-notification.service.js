import pool from '../config/database.js';

import {
    rollbackTransaction
} from '../utils/database-transaction.js';
import { createNotification } from './notification.service.js';

const LICENSE_BATCH_SIZE = 200;

export async function scanLicenseNotifications(db = pool) {
    if (db !== pool) {
        return scanBatch(db);
    }

    const client = await pool.connect();
    let releaseError;

    try {
        await client.query('BEGIN');

        const summary = await scanBatch(client);

        await client.query('COMMIT');

        return summary;

    } catch (error) {

        const rollback =
            await rollbackTransaction(client, error);

        releaseError = rollback.releaseError;

        throw rollback.error;

    } finally {
        client.release(releaseError);
    }
}

async function scanBatch(db) {
    const candidates = await db.query(`
        SELECT l.id
        FROM organization_licenses l
        JOIN organizations o
            ON o.id = l.organization_id
        WHERE o.status = 'active'
        AND l.is_suspended = FALSE
        AND l.starts_at <= NOW()
        AND l.expires_at <= NOW() + INTERVAL '7 days'
        AND EXISTS (
            SELECT 1
            FROM users u
            WHERE u.status = 'active'
            AND (
                u.role = 'super_admin'
                OR (
                    u.role = 'administrator'
                    AND u.organization_id = l.organization_id
                )
            )
            AND NOT EXISTS (
                SELECT 1
                FROM notifications n
                WHERE n.user_id = u.id
                AND n.deduplication_key =
                    'license:' || l.id::text || ':' ||
                    CASE
                        WHEN l.expires_at <= NOW()
                            THEN 'license_expired'
                        ELSE 'license_expiring'
                    END || ':' ||
                    to_char(
                        l.expires_at AT TIME ZONE 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
                    )
            )
        )
        ORDER BY l.expires_at, l.id
        LIMIT $1
        FOR UPDATE OF l SKIP LOCKED
    `, [LICENSE_BATCH_SIZE]);

    const summary = {
        licensesDetected: 0,
        recipientsDetected: 0,
        created: 0,
        skipped: 0,
        expiringNotifications: 0,
        expiredNotifications: 0
    };

    if (candidates.rowCount === 0) {
        return summary;
    }

    const licenseIds = candidates.rows.map(
        row => row.id
    );

    const result = await db.query(`
        SELECT
            ls.id AS license_id,
            ls.organization_id,
            ls.license_status,
            ls.expires_at,
            ls.remaining_days,
            o.name AS organization_name,
            u.id AS recipient_id
        FROM organization_license_status ls
        JOIN organizations o
            ON o.id = ls.organization_id
        JOIN users u
            ON (
                u.role = 'super_admin'
                OR (
                    u.role = 'administrator'
                    AND u.organization_id = o.id
                )
            )
        WHERE ls.id = ANY($1::uuid[])
        AND o.status = 'active'
        AND u.status = 'active'
        AND ls.license_status IN (
            'expiring_soon',
            'expired'
        )
        ORDER BY ls.expires_at, ls.id, u.id
    `, [licenseIds]);

    summary.licensesDetected = new Set(
        result.rows.map(row => row.license_id)
    ).size;

    summary.recipientsDetected = result.rowCount;

    for (const row of result.rows) {
        const expired =
            row.license_status === 'expired';

        const type = expired
            ? 'license_expired'
            : 'license_expiring';

        const expiryDate =
            new Date(row.expires_at).toISOString();

        const title = expired
            ? 'Organization license expired'
            : 'Organization license expiring soon';

        const message = expired
            ? `${row.organization_name} license expired on ${expiryDate}. Organization business access is now read-only.`
            : `${row.organization_name} license expires on ${expiryDate}. Remaining validity: ${row.remaining_days} day(s).`;

        const deduplicationKey = [
            'license',
            row.license_id,
            type,
            expiryDate
        ].join(':');

        const notification = await createNotification({
            organizationId: row.organization_id,
            userId: row.recipient_id,
            type,
            title,
            message,
            deduplicationKey
        }, db);

        if (notification.created) {
            summary.created++;

            if (expired) {
                summary.expiredNotifications++;
            } else {
                summary.expiringNotifications++;
            }
        } else {
            summary.skipped++;
        }
    }

    return summary;
}
