import pool from '../config/database.js';
import { z } from 'zod';
import { getTicketReadScope } from './ticket.service.js';
import {
    ROLES,
    ticketAccessCondition
} from '../utils/roles.js';

// Roles that may see organization-wide management data.
// Everything else (clients, team members, unknown roles) is
// limited to its own tickets.
function canManage(role) {
    return role === ROLES.SUPER_ADMIN ||
        role === ROLES.TEAM_LEAD;
}

function getEffectiveTeamId(scope) {
    return scope.teamId ?? (
        scope.actor.role === ROLES.TEAM_LEAD
            ? scope.actor.team_id
            : null
    );
}

function buildTeamTicketCondition(scope, parameter) {
    const teamId = getEffectiveTeamId(scope);
    if (!teamId) return null;

    if (scope.actor.role === ROLES.TEAM_LEAD && !scope.teamId) {
        return `(t.team_id = ${parameter(teamId)} OR t.team_id IS NULL)`;
    }

    return `t.team_id = ${parameter(teamId)}`;
}

const dashboardQuerySchema = z.object({
    organizationId: z.uuid().optional(),
    teamId: z.uuid().optional()
}).strict();

const STATUSES = [
    'new',
    'assigned',
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'resolved',
    'reopened',
    'closed'
];

const PRIORITIES = [
    'low',
    'medium',
    'high',
    'critical'
];

export async function getDashboardSummary(actorId, input = {}) {
    const id = z.uuid().parse(actorId);
    const filters = dashboardQuerySchema.parse(input);

    const db = await pool.connect();
    let releaseError;

    try {
        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const scope = await getTicketReadScope(
            db,
            id,
            filters.organizationId ?? null,
            filters.teamId ?? null
        );

        const values = [];
        const conditions = [];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }

        if (scope.organizationId) {
            conditions.push(
                `t.organization_id = ${parameter(scope.organizationId)}`
            );
        }

        const teamTicketCondition = buildTeamTicketCondition(scope, parameter);
        if (teamTicketCondition) {
            conditions.push(teamTicketCondition);
        }

        const accessCondition = ticketAccessCondition(
            scope.actor,
            parameter
        );

        if (accessCondition) {
            conditions.push(accessCondition);
        }

        const where = conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : '';

        const result = await db.query(`
            SELECT
                t.status,
                t.priority,
                t.review_status,
                COUNT(*) AS total,
                COUNT(*) FILTER (
                    WHERE t.assigned_to IS NULL
                ) AS unassigned
            FROM tickets t
            ${where}
            GROUP BY t.status, t.priority, t.review_status
        `, values);

        const byStatus = Object.fromEntries(
            STATUSES.map(status => [status, 0])
        );

        const byPriority = Object.fromEntries(
            PRIORITIES.map(priority => [priority, 0])
        );

        let total = 0;
        let unassigned = 0;
        let pendingReview = 0;
        let approved = 0;
        let reworkRequested = 0;

        for (const row of result.rows) {
            const count = Number(row.total);

            total += count;
            unassigned += Number(row.unassigned);

            byStatus[row.status] += count;
            byPriority[row.priority] += count;

            if (
                row.status === 'resolved' &&
                (!row.review_status || row.review_status === 'pending_review')
            ) {
                pendingReview += count;
            }
            if (row.review_status === 'approved') {
                approved += count;
            }
            if (row.review_status === 'rework_requested') {
                reworkRequested += count;
            }
        }

        const completed =
            byStatus.resolved + byStatus.closed;

        const summary = {
            total,
            open: total - completed,
            completed,
            resolved: byStatus.resolved,
            closed: byStatus.closed,
            inProgress: byStatus.in_progress,
            resolving: byStatus.resolving,
            waitingClient: byStatus.waiting_client,
            waitingInternal: byStatus.waiting_internal,
            reopened: byStatus.reopened
        };

        if (canManage(scope.actor.role)) {
            summary.unassigned = unassigned;
            summary.assigned = total - unassigned;
        }

        const management =
            await getManagementCounters(db, scope, id);

        await db.query('COMMIT');

        return {
            ...(management ? { management } : {}),
            summary,
            reviews: {
                pendingReview,
                approved,
                reworkRequested
            },
            byStatus,
            byPriority,
            access: {
                role: scope.actor.role,
                organizationId: scope.organizationId,
                teamId: getEffectiveTeamId(scope),
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly
            }
        };

    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Dashboard transaction recovery failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}

// ============================================================
// SHARED REPORTING ACCESS
// ============================================================

const trendsQuerySchema = z.object({
    organizationId: z.uuid().optional(),
    teamId: z.uuid().optional(),
    days: z.coerce.number().int().min(1).max(90).default(30)
}).strict();

