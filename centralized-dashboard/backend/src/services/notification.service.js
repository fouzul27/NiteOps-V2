import { rollbackTransaction } from '../utils/database-transaction.js';
const failedTransactionClients = new WeakMap();

import { z } from 'zod';
import pool from '../config/database.js';

const notificationSchema = z.object({
    organizationId: z.string().uuid().nullable(),
    userId: z.string().uuid(),
    ticketId: z.string().uuid().nullable().default(null),

    type: z.enum([
        'ticket_created',
        'ticket_assigned',
        'ticket_updated',
        'ticket_reply',
        'ticket_internal_note',
        'ticket_resolved',
        'ticket_reopened',
        'ticket_closed',
        'sla_warning',
        'sla_breached',
        'license_expiring',
        'license_expired',
        'license_renewed',
        'license_suspended',
        'license_reactivated',
        'system'
    ]),

    title: z.string().trim().min(1).max(200),
    message: z.string().trim().min(1).max(10000),

    deduplicationKey: z.string()
        .trim()
        .min(1)
        .max(500)
        .nullable()
        .default(null)

}).strict().superRefine((data, ctx) => {
    if (data.ticketId && !data.organizationId) {
        ctx.addIssue({
            code: 'custom',
            path: ['organizationId'],
            message: 'Ticket notifications require an organization'
        });
    }

    if (
        data.type === 'ticket_reply' ||
        data.type === 'ticket_internal_note'
    ) {

        if (!data.organizationId || !data.ticketId) {

            ctx.addIssue({
                code: 'custom',
                path: ['ticketId'],
                message: 'Message notifications require a ticket and organization'
            });
        }

        if (!data.deduplicationKey) {

            ctx.addIssue({
                code: 'custom',
                path: ['deduplicationKey'],
                message: 'Message notifications require a deduplication key'
            });
        }
    }

    if (data.type.startsWith('license_')) {
        if (!data.organizationId || data.ticketId) {
            ctx.addIssue({
                code: 'custom',
                path: ['organizationId'],
                message: 'License notifications require an organization and no ticket'
            });
        }

        if (!data.deduplicationKey) {
            ctx.addIssue({
                code: 'custom',
                path: ['deduplicationKey'],
                message: 'License notifications require a deduplication key'
            });
        }
    }
});

export async function createNotification(
    input,
    db = pool
) {
    const data = notificationSchema.parse(input);

    const result = await db.query(
        `INSERT INTO notifications (
            organization_id,
            user_id,
            ticket_id,
            notification_type,
            title,
            message,
            deduplication_key
        )
        SELECT
            $1::uuid,
            u.id,
            $3::uuid,
            $4::varchar,
            $5,
            $6,
            $7
        FROM users u
        WHERE u.id = $2::uuid
        AND u.status = 'active'
        AND (
            u.role = 'super_admin'
            OR u.organization_id = $1::uuid
        )
        AND (
            $4::text NOT LIKE 'license_%'
            OR u.role IN ('super_admin', 'administrator')
        )
        AND (
            $4::varchar <> 'ticket_internal_note'
            OR u.role IN (
                'super_admin',
                'administrator',
                'team_member'
            )
        )
        AND (
            $3::uuid IS NULL
            OR EXISTS (
                SELECT 1
                FROM tickets t
                WHERE t.id = $3::uuid
                AND t.organization_id = $1::uuid
                AND (
                    u.role = 'super_admin'
                    OR (
                        u.organization_id = t.organization_id
                        AND (
                            (
                                u.role = 'client'
                                AND t.created_by = u.id
                                AND $4::varchar <> 'ticket_internal_note'
                            )
                            OR (
                                u.role = 'team_member'
                                AND t.team_id IS NOT NULL
                                AND u.team_id = t.team_id
                                AND t.assigned_to = u.id
                            )
                            OR (
                                u.role = 'administrator'
                                AND (
                                    (t.team_id IS NOT NULL AND u.team_id = t.team_id)
                                    OR (
                                        $4::varchar <> 'ticket_internal_note'
                                        AND (
                                            t.team_id IS NULL
                                            OR $4::varchar = 'ticket_assigned'
                                        )
                                    )
                                )
                            )
                        )
                    )
                )
            )
        )
        ON CONFLICT (user_id, deduplication_key)
        WHERE deduplication_key IS NOT NULL
        DO NOTHING
        RETURNING
            id,
            organization_id,
            user_id,
            ticket_id,
            notification_type,
            title,
            message,
            is_read,
            created_at`,
        [
            data.organizationId,
            data.userId,
            data.ticketId,
            data.type,
            data.title,
            data.message,
            data.deduplicationKey
        ]
    );

    return {
        created: result.rowCount === 1,
        notification: result.rows[0] ?? null
    };
}


