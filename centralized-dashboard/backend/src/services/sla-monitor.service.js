import pool from '../config/database.js';

import {
    SLA_MONITOR_CONFIG
} from '../config/sla.config.js';

import {
    createNotification
} from './notification.service.js';

const SLA_MONITOR_LOCK = 20261206;

export async function scanSlaDeadlines() {

    const db = await pool.connect();
    let releaseError;

    try {

        await db.query('BEGIN');

        const lock = await db.query(`
            SELECT pg_try_advisory_xact_lock($1)
                AS acquired
        `, [SLA_MONITOR_LOCK]);

        if (!lock.rows[0].acquired) {

            await db.query('COMMIT');

            return {
                skipped: true,
                warnings: 0,
                breaches: 0,
                notificationsCreated: 0
            };
        }

        const candidates = await db.query(`
            SELECT
                t.id,
                t.organization_id,
                t.team_id
            FROM tickets t
            JOIN organizations o
              ON o.id = t.organization_id
            JOIN organization_licenses l
              ON l.organization_id = o.id
            WHERE o.status = 'active'
              AND l.is_suspended = FALSE
              AND l.starts_at <= NOW()
              AND l.expires_at > NOW()
              AND t.status NOT IN ('resolved','closed')
              AND t.sla_policy_id IS NOT NULL
              AND t.sla_paused_at IS NULL
              AND EXISTS (
                  SELECT 1
                  FROM (
                      VALUES
                      (
                          'first_response',
                          t.first_response_due_at,
                          t.first_response_at,
                          t.sla_first_response_minutes
                      ),
                      (
                          'resolution',
                          t.resolution_due_at,
                          t.resolved_at,
                          t.sla_resolution_minutes
                      )
                  ) AS timer(
                      sla_type,
                      deadline,
                      completed_at,
                      duration_minutes
                  )
                  WHERE timer.completed_at IS NULL
                    AND timer.deadline IS NOT NULL
                    AND timer.duration_minutes > 0
                    AND NOW() >= timer.deadline -
                        (
                            timer.duration_minutes *
                            (100 - t.sla_warning_percentage)
                            / 100.0
                        ) * INTERVAL '1 minute'
                    AND NOT EXISTS (
                        SELECT 1
                        FROM sla_events e
                        WHERE e.ticket_id = t.id
                          AND e.sla_type = timer.sla_type
                          AND e.deadline_at = timer.deadline
                          AND e.event_type = CASE
                              WHEN NOW() >= timer.deadline
                                  THEN 'breached'
                              ELSE 'warning'
                          END
                    )
              )
            ORDER BY t.updated_at, t.id
            LIMIT $1
        `, [SLA_MONITOR_CONFIG.batchSize]);

        let warnings = 0;
        let breaches = 0;
        let notificationsCreated = 0;

        for (const candidate of candidates.rows) {

            const organization = await db.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
                  AND status = 'active'
                FOR SHARE SKIP LOCKED
            `, [candidate.organization_id]);

            if (!organization.rowCount) continue;

            const license = await db.query(`
                SELECT id
                FROM organization_licenses
                WHERE organization_id = $1
                  AND is_suspended = FALSE
                  AND starts_at <= clock_timestamp()
                  AND expires_at > clock_timestamp()
                FOR SHARE SKIP LOCKED
            `, [candidate.organization_id]);

            if (!license.rowCount) continue;

            const ticket = await db.query(`
                SELECT id, ticket_number
                FROM tickets
                WHERE id = $1
                  AND organization_id = $2
                  AND status NOT IN ('resolved','closed')
                  AND sla_paused_at IS NULL
                FOR UPDATE SKIP LOCKED
            `, [
                candidate.id,
                candidate.organization_id
            ]);

            if (!ticket.rowCount) continue;

            const events = await db.query(`
                WITH operation_clock AS MATERIALIZED (
                    SELECT clock_timestamp() AS checked_at
                )
                INSERT INTO sla_events (
                    organization_id,
                    ticket_id,
                    sla_type,
                    event_type,
                    deadline_at,
                    details
                )
                SELECT
                    t.organization_id,
                    t.id,
                    timer.sla_type,
                    CASE
                        WHEN c.checked_at >= timer.deadline
                            THEN 'breached'
                        ELSE 'warning'
                    END,
                    timer.deadline,
                    jsonb_build_object(
                        'source', 'sla_monitor',
                        'checkedAt', c.checked_at
                    )
                FROM tickets t
                CROSS JOIN operation_clock c
                CROSS JOIN LATERAL (
                    VALUES
                    (
                        'first_response',
                        t.first_response_due_at,
                        t.first_response_at,
                        t.sla_first_response_minutes
                    ),
                    (
                        'resolution',
                        t.resolution_due_at,
                        t.resolved_at,
                        t.sla_resolution_minutes
                    )
                ) AS timer(
                    sla_type,
                    deadline,
                    completed_at,
                    duration_minutes
                )
                WHERE t.id = $1
                  AND t.organization_id = $2
                  AND t.sla_paused_at IS NULL
                  AND t.status NOT IN ('resolved','closed')
                  AND timer.completed_at IS NULL
                  AND timer.deadline IS NOT NULL
                  AND timer.duration_minutes > 0
                  AND c.checked_at >= timer.deadline -
                      (
                          timer.duration_minutes *
                          (100 - t.sla_warning_percentage)
                          / 100.0
                      ) * INTERVAL '1 minute'
                  AND EXISTS (
                      SELECT 1
                      FROM organization_licenses l
                      WHERE l.organization_id =
                          t.organization_id
                        AND l.is_suspended = FALSE
                        AND l.starts_at <= c.checked_at
                        AND l.expires_at > c.checked_at
                  )
                ON CONFLICT DO NOTHING
                RETURNING id, sla_type, event_type
            `, [
                candidate.id,
                candidate.organization_id
            ]);

            if (!events.rowCount) continue;

            const recipients = await db.query(`
                SELECT u.id
                FROM users u
                LEFT JOIN support_teams st
                  ON st.id = u.team_id
                 AND st.organization_id = u.organization_id
                WHERE u.status = 'active'
                  AND (
                      u.role = 'super_admin'
                      OR (
                          u.role = 'administrator'
                          AND u.organization_id = $1
                          AND (
                              ($2::uuid IS NULL AND st.status = 'active')
                              OR u.team_id = $2
                          )
                      )
                  )
            `, [candidate.organization_id, candidate.team_id]);

            for (const event of events.rows) {

                const breached =
                    event.event_type === 'breached';

                if (breached) breaches++;
                else warnings++;

                const timerName =
                    event.sla_type === 'first_response'
                        ? 'First response'
                        : 'Resolution';

                for (const recipient of recipients.rows) {

                    const result = await createNotification({
                        organizationId:
                            candidate.organization_id,
                        userId: recipient.id,
                        ticketId: candidate.id,
                        type: breached
                            ? 'sla_breached'
                            : 'sla_warning',
                        title: breached
                            ? 'SLA deadline breached'
                            : 'SLA deadline approaching',
                        message:
                            `${timerName} SLA for ticket #` +
                            `${ticket.rows[0].ticket_number} ` +
                            (
                                breached
                                    ? 'has been breached.'
                                    : 'is approaching its deadline.'
                            ),
                        deduplicationKey:
                            `sla:${event.id}`
                    }, db);

                    if (result.created) {
                        notificationsCreated++;
                    }
                }
            }
        }


        const missingNotifications = await db.query(`
            SELECT
                e.id,
                e.organization_id,
                e.ticket_id,
                e.sla_type,
                t.ticket_number,
                u.id AS user_id
            FROM sla_events e
            JOIN tickets t
              ON t.id = e.ticket_id
             AND t.organization_id = e.organization_id
            JOIN organizations o
              ON o.id = e.organization_id
            JOIN organization_licenses l
              ON l.organization_id = o.id
            JOIN users u
              ON u.status = 'active'
             LEFT JOIN support_teams st
               ON st.id = u.team_id
              AND st.organization_id = u.organization_id
             WHERE (
                 u.role = 'super_admin'
                 OR (
                     u.role = 'administrator'
                     AND u.organization_id =
                         e.organization_id
                     AND (
                         (t.team_id IS NULL AND st.status = 'active')
                         OR u.team_id = t.team_id
                     )
                 )
             )
               AND e.event_type = 'breached'
              AND o.status = 'active'
              AND l.is_suspended = FALSE
              AND l.starts_at <= clock_timestamp()
              AND l.expires_at > clock_timestamp()
              AND NOT EXISTS (
                  SELECT 1
                  FROM notifications n
                  WHERE n.user_id = u.id
                    AND n.deduplication_key =
                        'sla:' || e.id::text
              )
            ORDER BY e.created_at, e.id, u.id
            LIMIT $1
        `, [SLA_MONITOR_CONFIG.batchSize]);

        let recoveredNotifications = 0;


        for (const event of missingNotifications.rows) {

            // SLA_RECOVERY_LOCKS_V2

            const organization = await db.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
                  AND status = 'active'
                FOR SHARE SKIP LOCKED
            `, [event.organization_id]);

            if (!organization.rowCount) continue;

            const license = await db.query(`
                SELECT id
                FROM organization_licenses
                WHERE organization_id = $1
                  AND is_suspended = FALSE
                  AND starts_at <= clock_timestamp()
                  AND expires_at > clock_timestamp()
                FOR SHARE SKIP LOCKED
            `, [event.organization_id]);

            if (!license.rowCount) continue;

            const recipient = await db.query(`
                SELECT u.id
                FROM users u
                JOIN tickets t
                  ON t.id = $3
                 AND t.organization_id = $2
                LEFT JOIN support_teams st
                  ON st.id = u.team_id
                 AND st.organization_id = u.organization_id
                WHERE u.id = $1
                  AND u.status = 'active'
                  AND (
                      u.role = 'super_admin'
                      OR (
                          u.role = 'administrator'
                          AND u.organization_id = $2
                          AND (
                              (t.team_id IS NULL AND st.status = 'active')
                              OR u.team_id = t.team_id
                          )
                      )
                  )
                FOR SHARE OF u SKIP LOCKED
            `, [
                event.user_id,
                event.organization_id,
                event.ticket_id
            ]);

            if (!recipient.rowCount) continue;

            const validLicense = await db.query(`
                SELECT id
                FROM organization_licenses
                WHERE organization_id = $1
                  AND is_suspended = FALSE
                  AND starts_at <= clock_timestamp()
                  AND expires_at > clock_timestamp()
            `, [event.organization_id]);

            if (!validLicense.rowCount) continue;

            const timerName =
                event.sla_type === 'first_response'
                    ? 'First response'
                    : 'Resolution';

            const result = await createNotification({
                organizationId: event.organization_id,
                userId: event.user_id,
                ticketId: event.ticket_id,
                type: 'sla_breached',
                title: 'SLA deadline breached',
                message:
                    timerName + ' SLA for ticket #' +
                    event.ticket_number +
                    ' has been breached.',
                deduplicationKey: 'sla:' + event.id
            }, db);

            if (result.created) {
                recoveredNotifications++;
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            recoveredNotifications,
            skipped: false,
            scanned: candidates.rowCount,
            warnings,
            breaches,
            notificationsCreated
        };

    } catch (error) {

        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {

            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'SLA monitoring transaction failed'
            );
        }

        throw error;

    } finally {

        db.release(releaseError);
    }
}