async function withDashboardScope(
    actorId,
    organizationId,
    teamId,
    staffOnly,
    operation
) {
    const id = z.uuid().parse(actorId);
    const db = await pool.connect();

    let releaseError;

    try {
        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const scope = await getTicketReadScope(
            db,
            id,
            organizationId ?? null,
            teamId ?? null
        );

        if (staffOnly && !canManage(scope.actor.role)) {
            const error = new Error(
                'Management reporting access denied'
            );

            error.code = 'ACCESS_DENIED';
            throw error;
        }

        const values = [];
        const conditions = [];

        if (scope.organizationId) {
            values.push(scope.organizationId);

            conditions.push(
                `t.organization_id = $${values.length}`
            );
        }

        const parameter = value => {
            values.push(value);
            return `$${values.length}`;
        };

        const teamTicketCondition = buildTeamTicketCondition(scope, parameter);
        if (teamTicketCondition) {
            conditions.push(teamTicketCondition);
        }

        const accessCondition = ticketAccessCondition(
            scope.actor,
            parameter
        );

        if (accessCondition) {
            conditions.push(accessCondition);
        }

        const where = conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : '';

        const effectiveTeamId = getEffectiveTeamId(scope);

        const result = await operation(
            db,
            {
                ...scope,
                teamId: effectiveTeamId
            },
            values,
            where
        );

        await db.query('COMMIT');

        return {
            ...result,
            access: {
                role: scope.actor.role,
                organizationId: scope.organizationId,
                teamId: getEffectiveTeamId(scope),
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly
            }
        };

    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Reporting transaction recovery failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}


// ============================================================
// DAILY TICKET TRENDS
// ============================================================

export async function getDashboardTrends(
    actorId,
    input = {}
) {
    const filters = trendsQuerySchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        false,
        async (db, scope, values, where) => {

            values.push(filters.days);

            const daysParam = `$${values.length}`;

            const result = await db.query(`
                WITH bounds AS (
                    SELECT
                        (NOW() AT TIME ZONE 'UTC')::date
                            - (${daysParam}::integer - 1)
                            AS start_day,

                        (NOW() AT TIME ZONE 'UTC')::date
                            AS end_day
                ),

                calendar AS (
                    SELECT generate_series(
                        start_day::timestamp,
                        end_day::timestamp,
                        INTERVAL '1 day'
                    )::date AS day
                    FROM bounds
                ),

                scoped_tickets AS (
                    SELECT
                        t.id,
                        t.organization_id,
                        t.created_at
                    FROM tickets t
                    ${where}
                ),

                activity AS (
                    SELECT
                        (t.created_at AT TIME ZONE 'UTC')::date
                            AS day,
                        'created' AS event_type
                    FROM scoped_tickets t
                    CROSS JOIN bounds b
                    WHERE t.created_at >=
                        (b.start_day::timestamp AT TIME ZONE 'UTC')
                      AND t.created_at <= NOW()

                    UNION ALL

                    SELECT
                        (h.created_at AT TIME ZONE 'UTC')::date
                            AS day,

                        CASE h.action
                            WHEN 'ticket_resolved' THEN 'resolved'
                            WHEN 'ticket_closed' THEN 'closed'
                            WHEN 'ticket_reopened' THEN 'reopened'
                        END AS event_type

                    FROM ticket_history h

                    JOIN scoped_tickets t
                      ON t.id = h.ticket_id
                     AND t.organization_id = h.organization_id

                    CROSS JOIN bounds b

                    WHERE h.action IN (
                        'ticket_resolved',
                        'ticket_closed',
                        'ticket_reopened'
                    )
                      AND h.created_at >=
                        (b.start_day::timestamp AT TIME ZONE 'UTC')
                      AND h.created_at <= NOW()
                ),

                daily AS (
                    SELECT
                        day,
                        COUNT(*) FILTER (
                            WHERE event_type = 'created'
                        ) AS created,

                        COUNT(*) FILTER (
                            WHERE event_type = 'resolved'
                        ) AS resolved,

                        COUNT(*) FILTER (
                            WHERE event_type = 'closed'
                        ) AS closed,

                        COUNT(*) FILTER (
                            WHERE event_type = 'reopened'
                        ) AS reopened

                    FROM activity
                    GROUP BY day
                )

                SELECT
                    TO_CHAR(c.day, 'YYYY-MM-DD') AS date,
                    COALESCE(d.created, 0) AS created,
                    COALESCE(d.resolved, 0) AS resolved,
                    COALESCE(d.closed, 0) AS closed,
                    COALESCE(d.reopened, 0) AS reopened

                FROM calendar c
                LEFT JOIN daily d ON d.day = c.day
                ORDER BY c.day
            `, values);

            const trends = result.rows.map(row => ({
                date: row.date,
                created: Number(row.created),
                resolved: Number(row.resolved),
                closed: Number(row.closed),
                reopened: Number(row.reopened)
            }));

            const totals = trends.reduce(
                (sum, row) => ({
                    created: sum.created + row.created,
                    resolved: sum.resolved + row.resolved,
                    closed: sum.closed + row.closed,
                    reopened: sum.reopened + row.reopened
                }),
                {
                    created: 0,
                    resolved: 0,
                    closed: 0,
                    reopened: 0
                }
            );

            return {
                days: filters.days,
                timezone: 'UTC',
                trends,
                totals
            };
        }
    );
}


// ============================================================
// SLA REPORTING
// ============================================================