import {
    notificationListSchema
} from '../validators/notification.validator.js';

const notificationRecipientSchema = z.object({
    id: z.string().uuid(),

    role: z.enum([
        'super_admin',
        'administrator',
        'team_member',
        'client'
    ]),

    organizationId: z.string().uuid().nullable(),

    teamId: z.string().uuid().nullable().optional()

}).strict().superRefine((data, ctx) => {
    if (
        data.role !== 'super_admin' &&
        !data.organizationId
    ) {
        ctx.addIssue({
            code: 'custom',
            path: ['organizationId'],
            message: 'Organization membership required'
        });
    }
});

function buildRecipientScope(user) {
    const recipient = notificationRecipientSchema.parse({
        id: user.id,
        role: user.role,
        organizationId: user.organizationId,
        teamId: user.teamId ?? null
    });

    const values = [recipient.id];

    const conditions = [
        'n.user_id = $1::uuid'
    ];

    if (recipient.role === 'client') {

        conditions.push(
            "n.notification_type <> 'ticket_internal_note'"
        );

        conditions.push(`(
            n.ticket_id IS NULL
            OR EXISTS (
                SELECT 1
                FROM tickets t
                WHERE t.id = n.ticket_id
                  AND t.organization_id = n.organization_id
                  AND t.created_by = $1::uuid
            )
        )`);
    }

    // Team Leads see notifications for their owning support team, plus
    // shared-queue non-internal notices (unassigned queue & assignment updates).
    if (recipient.role === 'administrator') {
        if (recipient.teamId) {
            values.push(recipient.teamId);
            const teamParam = `$${values.length}::uuid`;

            conditions.push(`(
                n.ticket_id IS NULL
                OR EXISTS (
                    SELECT 1
                    FROM tickets t
                    WHERE t.id = n.ticket_id
                      AND t.organization_id = n.organization_id
                      AND (
                          t.team_id = ${teamParam}
                          OR (
                              n.notification_type <> 'ticket_internal_note'
                              AND (
                                  t.team_id IS NULL
                                  OR n.notification_type = 'ticket_assigned'
                              )
                          )
                      )
                )
            )`);
        } else {
            conditions.push(`(
                n.ticket_id IS NULL
                OR EXISTS (
                    SELECT 1
                    FROM tickets t
                    JOIN users u
                      ON u.id = $1::uuid
                    WHERE t.id = n.ticket_id
                      AND t.organization_id = n.organization_id
                      AND (
                          t.team_id = u.team_id
                          OR (
                              n.notification_type <> 'ticket_internal_note'
                              AND (
                                  t.team_id IS NULL
                                  OR n.notification_type = 'ticket_assigned'
                              )
                          )
                      )
                )
            )`);
        }
    }

    // Team Members see only their own assignment activity: no
    // license notices, and nothing about tickets that are not
    // currently assigned to them (for example after a reassignment).
    if (recipient.role === 'team_member') {

        conditions.push(
            "n.notification_type NOT LIKE 'license_%'"
        );

        conditions.push(`(
            n.ticket_id IS NULL
            OR EXISTS (
                SELECT 1
                FROM tickets t
                WHERE t.id = n.ticket_id
                  AND t.organization_id = n.organization_id
                  AND t.assigned_to = $1::uuid
            )
        )`);
    }

    if (recipient.role !== 'super_admin') {
        values.push(recipient.organizationId);

        conditions.push(
            `n.organization_id = $${values.length}::uuid`
        );
    }

    return {
        values,
        conditions
    };
}