export async function getDashboardSla(
    actorId,
    input = {}
) {
    const filters = dashboardQuerySchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        true,
        async (db, scope, values, where) => {

            const result = await db.query(`
                WITH scoped AS (
                    SELECT
                        t.*,
                        COALESCE(
                            t.sla_paused_at,
                            NOW()
                        ) AS effective_clock
                    FROM tickets t
                    ${where}
                ),

                deadlines AS (
                    SELECT
                        id,
                        status,
                        sla_paused_at,
                        effective_clock,
                        'first_response' AS sla_type,
                        first_response_due_at AS due_at,
                        first_response_at AS completed_at,
                        sla_first_response_minutes AS target_minutes,
                        sla_warning_percentage AS warning_percentage
                    FROM scoped

                    UNION ALL

                    SELECT
                        id,
                        status,
                        sla_paused_at,
                        effective_clock,
                        'resolution' AS sla_type,
                        resolution_due_at AS due_at,
                        resolved_at AS completed_at,
                        sla_resolution_minutes AS target_minutes,
                        sla_warning_percentage AS warning_percentage
                    FROM scoped
                ),

                classified AS (
                    SELECT
                        sla_type,

                        CASE
                            WHEN due_at IS NULL
                                THEN 'not_configured'

                            WHEN completed_at IS NOT NULL
                             AND completed_at <= due_at
                                THEN 'met'

                            WHEN completed_at IS NOT NULL
                             AND completed_at > due_at
                                THEN 'completed_late'

                            WHEN status IN ('resolved', 'closed')
                                THEN 'inconsistent'

                            WHEN effective_clock >= due_at
                                THEN 'overdue'

                            WHEN sla_paused_at IS NOT NULL
                                THEN 'paused'

                            WHEN effective_clock >= due_at -
                                (
                                    target_minutes
                                    * INTERVAL '1 minute'
                                    * (100 - warning_percentage)
                                    / 100.0
                                )
                                THEN 'at_risk'

                            ELSE 'on_track'

                        END AS outcome

                    FROM deadlines
                )

                SELECT
                    sla_type,
                    outcome,
                    COUNT(*) AS total

                FROM classified
                GROUP BY sla_type, outcome
            `, values);

            function emptyMetrics() {
                return {
                    not_configured: 0,
                    met: 0,
                    completed_late: 0,
                    inconsistent: 0,
                    overdue: 0,
                    paused: 0,
                    at_risk: 0,
                    on_track: 0
                };
            }

            const metrics = {
                first_response: emptyMetrics(),
                resolution: emptyMetrics()
            };

            for (const row of result.rows) {
                metrics[row.sla_type][row.outcome] =
                    Number(row.total);
            }

            function summarize(item) {
                const total = Object.values(item)
                    .reduce((sum, value) => sum + value, 0);

                const completed =
                    item.met + item.completed_late;

                return {
                    ...item,
                    total,
                    configured: total - item.not_configured,
                    completed,
                    pending:
                        item.overdue +
                        item.paused +
                        item.at_risk +
                        item.on_track,

                    compliancePercentage: completed
                        ? Number(
                            (item.met / completed * 100)
                                .toFixed(2)
                        )
                        : null
                };
            }

            return {
                firstResponse: summarize(
                    metrics.first_response
                ),
                resolution: summarize(
                    metrics.resolution
                ),
                basis: 'current_ticket_deadlines'
            };
        }
    );
}

// ============================================================
// PERFORMANCE REPORTING
// ============================================================

export async function getDashboardPerformance(
    actorId,
    input = {}
) {
    const filters = trendsQuerySchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        true,
        async (db, scope, values, where) => {

            values.push(filters.days);

            const daysParam = `$${values.length}`;

            const result = await db.query(`
                WITH scoped AS (
                    SELECT
                        t.status,
                        t.review_status,
                        t.created_at,
                        t.first_response_at,
                        t.resolved_at,
                        t.reopen_count
                    FROM tickets t
                    ${where}
                ),

                period AS (
                    SELECT *
                    FROM scoped
                    WHERE created_at >=
                        NOW() - (
                            ${daysParam}::integer
                            * INTERVAL '1 day'
                        )
                      AND created_at <= NOW()
                )

                SELECT
                    COUNT(*) AS total,

                    COUNT(*) FILTER (
                        WHERE status IN ('resolved', 'closed')
                    ) AS completed,

                    COUNT(*) FILTER (
                        WHERE status = 'resolved'
                          AND (review_status IS NULL OR review_status = 'pending_review')
                    ) AS pending_reviews,

                    COUNT(*) FILTER (
                        WHERE review_status = 'rework_requested'
                    ) AS rework_requested,

                    COUNT(*) FILTER (
                        WHERE first_response_at >= created_at
                    ) AS responded,

                    COUNT(*) FILTER (
                        WHERE resolved_at >= created_at
                    ) AS resolved_samples,

                    COUNT(*) FILTER (
                        WHERE reopen_count > 0
                    ) AS reopened,

                    COALESCE(
                        SUM(reopen_count), 0
                    ) AS reopen_events,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                first_response_at - created_at
                            )) / 60
                        ) FILTER (
                            WHERE first_response_at >= created_at
                        ), 2
                    ) AS avg_response_minutes,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                resolved_at - created_at
                            )) / 60
                        ) FILTER (
                            WHERE resolved_at >= created_at
                        ), 2
                    ) AS avg_resolution_minutes

                FROM period
            `, values);

            // Team Member performance breakdown within authorized scope.
            const memberValues = [];
            const memberUserFilters = ["u.role IN ('administrator', 'team_member')"];

            if (scope.organizationId) {
                memberValues.push(scope.organizationId);
                memberUserFilters.push(`u.organization_id = $${memberValues.length}`);
            }

            if (scope.teamId) {
                memberValues.push(scope.teamId);
                memberUserFilters.push(`u.team_id = $${memberValues.length}`);
            }

            memberValues.push(filters.days);
            const memberDaysParam = `$${memberValues.length}`;

            const memberPerfResult = await db.query(`
                SELECT
                    u.id,
                    u.name,
                    u.username,
                    u.role,
                    u.status,
                    u.team_id,
                    COUNT(t.id) AS assigned,
                    COUNT(t.id) FILTER (
                        WHERE t.status IN ('resolved', 'closed')
                    ) AS completed,
                    COUNT(t.id) FILTER (
                        WHERE t.status = 'resolved'
                          AND (t.review_status IS NULL OR t.review_status = 'pending_review')
                    ) AS pending_review,
                    COUNT(t.id) FILTER (
                        WHERE t.reopen_count > 0
                    ) AS reopened,
                    COUNT(t.id) FILTER (
                        WHERE t.resolution_due_at IS NOT NULL
                          AND t.resolved_at IS NOT NULL
                          AND t.resolved_at <= t.resolution_due_at
                    ) AS sla_met,
                    COUNT(t.id) FILTER (
                        WHERE t.resolution_due_at IS NOT NULL
                          AND (
                              (t.resolved_at IS NOT NULL AND t.resolved_at > t.resolution_due_at)
                              OR (t.resolved_at IS NULL AND COALESCE(t.sla_paused_at, NOW()) >= t.resolution_due_at)
                          )
                    ) AS sla_breached,
                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.first_response_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.first_response_at >= t.created_at
                        ), 2
                    ) AS avg_response_minutes,
                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.resolved_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.resolved_at >= t.created_at
                        ), 2
                    ) AS avg_resolution_minutes
                FROM users u
                LEFT JOIN tickets t
                    ON t.assigned_to = u.id
                   AND t.organization_id = u.organization_id
                   AND t.team_id = u.team_id
                   AND t.created_at >= NOW() - (${memberDaysParam}::integer * INTERVAL '1 day')
                   AND t.created_at <= NOW()
                WHERE ${memberUserFilters.join(' AND ')}
                GROUP BY u.id
                ORDER BY
                    (u.role = 'administrator') DESC,
                    LOWER(u.name),
                    u.id
            `, memberValues);

            const row = result.rows[0];

            const total = Number(row.total);
            const completed = Number(row.completed);

            return {
                days: filters.days,
                total,
                completed,
                open: total - completed,
                pendingReviews: Number(row.pending_reviews),
                reworkRequested: Number(row.rework_requested),
                responded: Number(row.responded),
                resolvedSamples: Number(row.resolved_samples),
                reopenedTickets: Number(row.reopened),
                reopenEvents: Number(row.reopen_events),

                averageResponseMinutes:
                    row.avg_response_minutes === null
                        ? null
                        : Number(row.avg_response_minutes),

                averageResolutionMinutes:
                    row.avg_resolution_minutes === null
                        ? null
                        : Number(row.avg_resolution_minutes),

                completionPercentage: total
                    ? Number(
                        (completed / total * 100).toFixed(2)
                    )
                    : null,

                members: memberPerfResult.rows.map(member => {
                    const slaMet = Number(member.sla_met);
                    const slaBreached = Number(member.sla_breached);
                    const slaEvaluated = slaMet + slaBreached;

                    return {
                        id: member.id,
                        name: member.name,
                        username: member.username,
                        role: member.role,
                        status: member.status,
                        teamId: member.team_id,
                        assigned: Number(member.assigned),
                        completed: Number(member.completed),
                        pendingReview: Number(member.pending_review),
                        reopened: Number(member.reopened),
                        slaMet,
                        slaBreached,
                        slaCompliancePercentage: slaEvaluated
                            ? Number((slaMet / slaEvaluated * 100).toFixed(2))
                            : null,
                        averageResponseMinutes:
                            member.avg_response_minutes === null
                                ? null
                                : Number(member.avg_response_minutes),
                        averageResolutionMinutes:
                            member.avg_resolution_minutes === null
                                ? null
                                : Number(member.avg_resolution_minutes)
                    };
                }),

                basis: 'tickets_created_within_period',
                durationBasis: 'elapsed_calendar_time'
            };
        }
    );
}


// ============================================================
// ORGANIZATION REPORTING
// ============================================================

const organizationReportSchema = z.object({
    organizationId: z.uuid().optional(),
    teamId: z.uuid().optional(),

    page: z.coerce.number()
        .int().min(1).max(100000).default(1),

    limit: z.coerce.number()
        .int().min(1).max(100).default(20)

}).strict();