export async function listNotifications(
    user,
    input = {}
) {
    const filters =
        notificationListSchema.parse(input);

    const {
        values,
        conditions
    } = buildRecipientScope(user);

    if (filters.status === 'read') {
        conditions.push('n.is_read = TRUE');
    }

    if (filters.status === 'unread') {
        conditions.push('n.is_read = FALSE');
    }

    if (filters.type !== 'all') {
        values.push(filters.type);

        conditions.push(
            `n.notification_type = $${values.length}`
        );
    }

    const where = conditions.join(' AND ');

    const direction =
        filters.sortOrder === 'asc'
            ? 'ASC'
            : 'DESC';

    const offset =
        (filters.page - 1) * filters.limit;

    const client = await pool.connect();

    try {
        await client.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const count = await client.query(`
            SELECT COUNT(*)::int AS total
            FROM notifications n
            WHERE ${where}
        `, values);

        const total = count.rows[0].total;

        const result = await client.query(`
            SELECT
                n.id,
                n.organization_id,
                n.ticket_id,
                n.notification_type,
                n.title,
                n.message,
                n.is_read,
                n.read_at,
                n.created_at
            FROM notifications n
            WHERE ${where}
            ORDER BY
                n.created_at ${direction},
                n.id ${direction}
            LIMIT $${values.length + 1}
            OFFSET $${values.length + 2}
        `, [
            ...values,
            filters.limit,
            offset
        ]);

        await client.query('COMMIT');

        return {
            notifications: result.rows,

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

export async function getUnreadCount(user) {
    const {
        values,
        conditions
    } = buildRecipientScope(user);

    conditions.push('n.is_read = FALSE');

    const result = await pool.query(`
        SELECT COUNT(*)::int AS unread_count
        FROM notifications n
        WHERE ${conditions.join(' AND ')}
    `, values);

    return {
        unreadCount: result.rows[0].unread_count
    };
}

export async function markNotificationAsRead(user, id) {
    const notificationId = z.string().uuid().parse(id);

    const { values, conditions } =
        buildRecipientScope(user);

    values.push(notificationId);

    conditions.push(
        `n.id = $${values.length}::uuid`
    );

    const where = conditions.join(' AND ');

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const existing = await db.query(`
            SELECT
                n.id,
                n.is_read,
                n.read_at
            FROM notifications n
            WHERE ${where}
            FOR UPDATE
        `, values);

        if (existing.rowCount === 0) {
            await db.query('COMMIT');
            return null;
        }

        const notification = existing.rows[0];

        if (notification.is_read) {
            await db.query('COMMIT');

            return {
                notification,
                changed: false
            };
        }

        const result = await db.query(`
            UPDATE notifications n
            SET is_read = TRUE,
                read_at = NOW()
            WHERE ${where}
            AND n.is_read = FALSE
            RETURNING
                n.id,
                n.is_read,
                n.read_at
        `, values);

        await db.query('COMMIT');

        return {
            notification: result.rows[0],
            changed: true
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

export async function markAllNotificationsAsRead(user) {
    const { values, conditions } =
        buildRecipientScope(user);

    conditions.push('n.is_read = FALSE');

    const where = conditions.join(' AND ');

    const result = await pool.query(`
        UPDATE notifications n
        SET is_read = TRUE,
            read_at = NOW()
        WHERE ${where}
    `, values);

    return {
        updatedCount: result.rowCount
    };
}