export async function getDashboardOrganizations(
    actorId,
    input = {}
) {
    const filters = organizationReportSchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        true,
        async (db, scope) => {

            const orgValues = [];

            let orgWhere = '';

            if (scope.organizationId) {
                orgValues.push(scope.organizationId);
                orgWhere = 'WHERE o.id = $1';
            }

            const count = await db.query(`
                SELECT COUNT(*) AS total
                FROM organizations o
                ${orgWhere}
            `, orgValues);

            const total = Number(count.rows[0].total);

            orgValues.push(
                scope.actor.role === ROLES.TEAM_LEAD
                    ? scope.actor.team_id
                    : (scope.teamId ?? null)
            );
            const teamJoinParam = `$${orgValues.length}::uuid`;
            const includeUnassigned = scope.actor.role === ROLES.TEAM_LEAD;

            orgValues.push(filters.limit);

            const limitParam = `$${orgValues.length}`;

            orgValues.push(
                (filters.page - 1) * filters.limit
            );

            const offsetParam = `$${orgValues.length}`;

            const result = await db.query(`
                WITH selected AS (
                    SELECT
                        o.id,
                        o.name,
                        o.code,
                        o.status
                    FROM organizations o
                    ${orgWhere}
                    ORDER BY o.name, o.id
                    LIMIT ${limitParam}
                    OFFSET ${offsetParam}
                )

                SELECT
                    o.id,
                    o.name,
                    o.code,
                    o.status,

                    COUNT(t.id) AS total_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status NOT IN (
                            'resolved', 'closed'
                        )
                    ) AS open_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status IN (
                            'resolved', 'closed'
                        )
                    ) AS completed_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.priority = 'critical'
                          AND t.status NOT IN (
                              'resolved', 'closed'
                          )
                    ) AS critical_open_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.assigned_to IS NULL
                          AND t.status NOT IN (
                              'resolved', 'closed'
                          )
                    ) AS unassigned_open_tickets,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.first_response_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.first_response_at >= t.created_at
                        ), 2
                    ) AS avg_response_minutes,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.resolved_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.resolved_at >= t.created_at
                        ), 2
                    ) AS avg_resolution_minutes

                FROM selected o

                LEFT JOIN tickets t
                    ON t.organization_id = o.id
                   AND (
                       ${teamJoinParam} IS NULL
                       OR t.team_id = ${teamJoinParam}
                       ${includeUnassigned ? 'OR t.team_id IS NULL' : ''}
                   )

                GROUP BY
                    o.id,
                    o.name,
                    o.code,
                    o.status

                ORDER BY o.name, o.id
            `, orgValues);

            const organizations = result.rows.map(row => ({
                id: row.id,
                name: row.name,
                code: row.code,
                status: row.status,

                totalTickets: Number(row.total_tickets),
                openTickets: Number(row.open_tickets),
                completedTickets: Number(row.completed_tickets),

                criticalOpenTickets:
                    Number(row.critical_open_tickets),

                unassignedOpenTickets:
                    Number(row.unassigned_open_tickets),

                averageResponseMinutes:
                    row.avg_response_minutes === null
                        ? null
                        : Number(row.avg_response_minutes),

                averageResolutionMinutes:
                    row.avg_resolution_minutes === null
                        ? null
                        : Number(row.avg_resolution_minutes)
            }));

            return {
                organizations,

                pagination: {
                    page: filters.page,
                    limit: filters.limit,
                    total,
                    totalPages: Math.ceil(
                        total / filters.limit
                    )
                }
            };
        }
    );
}

async function getManagementCounters(
    db, scope, actorId
) {
    if (!canManage(scope.actor.role)) {
        return null;
    }

    const orgValues = scope.organizationId
        ? [scope.organizationId]
        : [];

    const orgWhere = orgValues.length
        ? 'WHERE o.id = $1'
        : '';

    const scopedValues = [];
    const userFilters = [];
    const ticketFilters = [];
    const teamFilters = [];

    if (scope.organizationId) {
        scopedValues.push(scope.organizationId);
        const param = `$${scopedValues.length}`;
        userFilters.push(`u.organization_id = ${param}`);
        ticketFilters.push(`t.organization_id = ${param}`);
        teamFilters.push(`st.organization_id = ${param}`);
    }

    const effectiveTeamId = getEffectiveTeamId(scope);
    if (effectiveTeamId) {
        scopedValues.push(effectiveTeamId);
        const param = `$${scopedValues.length}`;
        userFilters.push(`u.team_id = ${param}`);
        if (scope.actor.role === ROLES.TEAM_LEAD && !scope.teamId) {
            ticketFilters.push(`(t.team_id = ${param} OR t.team_id IS NULL)`);
        } else {
            ticketFilters.push(`t.team_id = ${param}`);
        }
        teamFilters.push(`st.id = ${param}`);
    }

    const userWhere = userFilters.length
        ? `WHERE ${userFilters.join(' AND ')}`
        : '';

    const ticketWhere = ticketFilters.length
        ? `WHERE ${ticketFilters.join(' AND ')}`
        : '';

    const teamWhere = teamFilters.length
        ? `WHERE ${teamFilters.join(' AND ')}`
        : '';

    const orgResult = await db.query(`
        SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (
                WHERE o.status = 'active'
            ) AS active,
            COUNT(*) FILTER (
                WHERE o.status = 'inactive'
            ) AS inactive,
            COUNT(*) FILTER (
                WHERE o.status = 'suspended'
            ) AS suspended
        FROM organizations o
        ${orgWhere}
    `, orgValues);

    const teamResult = await db.query(`
        SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (
                WHERE st.status = 'active'
            ) AS active,
            COUNT(*) FILTER (
                WHERE st.status = 'inactive'
            ) AS inactive,
            COUNT(*) FILTER (
                WHERE st.status = 'suspended'
            ) AS suspended
        FROM support_teams st
        ${teamWhere}
    `, scopedValues);

    const userResult = await db.query(`
        SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (
                WHERE u.status = 'active'
            ) AS active,
            COUNT(*) FILTER (
                WHERE u.status = 'inactive'
            ) AS inactive,
            COUNT(*) FILTER (
                WHERE u.status = 'suspended'
            ) AS suspended,
            COUNT(*) FILTER (
                WHERE u.role = 'administrator'
            ) AS administrators,
            COUNT(*) FILTER (
                WHERE u.role = 'team_member'
            ) AS team_members,
            COUNT(*) FILTER (
                WHERE u.role = 'client'
            ) AS clients,
            COUNT(*) FILTER (
                WHERE u.role = 'super_admin'
            ) AS super_admins
        FROM users u
        ${userWhere}
    `, scopedValues);

    const licenseResult = await db.query(`
        SELECT
            COUNT(l.id) AS total,

            COUNT(l.id) FILTER (
                WHERE l.is_suspended
            ) AS suspended,

            COUNT(l.id) FILTER (
                WHERE NOT l.is_suspended
                  AND l.starts_at > NOW()
            ) AS scheduled,

            COUNT(l.id) FILTER (
                WHERE NOT l.is_suspended
                  AND l.starts_at <= NOW()
                  AND l.expires_at <= NOW()
            ) AS expired,

            COUNT(l.id) FILTER (
                WHERE NOT l.is_suspended
                  AND l.starts_at <= NOW()
                  AND l.expires_at > NOW()
                  AND l.expires_at <=
                      NOW() + INTERVAL '7 days'
            ) AS expiring_soon,

            COUNT(l.id) FILTER (
                WHERE NOT l.is_suspended
                  AND l.starts_at <= NOW()
                  AND l.expires_at >
                      NOW() + INTERVAL '7 days'
            ) AS active,

            COUNT(*) FILTER (
                WHERE l.id IS NULL
            ) AS missing

        FROM organizations o
        LEFT JOIN organization_licenses l
            ON l.organization_id = o.id

        ${orgWhere}
    `, orgValues);

    const queueResult = await db.query(`
        WITH scoped AS (
            SELECT
                t.*,
                COALESCE(
                    t.sla_paused_at, NOW()
                ) AS effective_clock
            FROM tickets t
            ${ticketWhere}
        ),

        flags AS (
            SELECT *,

                (
                    status NOT IN ('resolved', 'closed')
                ) AS is_open,

                (
                    (
                        first_response_at IS NULL
                        AND first_response_due_at IS NOT NULL
                        AND effective_clock >=
                            first_response_due_at
                    )
                    OR
                    (
                        resolved_at IS NULL
                        AND resolution_due_at IS NOT NULL
                        AND effective_clock >=
                            resolution_due_at
                    )
                ) AS is_breached,

                (
                    (
                        first_response_at IS NULL
                        AND first_response_due_at IS NOT NULL
                        AND effective_clock >=
                            first_response_due_at -
                            (
                                sla_first_response_minutes
                                * INTERVAL '1 minute'
                                * (100 - sla_warning_percentage)
                                / 100.0
                            )
                    )
                    OR
                    (
                        resolved_at IS NULL
                        AND resolution_due_at IS NOT NULL
                        AND effective_clock >=
                            resolution_due_at -
                            (
                                sla_resolution_minutes
                                * INTERVAL '1 minute'
                                * (100 - sla_warning_percentage)
                                / 100.0
                            )
                    )
                ) AS is_at_risk

            FROM scoped
        )

        SELECT
            COUNT(*) AS total,

            COUNT(*) FILTER (
                WHERE is_open
            ) AS open,

            COUNT(*) FILTER (
                WHERE is_open
                  AND assigned_to IS NULL
            ) AS unassigned,

            COUNT(*) FILTER (
                WHERE is_open
                  AND assigned_to IS NOT NULL
            ) AS assigned,

            COUNT(*) FILTER (
                WHERE status = 'in_progress'
            ) AS in_progress,

            COUNT(*) FILTER (
                WHERE status = 'resolving'
            ) AS resolving,

            COUNT(*) FILTER (
                WHERE status = 'waiting_client'
            ) AS waiting_client,

            COUNT(*) FILTER (
                WHERE status = 'waiting_internal'
            ) AS waiting_internal,

            COUNT(*) FILTER (
                WHERE status = 'resolved'
            ) AS resolved,

            COUNT(*) FILTER (
                WHERE status = 'resolved'
                  AND (review_status IS NULL OR review_status = 'pending_review')
            ) AS pending_reviews,

            COUNT(*) FILTER (
                WHERE status = 'reopened'
            ) AS reopened,

            COUNT(*) FILTER (
                WHERE status = 'closed'
            ) AS closed,

            COUNT(*) FILTER (
                WHERE is_open
                  AND is_breached
            ) AS sla_breached,

            COUNT(*) FILTER (
                WHERE is_open
                  AND sla_paused_at IS NULL
                  AND NOT COALESCE(is_breached, false)
                  AND is_at_risk
            ) AS sla_at_risk

        FROM flags
    `, scopedValues);

    const myValues = [...scopedValues, actorId];

    const actorParam = `$${myValues.length}`;

    const myWhere = ticketWhere
        ? `${ticketWhere} AND`
        : 'WHERE';

    const myResult = await db.query(`
        SELECT COUNT(*) AS total
        FROM tickets t
        ${myWhere}
        (
            t.assigned_to = ${actorParam}
            OR t.created_by = ${actorParam}
        )
    `, myValues);

    function numeric(row) {
        return Object.fromEntries(
            Object.entries(row).map(
                ([key, value]) => [key, Number(value)]
            )
        );
    }

    const users = numeric(userResult.rows[0]);

    if (scope.actor.role !== 'super_admin') {
        delete users.super_admins;
    }

    return {
        ...(scope.actor.role === 'super_admin'
            ? {
                organizations:
                    numeric(orgResult.rows[0]),
                teams:
                    numeric(teamResult.rows[0])
            }
            : {}),

        users,

        licenses:
            numeric(licenseResult.rows[0]),

        queues: {
            ...numeric(queueResult.rows[0]),
            my_tickets:
                Number(myResult.rows[0].total)
        }
    };
}

// ============================================================
// TEAM WORKLOAD (Team Lead)
// ============================================================

const teamQuerySchema = z.object({
    organizationId: z.uuid().optional(),
    teamId: z.uuid().optional()
}).strict();

// Per-person progress for the Team Lead: how many tickets each
// member holds and where they are in the workflow.
export async function getDashboardTeam(
    actorId,
    input = {}
) {
    const filters = teamQuerySchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        true,
        async (db, scope) => {

            if (!scope.organizationId && !scope.teamId) {
                const error = new Error(
                    'Select an organization or team to view workload'
                );

                error.code = 'ORGANIZATION_REQUIRED';
                throw error;
            }

            const filterValues = [];
            const userConditions = ["u.role IN ('administrator', 'team_member')"];
            const ticketConditions = [];

            if (scope.organizationId) {
                filterValues.push(scope.organizationId);
                const param = `$${filterValues.length}`;
                userConditions.push(`u.organization_id = ${param}`);
                ticketConditions.push(`organization_id = ${param}`);
            }

            if (scope.teamId) {
                filterValues.push(scope.teamId);
                const param = `$${filterValues.length}`;
                userConditions.push(`u.team_id = ${param}`);
                ticketConditions.push(`team_id = ${param}`);
            }

            const orgWhereOnly = scope.organizationId
                ? 'organization_id = $1'
                : 'organization_id = (SELECT organization_id FROM support_teams WHERE id = $1)';

            const result = await db.query(`
                SELECT
                    u.id,
                    u.team_id,
                    u.name,
                    u.username,
                    u.role,
                    u.status,

                    COUNT(t.id) FILTER (
                        WHERE t.status NOT IN ('resolved', 'closed')
                    ) AS open,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'assigned'
                    ) AS assigned,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'in_progress'
                    ) AS in_progress,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'resolving'
                    ) AS resolving,

                    COUNT(t.id) FILTER (
                        WHERE t.status IN (
                            'waiting_client',
                            'waiting_internal'
                        )
                    ) AS waiting,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'reopened'
                    ) AS reopened,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'resolved'
                          AND (t.review_status IS NULL OR t.review_status = 'pending_review')
                    ) AS pending_review,

                    COUNT(t.id) FILTER (
                        WHERE t.status IN ('resolved', 'closed')
                    ) AS completed,

                    MAX(t.updated_at) AS last_activity_at

                FROM users u
                LEFT JOIN tickets t
                  ON t.assigned_to = u.id
                 AND t.organization_id = u.organization_id
                 AND t.team_id = u.team_id
                WHERE ${userConditions.join(' AND ')}
                GROUP BY u.id
                ORDER BY
                    (u.role = 'administrator') DESC,
                    LOWER(u.name),
                    u.id
            `, filterValues);

            const ticketTotals = await db.query(`
                SELECT
                    (
                        SELECT COUNT(*)
                        FROM tickets
                        WHERE ${orgWhereOnly}
                          AND team_id IS NULL
                          AND assigned_to IS NULL
                          AND status NOT IN ('resolved', 'closed')
                    ) AS unassigned,
                    COUNT(*) FILTER (
                        WHERE status = 'resolved'
                          AND (review_status IS NULL OR review_status = 'pending_review')
                    ) AS pending_review
                FROM tickets
                WHERE ${ticketConditions.join(' AND ')}
            `, filterValues);

            const counts = [
                'open', 'assigned', 'in_progress', 'resolving',
                'waiting', 'reopened', 'completed'
            ];

            return {
                unassigned: Number(ticketTotals.rows[0].unassigned),
                pendingReview: Number(ticketTotals.rows[0].pending_review),

                members: result.rows.map(row => ({
                    id: row.id,
                    teamId: row.team_id,
                    name: row.name,
                    username: row.username,
                    role: row.role,
                    status: row.status,
                    lastActivityAt: row.last_activity_at,
                    pendingReview: Number(row.pending_review),
                    ...Object.fromEntries(
                        counts.map(key => [
                            key === 'in_progress'
                                ? 'inProgress'
                                : key,
                            Number(row[key])
                        ])
                    )
                }))
            };
        }
    );
}

// ============================================================
// TEAM-SPECIFIC REPORTING
// ============================================================

export async function getDashboardTeams(
    actorId,
    input = {}
) {
    const filters = organizationReportSchema.parse(input);

    return withDashboardScope(
        actorId,
        filters.organizationId,
        filters.teamId,
        true,
        async (db, scope) => {
            const values = [];
            const conditions = [];

            if (scope.organizationId) {
                values.push(scope.organizationId);
                conditions.push(`st.organization_id = $${values.length}`);
            }

            if (scope.teamId) {
                values.push(scope.teamId);
                conditions.push(`st.id = $${values.length}`);
            }

            const where = conditions.length
                ? `WHERE ${conditions.join(' AND ')}`
                : '';

            const count = await db.query(`
                SELECT COUNT(*)::int AS total
                FROM support_teams st
                ${where}
            `, values);

            const total = count.rows[0].total;

            values.push(filters.limit);
            const limitParam = `$${values.length}`;

            values.push((filters.page - 1) * filters.limit);
            const offsetParam = `$${values.length}`;

            const result = await db.query(`
                WITH selected AS (
                    SELECT
                        st.id,
                        st.organization_id,
                        o.name AS organization_name,
                        st.name,
                        st.status
                    FROM support_teams st
                    JOIN organizations o
                        ON o.id = st.organization_id
                    ${where}
                    ORDER BY o.name, st.name, st.id
                    LIMIT ${limitParam}
                    OFFSET ${offsetParam}
                )
                SELECT
                    s.id,
                    s.organization_id,
                    s.organization_name,
                    s.name,
                    s.status,

                    lead.id AS lead_id,
                    lead.name AS lead_name,

                    (
                        SELECT COUNT(*)::int
                        FROM users m
                        WHERE m.team_id = s.id
                          AND m.organization_id = s.organization_id
                          AND m.role = 'team_member'
                    ) AS member_count,

                    (
                        SELECT COUNT(*)::int
                        FROM users c
                        WHERE c.team_id = s.id
                          AND c.organization_id = s.organization_id
                          AND c.role = 'client'
                    ) AS client_count,

                    COUNT(t.id)::int AS total_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status NOT IN ('resolved', 'closed')
                    )::int AS open_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.assigned_to IS NULL
                          AND t.status NOT IN ('resolved', 'closed')
                    )::int AS unassigned_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.assigned_to IS NOT NULL
                          AND t.status NOT IN ('resolved', 'closed')
                    )::int AS assigned_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'resolved'
                          AND (t.review_status IS NULL OR t.review_status = 'pending_review')
                    )::int AS pending_review_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status = 'reopened'
                    )::int AS reopened_tickets,

                    COUNT(t.id) FILTER (
                        WHERE t.status IN ('resolved', 'closed')
                    )::int AS completed_tickets,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.first_response_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.first_response_at >= t.created_at
                        ), 2
                    ) AS avg_response_minutes,

                    ROUND(
                        AVG(
                            EXTRACT(EPOCH FROM (
                                t.resolved_at - t.created_at
                            )) / 60
                        ) FILTER (
                            WHERE t.resolved_at >= t.created_at
                        ), 2
                    ) AS avg_resolution_minutes
                FROM selected s
                LEFT JOIN users lead
                    ON lead.team_id = s.id
                   AND lead.organization_id = s.organization_id
                   AND lead.role = 'administrator'
                LEFT JOIN tickets t
                    ON t.team_id = s.id
                   AND t.organization_id = s.organization_id
                GROUP BY
                    s.id,
                    s.organization_id,
                    s.organization_name,
                    s.name,
                    s.status,
                    lead.id,
                    lead.name
                ORDER BY s.organization_name, s.name, s.id
            `, values);

            return {
                teams: result.rows.map(row => ({
                    id: row.id,
                    organizationId: row.organization_id,
                    organizationName: row.organization_name,
                    name: row.name,
                    status: row.status,
                    leadId: row.lead_id,
                    leadName: row.lead_name,
                    memberCount: row.member_count,
                    clientCount: row.client_count,
                    totalTickets: row.total_tickets,
                    openTickets: row.open_tickets,
                    unassignedTickets: row.unassigned_tickets,
                    assignedTickets: row.assigned_tickets,
                    pendingReviewTickets: row.pending_review_tickets,
                    reopenedTickets: row.reopened_tickets,
                    completedTickets: row.completed_tickets,
                    averageResponseMinutes:
                        row.avg_response_minutes === null
                            ? null
                            : Number(row.avg_response_minutes),
                    averageResolutionMinutes:
                        row.avg_resolution_minutes === null
                            ? null
                            : Number(row.avg_resolution_minutes)
                })),
                pagination: {
                    page: filters.page,
                    limit: filters.limit,
                    total,
                    totalPages: Math.ceil(total / filters.limit)
                }
            };
        }
    );
}
