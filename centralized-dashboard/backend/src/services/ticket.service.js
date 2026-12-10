import { rollbackTransaction } from '../utils/database-transaction.js';
const failedTransactionClients = new WeakMap();

import {
    reserveUpload,
    renewUploadLease,
    lockUploadTracking,
    completeUploadTracking,
    scheduleUploadCleanup
} from './attachment-upload-tracking.service.js';

import {
    scanAttachmentBatch
} from './malware-scanner.service.js';

import pool from '../config/database.js';

import {
    createTicketSchema,
    ticketIdSchema,
    ticketTeamSchema
} from '../validators/ticket.validator.js';

import {
    createNotification
} from './notification.service.js';

import {
    ASSIGNABLE_ROLES,
    actorCanReadInternalTicketContent,
    actorOwnsTicket,
    isKnownRole,
    ticketAccessCondition
} from '../utils/roles.js';


function serviceError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}


// Create a new service desk ticket.

export async function createTicket(actorId, input) {

    const { id } = ticketIdSchema.parse({
        id: actorId
    });

    const data = createTicketSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        // Identify the authenticated user's organization and role.

        const identityResult = await db.query(`
            SELECT id, role, organization_id, team_id
            FROM users
            WHERE id = $1
        `, [id]);

        if (identityResult.rowCount !== 1) {
            throw serviceError(
                'ACCESS_DENIED',
                'Ticket creation access denied'
            );
        }

        const organizationId =
            identityResult.rows[0].organization_id;
        const actorRole =
            identityResult.rows[0].role;
        const teamId =
            identityResult.rows[0].team_id;

        if (!organizationId || (actorRole === 'administrator' && !teamId)) {
            throw serviceError(
                'ACCESS_DENIED',
                'An active organization account is required to create tickets'
            );
        }


        // Lock the organization (and support team for Team Leads) before checking account and license.

        const organizationResult = await db.query(`
            SELECT id, name, status
            FROM organizations
            WHERE id = $1
            FOR SHARE
        `, [organizationId]);

        if (
            organizationResult.rowCount !== 1 ||
            organizationResult.rows[0].status !== 'active'
        ) {
            throw serviceError(
                'ORGANIZATION_INACTIVE',
                'Organization is not active'
            );
        }

        if (actorRole === 'administrator') {
            const teamResult = await db.query(`
                SELECT id, status
                FROM support_teams
                WHERE id = $1
                  AND organization_id = $2
                FOR SHARE
            `, [teamId, organizationId]);

            if (
                teamResult.rowCount !== 1 ||
                teamResult.rows[0].status !== 'active'
            ) {
                throw serviceError(
                    'TEAM_INACTIVE',
                    'Support team is not active'
                );
            }
        }


        // Revalidate the actor inside the transaction.

        const actorResult = await db.query(`
            SELECT
                id,
                name,
                role,
                organization_id,
                team_id,
                status,
                must_change_password
            FROM users
            WHERE id = $1
            FOR SHARE
        `, [id]);

        const actor = actorResult.rows[0];

        if (
            !actor ||
            actor.status !== 'active' ||
            actor.must_change_password ||
            actor.organization_id !== organizationId ||
            (actor.role === 'administrator' && actor.team_id !== teamId) ||
            !['administrator', 'client'].includes(actor.role)
        ) {
            throw serviceError(
                'ACCESS_DENIED',
                'Ticket creation access denied'
            );
        }


        // Validate the organization license.

        const licenseResult = await db.query(`
            SELECT
                id,
                starts_at,
                expires_at,
                is_suspended
            FROM organization_licenses
            WHERE organization_id = $1
            FOR SHARE
        `, [organizationId]);

        if (licenseResult.rowCount !== 1) {
            throw serviceError(
                'LICENSE_NOT_FOUND',
                'Organization license not found'
            );
        }

        const licenseStatus = await db.query(`
            SELECT
                CASE
                    WHEN is_suspended THEN 'suspended'
                    WHEN starts_at > clock_timestamp()
                        THEN 'scheduled'
                    WHEN expires_at <= clock_timestamp()
                        THEN 'expired'
                    ELSE 'active'
                END AS status
            FROM organization_licenses
            WHERE organization_id = $1
        `, [organizationId]);

        const status = licenseStatus.rows[0].status;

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


        // Retrieve the active SLA policy for this priority.

        const slaResult = await db.query(`
            SELECT
                id,
                first_response_minutes,
                resolution_minutes,
                warning_percentage,
                pause_on_waiting_client
            FROM sla_policies
            WHERE organization_id = $1
              AND priority = $2
              AND is_active = TRUE
            FOR SHARE
        `, [
            organizationId,
            data.priority
        ]);

        const sla = slaResult.rows[0] || null;


        // Create the ticket and snapshot the SLA policy.

        const ticketResult = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp() AS created
            )
            INSERT INTO tickets (
                organization_id,
                team_id,
                created_by,
                subject,
                description,
                category,
                priority,
                impact,
                status,
                sla_policy_id,
                sla_first_response_minutes,
                sla_resolution_minutes,
                sla_warning_percentage,
                sla_pause_on_waiting_client,
                first_response_due_at,
                resolution_due_at,
                created_at,
                updated_at
            )
            SELECT
                $1,
                NULL,
                $2,
                $3,
                $4,
                $5,
                $6,
                $7,
                'new',
                $8,
                $9,
                $10,
                $11,
                $12,
                created + make_interval(mins => $9::integer),
                created + make_interval(mins => $10::integer),
                created,
                created
            FROM ticket_clock

            RETURNING
                id,
                organization_id,
                team_id,
                ticket_number,
                created_by,
                assigned_to,
                assigned_by,
                assigned_at,
                subject,
                description,
                category,
                priority,
                impact,
                status,
                sla_policy_id,
                first_response_due_at,
                resolution_due_at,
                version,
                created_at,
                updated_at
        `, [
            organizationId,
            actor.id,
            data.subject,
            data.description,
            data.category ?? null,
            data.priority,
            data.impact,
            sla?.id ?? null,
            sla?.first_response_minutes ?? null,
            sla?.resolution_minutes ?? null,
            sla?.warning_percentage ?? null,
            sla?.pause_on_waiting_client ?? null
        ]);

        const ticket = ticketResult.rows[0];


        // Record ticket history.

        const history = {
            status: ticket.status,
            priority: ticket.priority,
            impact: ticket.impact,
            ticketNumber: ticket.ticket_number,
            teamId: null,
            sharedQueue: true
        };

        await db.query(`
            INSERT INTO ticket_history (
                organization_id,
                ticket_id,
                performed_by,
                action,
                new_values
            )
            VALUES (
                $1, $2, $3,
                'ticket_created',
                $4::jsonb
            )
        `, [
            organizationId,
            ticket.id,
            actor.id,
            JSON.stringify(history)
        ]);


        // Record the platform audit event.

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
                $1, $2,
                'ticket_created',
                'ticket',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticket.id,
            JSON.stringify(history)
        ]);


        // Notify all eligible active Team Leads in the organization's shared queue.

        const administrators = await db.query(`
            SELECT u.id
            FROM users u
            JOIN support_teams st
              ON st.id = u.team_id
             AND st.organization_id = u.organization_id
            WHERE u.organization_id = $1
              AND u.role = 'administrator'
              AND u.status = 'active'
              AND st.status = 'active'
              AND u.id <> $2
        `, [
            organizationId,
            actor.id
        ]);

        let notificationsCreated = 0;

        for (const administrator of administrators.rows) {

            const notification = await createNotification({
                organizationId,
                userId: administrator.id,
                ticketId: ticket.id,
                type: 'ticket_created',
                title: `New ticket #${ticket.ticket_number}`,
                message: `A new ${ticket.priority} priority ticket has been submitted.`,
                deduplicationKey: `ticket:${ticket.id}:created`
            }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }


        await db.query('COMMIT');

        return {
            ticket,
            slaApplied: Boolean(sla),
            notificationsCreated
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

import {
    ticketListSchema,
    ticketOrganizationSchema
} from '../validators/ticket.validator.js';


// Verify ticket read access.

export async function getTicketReadScope(
    db,
    actorId,
    requestedOrganizationId = null,
    requestedTeamId = null
) {
    const result = await db.query(`
        SELECT
            id,
            role,
            organization_id,
            team_id,
            status,
            must_change_password
        FROM users
        WHERE id = $1
    `, [actorId]);

    const actor = result.rows[0];

    if (
        !actor ||
        actor.status !== 'active' ||
        actor.must_change_password ||
        !isKnownRole(actor.role)
    ) {
        throw serviceError(
            'ACCESS_DENIED',
            'Ticket access denied'
        );
    }

    if (actor.role === 'super_admin') {
        return {
            actor,
            organizationId: requestedOrganizationId,
            teamId: requestedTeamId,
            licenseStatus: null,
            readOnly: false
        };
    }

    if (
        !actor.organization_id ||
        (actor.role !== 'client' && !actor.team_id)
    ) {
        throw serviceError(
            'ACCESS_DENIED',
            'Organization and team membership is required'
        );
    }

    if (
        requestedOrganizationId &&
        requestedOrganizationId !== actor.organization_id
    ) {
        throw serviceError(
            'ORGANIZATION_ACCESS_DENIED',
            'Organization access denied'
        );
    }

    if (
        requestedTeamId &&
        requestedTeamId !== actor.team_id
    ) {
        throw serviceError(
            'TEAM_ACCESS_DENIED',
            'Support team access denied'
        );
    }

    const organization = await db.query(`
        SELECT status
        FROM organizations
        WHERE id = $1
    `, [actor.organization_id]);

    if (
        organization.rowCount !== 1 ||
        organization.rows[0].status !== 'active'
    ) {
        throw serviceError(
            'ORGANIZATION_INACTIVE',
            'Organization is not active'
        );
    }

    if (actor.role !== 'client') {
        const team = await db.query(`
            SELECT status
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
        `, [actor.team_id, actor.organization_id]);

        if (
            team.rowCount !== 1 ||
            team.rows[0].status !== 'active'
        ) {
            throw serviceError(
                'TEAM_INACTIVE',
                'Support team is not active'
            );
        }
    }

    const license = await db.query(`
        SELECT license_status
        FROM organization_license_status
        WHERE organization_id = $1
    `, [actor.organization_id]);

    if (license.rowCount !== 1) {
        throw serviceError(
            'LICENSE_NOT_FOUND',
            'Organization license not found'
        );
    }

    const licenseStatus =
        license.rows[0].license_status;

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
        !['active', 'expiring_soon', 'expired']
            .includes(licenseStatus)
    ) {
        throw serviceError(
            'LICENSE_ACCESS_DENIED',
            'License access denied'
        );
    }

    return {
        actor,
        organizationId: actor.organization_id,
        teamId: actor.role === 'team_member'
            ? actor.team_id
            : requestedTeamId,
        licenseStatus,
        readOnly: licenseStatus === 'expired'
    };
}


// List tickets with secure filtering and pagination.

export async function listTickets(
    actorId,
    input = {},
    requestedOrganizationId = null,
    requestedTeamId = null
) {
    const { id } = ticketIdSchema.parse({
        id: actorId
    });

    const filters = ticketListSchema.parse(input);

    if (requestedOrganizationId !== null) {
        ticketOrganizationSchema.parse({
            organizationId: requestedOrganizationId
        });
    }

    if (requestedTeamId !== null) {
        ticketTeamSchema.parse({
            teamId: requestedTeamId
        });
    }

    const db = await pool.connect();

    try {
        await db.query(`
            BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY
        `);

        const scope = await getTicketReadScope(
            db,
            id,
            requestedOrganizationId,
            requestedTeamId ?? filters.teamId ?? null
        );

        const { actor } = scope;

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

        if (scope.teamId) {
            conditions.push(
                `t.team_id = ${parameter(scope.teamId)}`
            );
        }

        // Row-level access by role (default deny):
        //   client       only tickets they created
        //   team member  only tickets assigned to them
        //   team lead    the whole organization

        const accessCondition = ticketAccessCondition(
            actor,
            parameter
        );

        if (accessCondition) {
            conditions.push(accessCondition);
        }

        if (actor.role === 'client') {

            const allowedQueues = [
                'all',
                'my_tickets',
                'in_progress',
                'resolving',
                'waiting_client',
                'waiting_internal',
                'resolved',
                'reopened',
                'closed'
            ];

            if (
                !allowedQueues.includes(filters.queue) ||
                filters.assignedTo !== undefined ||
                filters.createdBy !== undefined
            ) {
                throw serviceError(
                    'ACCESS_DENIED',
                    'Management filters are restricted'
                );
            }
        }

        // Team members work a personal queue: no unassigned pool and
        // no filtering by another person.

        if (actor.role === 'team_member') {

            if (
                filters.queue === 'unassigned' ||
                filters.queue === 'my_team' ||
                filters.queue === 'other_teams' ||
                filters.queue === 'pending_review' ||
                filters.assignedTo !== undefined ||
                filters.createdBy !== undefined
            ) {
                throw serviceError(
                    'ACCESS_DENIED',
                    'Management filters are restricted'
                );
            }
        }


        // Search ticket number, subject and description.

        if (filters.search) {
            // Preserve literal substring matching while
            // enabling PostgreSQL trigram index searches.
            const escapedSearch = filters.search
                .toLowerCase()
                .replace(/[!%_]/g, character => `!${character}`);

            const search = parameter(`%${escapedSearch}%`);

            conditions.push(`
                (
                    LOWER(t.subject) LIKE ${search} ESCAPE '!'
                    OR
                    LOWER(t.description) LIKE ${search} ESCAPE '!'
                    OR
                    t.ticket_number::text LIKE ${search} ESCAPE '!'
                )
            `);
        }


        // Standard filters.

        for (const field of [
            'status',
            'priority',
            'impact'
        ]) {
            if (filters[field] !== 'all') {
                conditions.push(
                    `t.${field} = ${parameter(filters[field])}`
                );
            }
        }

        if (filters.category !== undefined) {
            conditions.push(
                `LOWER(t.category) = LOWER(${parameter(filters.category)})`
            );
        }

        if (filters.assignedTo) {
            conditions.push(
                `t.assigned_to = ${parameter(filters.assignedTo)}`
            );
        }

        if (filters.createdBy) {
            conditions.push(
                `t.created_by = ${parameter(filters.createdBy)}`
            );
        }


        // SLA queue conditions.

        const effectiveClock = `
            CASE
                WHEN t.sla_paused_at IS NOT NULL
                THEN t.sla_paused_at
                ELSE NOW()
            END
        `;

        const responsePending = `
            t.first_response_at IS NULL
            AND t.first_response_due_at IS NOT NULL
        `;

        const resolutionPending = `
            t.resolved_at IS NULL
            AND t.resolution_due_at IS NOT NULL
        `;

        const responseBreached = `
            (
                ${responsePending}
                AND (${effectiveClock})
                    >= t.first_response_due_at
            )
        `;

        const resolutionBreached = `
            (
                ${resolutionPending}
                AND (${effectiveClock})
                    >= t.resolution_due_at
            )
        `;

        const breached = `
            (
                ${responseBreached}
                OR ${resolutionBreached}
            )
        `;

        const responseWarning = `
            (
                ${responsePending}
                AND t.sla_first_response_minutes IS NOT NULL
                AND t.sla_warning_percentage IS NOT NULL
                AND (${effectiveClock}) >=
                    t.first_response_due_at -
                    (
                        t.sla_first_response_minutes
                        * INTERVAL '1 minute'
                        * (100 - t.sla_warning_percentage)
                        / 100.0
                    )
            )
        `;

        const resolutionWarning = `
            (
                ${resolutionPending}
                AND t.sla_resolution_minutes IS NOT NULL
                AND t.sla_warning_percentage IS NOT NULL
                AND (${effectiveClock}) >=
                    t.resolution_due_at -
                    (
                        t.sla_resolution_minutes
                        * INTERVAL '1 minute'
                        * (100 - t.sla_warning_percentage)
                        / 100.0
                    )
            )
        `;


        // Ticket queues.

        switch (filters.queue) {
            case 'unassigned':
                conditions.push('t.team_id IS NULL AND t.assigned_to IS NULL');
                break;

            case 'assigned':
                conditions.push('t.team_id IS NOT NULL AND t.assigned_to IS NOT NULL');
                break;

            case 'my_team':
                if (actor.role === 'administrator') {
                    conditions.push(`t.team_id = ${parameter(actor.team_id)}`);
                } else if (actor.role === 'super_admin' && scope.teamId) {
                    conditions.push(`t.team_id = ${parameter(scope.teamId)}`);
                }
                break;

            case 'other_teams':
                if (actor.role === 'administrator') {
                    conditions.push(
                        `t.team_id IS NOT NULL AND t.team_id <> ${parameter(actor.team_id)}`
                    );
                }
                break;

            case 'my_tickets':
                if (actor.role === 'client') {
                    conditions.push(
                        `t.created_by = ${parameter(actor.id)}`
                    );
                } else {
                    const user = parameter(actor.id);

                    conditions.push(`
                        (
                            t.assigned_to = ${user}
                            OR t.created_by = ${user}
                        )
                    `);
                }
                break;

            case 'pending_review':
                if (actor.role === 'administrator') {
                    conditions.push(`t.team_id = ${parameter(actor.team_id)}`);
                }
                conditions.push(`
                    t.status = 'resolved'
                    AND (
                        t.review_status IS NULL
                        OR t.review_status = 'pending_review'
                    )
                `);
                break;

            case 'in_progress':
            case 'resolving':
            case 'waiting_client':
            case 'waiting_internal':
            case 'resolved':
            case 'reopened':
            case 'closed':
                conditions.push(
                    `t.status = ${parameter(filters.queue)}`
                );
                break;

            case 'sla_at_risk':
                conditions.push(`
                    t.status NOT IN ('resolved', 'closed')
                    AND t.sla_paused_at IS NULL
                    AND NOT ${breached}
                    AND (
                        ${responseWarning}
                        OR ${resolutionWarning}
                    )
                `);
                break;

            case 'sla_breached':
                conditions.push(`
                    t.status NOT IN ('resolved', 'closed')
                    AND ${breached}
                `);
                break;
        }


        const where = conditions.length
            ? `WHERE ${conditions.join(' AND ')}`
            : '';


        // Count matching records.

        const count = await db.query(`
            SELECT COUNT(*) AS total
            FROM tickets t
            ${where}
        `, values);

        const total = Number(count.rows[0].total);


        // Allowlisted sorting.

        const sortFields = {
            ticketNumber: 't.ticket_number',
            subject: 'LOWER(t.subject)',
            priority: `
                CASE t.priority
                    WHEN 'low' THEN 1
                    WHEN 'medium' THEN 2
                    WHEN 'high' THEN 3
                    WHEN 'critical' THEN 4
                END
            `,
            impact: `
                CASE t.impact
                    WHEN 'low' THEN 1
                    WHEN 'medium' THEN 2
                    WHEN 'high' THEN 3
                END
            `,
            status: 't.status',
            createdAt: 't.created_at',
            updatedAt: 't.updated_at'
        };

        const sortField = sortFields[filters.sortBy];

        const sortOrder =
            filters.sortOrder === 'asc'
                ? 'ASC'
                : 'DESC';

        const offset =
            (filters.page - 1) * filters.limit;

        const limitParam = parameter(filters.limit);
        const offsetParam = parameter(offset);


        // Explicit safe ticket projection.

        const result = await db.query(`
            SELECT
                t.id,
                t.organization_id,
                o.name AS organization_name,
                o.code AS organization_code,
                t.team_id,
                st.name AS team_name,
                t.ticket_number,
                t.subject,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.review_status,
                t.created_by,
                creator.name AS creator_name,
                t.assigned_to,
                assignee.name AS assignee_name,
                t.assigned_by,
                assigned_by_user.name AS assigned_by_name,
                t.assigned_at,
                t.first_response_due_at,
                t.resolution_due_at,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.version,
                t.created_at,
                t.updated_at,

                CASE
                    WHEN t.status IN ('resolved', 'closed')
                        THEN 'completed'
                    WHEN t.sla_policy_id IS NULL
                        THEN 'not_configured'
                    WHEN ${breached}
                        THEN 'breached'
                    WHEN t.sla_paused_at IS NOT NULL
                        THEN 'paused'
                    WHEN (
                        ${responseWarning}
                        OR ${resolutionWarning}
                    )
                        THEN 'at_risk'
                    ELSE 'on_track'
                END AS sla_status

            FROM tickets t

            JOIN organizations o
                ON o.id = t.organization_id

            LEFT JOIN support_teams st
                ON st.id = t.team_id
                AND st.organization_id = t.organization_id

            JOIN users creator
                ON creator.id = t.created_by
                AND creator.organization_id = t.organization_id

            LEFT JOIN users assignee
                ON assignee.id = t.assigned_to
                AND assignee.organization_id = t.organization_id
                AND assignee.team_id = t.team_id

            LEFT JOIN users assigned_by_user
                ON assigned_by_user.id = t.assigned_by
                AND assigned_by_user.organization_id = t.organization_id

            ${where}

            ORDER BY
                ${sortField} ${sortOrder}${['createdAt', 'priority'].includes(filters.sortBy) ? '' : ' NULLS LAST'},
                t.id ${sortOrder}

            LIMIT ${limitParam}
            OFFSET ${offsetParam}

        `, values);

        await db.query('COMMIT');

        const totalPages = Math.ceil(
            total / filters.limit
        );

        return {
            tickets: result.rows,

            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages,
                hasNextPage: filters.page < totalPages,
                hasPreviousPage: filters.page > 1
            },

            access: {
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly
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

// Retrieve an individual ticket with secure access control.

export async function getTicketDetails(actorId, ticketId) {

    const actorIdentity = ticketIdSchema.parse({
        id: actorId
    });

    const ticketIdentity = ticketIdSchema.parse({
        id: ticketId
    });

    const db = await pool.connect();

    try {

        await db.query(`
            BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY
        `);

        const scope = await getTicketReadScope(
            db,
            actorIdentity.id
        );

        const { actor } = scope;

        const values = [ticketIdentity.id];

        const conditions = [
            't.id = $1'
        ];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }


        // Restrict organization-level access.

        if (scope.organizationId) {
            conditions.push(
                `t.organization_id = ${parameter(scope.organizationId)}`
            );
        }


        // Clients reach only tickets they created; team members
        // only tickets currently assigned to them.

        const accessCondition = ticketAccessCondition(
            actor,
            parameter
        );

        if (accessCondition) {
            conditions.push(accessCondition);
        }


        const result = await db.query(`
            SELECT
                t.id,
                t.organization_id,
                o.name AS organization_name,
                o.code AS organization_code,
                t.team_id,
                st.name AS team_name,

                t.ticket_number,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,

                t.created_by,
                creator.name AS creator_name,

                t.assigned_to,
                assignee.name AS assignee_name,
                t.assigned_by,
                assigned_by_user.name AS assigned_by_name,
                t.assigned_at,

                t.resolution,
                t.resolved_by,
                t.review_status,
                t.reviewed_by,
                t.reviewed_at,
                t.review_reason,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,

                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,

                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,

                t.sla_paused_at,
                t.sla_paused_seconds,

                t.version,
                t.created_at,
                t.updated_at

            FROM tickets t

            JOIN organizations o
                ON o.id = t.organization_id

            LEFT JOIN support_teams st
                ON st.id = t.team_id
                AND st.organization_id = t.organization_id

            JOIN users creator
                ON creator.id = t.created_by
                AND creator.organization_id = t.organization_id

            LEFT JOIN users assignee
                ON assignee.id = t.assigned_to
                AND assignee.organization_id = t.organization_id
                AND assignee.team_id = t.team_id

            LEFT JOIN users assigned_by_user
                ON assigned_by_user.id = t.assigned_by
                AND assigned_by_user.organization_id = t.organization_id

            WHERE ${conditions.join(' AND ')}

        `, values);


        // Return the same error for missing and inaccessible tickets.

        if (result.rowCount !== 1) {
            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }

        const ticket = result.rows[0];
        const canReadInternal = actorCanReadInternalTicketContent(
            actor,
            ticket
        );

        // Count only authorized conversation records.

        const messageConditions = [
            'organization_id = $1',
            'ticket_id = $2'
        ];

        if (!canReadInternal) {
            messageConditions.push(
                "visibility = 'public'"
            );
        }

        const messages = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM ticket_messages
            WHERE ${messageConditions.join(' AND ')}
        `, [
            ticket.organization_id,
            ticket.id
        ]);


        // Count only authorized attachments.

        const attachmentConditions = [
            'a.organization_id = $1',
            'a.ticket_id = $2'
        ];

        if (!canReadInternal) {
            attachmentConditions.push(
                "a.visibility = 'public'"
            );

            attachmentConditions.push(`
                (
                    a.message_id IS NULL
                    OR EXISTS (
                        SELECT 1
                        FROM ticket_messages m
                        WHERE m.id = a.message_id
                          AND m.organization_id = a.organization_id
                          AND m.ticket_id = a.ticket_id
                          AND m.visibility = 'public'
                    )
                )
            `);
        }

        const attachments = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM attachments a
            WHERE ${attachmentConditions.join(' AND ')}
        `, [
            ticket.organization_id,
            ticket.id
        ]);


        await db.query('COMMIT');

        const isOwningTeam = Boolean(
            actor.role === 'administrator' &&
            ticket.team_id &&
            actor.team_id === ticket.team_id
        );
        const canClaim = Boolean(
            actor.role === 'administrator' &&
            !ticket.team_id &&
            !ticket.assigned_to
        );
        const canManage = Boolean(
            isOwningTeam ||
            canClaim ||
            (actor.role === 'team_member' && ticket.assigned_to === actor.id && ticket.team_id === actor.team_id) ||
            (actor.role === 'client' && ticket.created_by === actor.id)
        );

        return {

            ticket,

            activity: {
                messageCount: messages.rows[0].total,
                attachmentCount: attachments.rows[0].total
            },

            access: {
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly,
                isOwningTeam,
                canClaim,
                canManage,
                canReadInternal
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

// Authorize and lock a ticket for transactional updates.

async function lockTicketForWrite(
    db,
    actorId,
    ticketId,
    allowedRoles = ['administrator'],
    { allowSharedClaim = false } = {}
) {

    const identity = await db.query(`
        SELECT id, role, organization_id, team_id,
               status, must_change_password
        FROM users
        WHERE id = $1
    `, [actorId]);

    const initialActor = identity.rows[0];

    if (
        !initialActor ||
        initialActor.status !== 'active' ||
        initialActor.must_change_password ||
        !allowedRoles.includes(initialActor.role)
    ) {
        throw serviceError(
            'ACCESS_DENIED',
            'Ticket modification denied'
        );
    }

    const target = await db.query(`
        SELECT organization_id, team_id, created_by, assigned_to
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    const initialTicket = target.rows[0];

    if (
        !initialTicket ||
        (
            initialActor.role !== 'super_admin' &&
            initialActor.organization_id !== initialTicket.organization_id
        )
    ) {
        throw serviceError(
            'TICKET_NOT_FOUND',
            'Ticket not found'
        );
    }

    if (initialActor.role === 'team_member') {
        if (
            !initialActor.team_id ||
            initialTicket.team_id !== initialActor.team_id ||
            initialTicket.assigned_to !== initialActor.id
        ) {
            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }
    } else if (initialActor.role === 'client') {
        if (initialTicket.created_by !== initialActor.id) {
            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }
    } else if (initialActor.role === 'administrator') {
        if (!initialActor.team_id) {
            throw serviceError(
                'ACCESS_DENIED',
                'Support team membership is required'
            );
        }
        if (
            !allowSharedClaim &&
            (!initialTicket.team_id || initialTicket.team_id !== initialActor.team_id)
        ) {
            throw serviceError(
                'ACCESS_DENIED',
                initialTicket.team_id
                    ? 'Only the owning Team Lead can modify this ticket'
                    : 'Claim and assign this ticket to your team before modifying it'
            );
        }
    }

    const organizationId =
        initialTicket.organization_id;
    const lockTeamId = initialActor.role === 'administrator'
        ? initialActor.team_id
        : initialTicket.team_id;


    // Lock organization and active support team before user and license records.

    const organization = await db.query(`
        SELECT id, status
        FROM organizations
        WHERE id = $1
        FOR SHARE
    `, [organizationId]);

    if (
        organization.rowCount !== 1 ||
        organization.rows[0].status !== 'active'
    ) {
        throw serviceError(
            'ORGANIZATION_INACTIVE',
            'Organization is not active'
        );
    }

    if (lockTeamId) {
        const team = await db.query(`
            SELECT id, status
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
            FOR SHARE
        `, [lockTeamId, organizationId]);

        if (
            team.rowCount !== 1 ||
            team.rows[0].status !== 'active'
        ) {
            throw serviceError(
                'TEAM_INACTIVE',
                'Support team is not active'
            );
        }
    }


    // Revalidate actor after acquiring organization and team locks.

    const actorResult = await db.query(`
        SELECT id, role, organization_id, team_id,
               status, must_change_password
        FROM users
        WHERE id = $1
        FOR SHARE
    `, [actorId]);

    const actor = actorResult.rows[0];

    if (
        !actor ||
        actor.status !== 'active' ||
        actor.must_change_password ||
        !allowedRoles.includes(actor.role)
    ) {
        throw serviceError(
            'ACCESS_DENIED',
            'Ticket modification denied'
        );
    }

    if (
        actor.role !== 'super_admin' &&
        actor.organization_id !== organizationId
    ) {
        throw serviceError(
            'TICKET_NOT_FOUND',
            'Ticket not found'
        );
    }


    // Lock the target organization license.

    const license = await db.query(`
        SELECT id
        FROM organization_licenses
        WHERE organization_id = $1
        FOR SHARE
    `, [organizationId]);

    if (license.rowCount !== 1) {
        throw serviceError(
            'LICENSE_NOT_FOUND',
            'Organization license not found'
        );
    }

    const licenseState = await db.query(`
        SELECT CASE
            WHEN is_suspended THEN 'suspended'
            WHEN starts_at > clock_timestamp()
                THEN 'scheduled'
            WHEN expires_at <= clock_timestamp()
                THEN 'expired'
            ELSE 'active'
        END AS status
        FROM organization_licenses
        WHERE id = $1
    `, [license.rows[0].id]);

    const licenseStatus = licenseState.rows[0].status;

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

    if (licenseStatus === 'expired') {
        throw serviceError(
            'LICENSE_EXPIRED',
            'Organization license is read-only'
        );
    }


    // Serialize changes to the individual ticket.

    const result = await db.query(`
        SELECT
            id,
            organization_id,
            team_id,
            ticket_number,
            created_by,
            assigned_to,
            assigned_by,
            assigned_at,
            subject,
            description,
            category,
            priority,
            impact,
            status,
            resolution,
            resolved_by,
            review_status,
            reviewed_by,
            reviewed_at,
            review_reason,
            first_response_at,
            resolved_at,
            closed_at,
            reopen_count,
            sla_policy_id,
            first_response_due_at,
            resolution_due_at,
            sla_first_response_minutes,
            sla_resolution_minutes,
            sla_warning_percentage,
            sla_pause_on_waiting_client,
            sla_paused_at,
            sla_paused_seconds,
            version,
            created_at,
            updated_at
        FROM tickets
        WHERE id = $1
          AND organization_id = $2
        FOR UPDATE
    `, [ticketId, organizationId]);

    const ticket = result.rows[0];

    if (!ticket) {
        throw serviceError(
            'TICKET_NOT_FOUND',
            'Ticket not found'
        );
    }

    // Ownership is checked again against the locked row:
    //   - Shared claim checks version & ownership inside assignTicket after lock
    //   - Other writes require owning team / assigned member / creator client

    if (!allowSharedClaim && !actorOwnsTicket(actor, ticket)) {
        if (actor.role === 'administrator') {
            throw serviceError(
                'ACCESS_DENIED',
                ticket.team_id
                    ? 'Only the owning Team Lead can modify this ticket'
                    : 'Claim and assign this ticket to your team before modifying it'
            );
        }
        throw serviceError(
            'TICKET_NOT_FOUND',
            'Ticket not found'
        );
    }

    // LICENSE_RECHECK_AFTER_TICKET_LOCK

    const finalLicense = await db.query(`
        SELECT
            expires_at > clock_timestamp() AS valid
        FROM organization_licenses
        WHERE id = $1
    `, [license.rows[0].id]);

    if (
        finalLicense.rowCount !== 1 ||
        !finalLicense.rows[0].valid
    ) {
        throw serviceError(
            'LICENSE_EXPIRED',
            'Organization license is read-only'
        );
    }

    return {
        actor,
        ticket,
        organizationId,
        teamId: ticket.team_id ?? actor.team_id
    };
}


// Prevent stale updates from overwriting newer changes.


async function preservePendingSlaBreaches(
    db, ticketId, organizationId
) {
    await db.query(`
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
            'breached',
            timer.deadline,
            jsonb_build_object(
                'source', 'historical_preservation',
                'version', t.version,
                'reopenCount', t.reopen_count
            )
        FROM tickets t
        CROSS JOIN LATERAL (
            VALUES
                (
                    'first_response',
                    t.first_response_due_at,
                    t.first_response_at
                ),
                (
                    'resolution',
                    t.resolution_due_at,
                    t.resolved_at
                )
        ) AS timer(
            sla_type, deadline, completed_at
        )
        WHERE t.id = $1
          AND t.organization_id = $2
          AND t.status NOT IN ('resolved', 'closed')
          AND timer.completed_at IS NULL
          AND timer.deadline IS NOT NULL
          AND COALESCE(
              t.sla_paused_at,
              clock_timestamp()
          ) > timer.deadline
        ON CONFLICT DO NOTHING
    `, [ticketId, organizationId]);
}

// SLA_HISTORICAL_PRESERVATION_V2

// Active Team Lead of a support team.

async function getTeamLeadIds(db, organizationId, teamId) {

    const result = await db.query(`
        SELECT id
        FROM users
        WHERE organization_id = $1
          AND team_id = $2
          AND role = 'administrator'
          AND status = 'active'
    `, [organizationId, teamId]);

    return result.rows.map(row => row.id);
}

function assertTicketVersion(ticket, expectedVersion) {

    if (ticket.version !== expectedVersion) {
        throw serviceError(
            'VERSION_CONFLICT',
            'Ticket has changed. Refresh and try again.'
        );
    }
}

import {
    assignTicketSchema
} from '../validators/ticket.validator.js';


// Assign a ticket to its organization's administrator.

export async function assignTicket(actorId, ticketId, input) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = assignTicketSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            ['administrator'],
            { allowSharedClaim: true }
        );

        assertTicketVersion(ticket, data.version);

        if (ticket.team_id && ticket.team_id !== actor.team_id) {
            throw serviceError(
                'ACCESS_DENIED',
                'Only the owning Team Lead can reassign this ticket'
            );
        }

        const teamId = actor.team_id;

        // Completed tickets must be reopened before assignment.

        if (['resolved', 'closed'].includes(ticket.status)) {
            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Completed tickets cannot be assigned'
            );
        }

        const teamNameResult = await db.query(`
            SELECT name
            FROM support_teams
            WHERE id = $1
              AND organization_id = $2
        `, [teamId, organizationId]);
        const teamName = teamNameResult.rows[0]?.name || 'support team';

        // The assignee must be an active Team Lead or Team Member
        // of this Team Lead's support team.

        const assigneeResult = await db.query(`
            SELECT id, name, role, status,
                   organization_id, team_id, must_change_password
            FROM users
            WHERE id = $1
              AND organization_id = $2
              AND team_id = $3
              AND role = ANY($4::text[])
              AND status = 'active'
            FOR SHARE
        `, [
            data.assigneeId ?? data.administratorId,
            organizationId,
            teamId,
            ASSIGNABLE_ROLES
        ]);

        if (assigneeResult.rowCount !== 1) {
            throw serviceError(
                'INVALID_ASSIGNEE',
                'An active member of this support team is required'
            );
        }

        const assignee = assigneeResult.rows[0];


        // Repeated assignment does not create duplicate events.

        if (ticket.team_id === teamId && ticket.assigned_to === assignee.id) {

            await db.query('COMMIT');

            return {
                ticket,
                changed: false,
                notificationsCreated: 0
            };
        }


        // Preserve an existing active workflow state.

        const nextStatus =
            ticket.status === 'new'
                ? 'assigned'
                : ticket.status;

        const result = await db.query(`
            UPDATE tickets
            SET
                team_id = $2,
                assigned_by = $3,
                assigned_to = $4,
                assigned_at = clock_timestamp(),
                status = $5,
                version = version + 1,
                updated_at = clock_timestamp()
            WHERE id = $1
              AND organization_id = $6
              AND version = $7
              AND (team_id IS NULL OR team_id = $2)
            RETURNING
                id,
                organization_id,
                team_id,
                ticket_number,
                created_by,
                assigned_to,
                assigned_by,
                assigned_at,
                subject,
                description,
                category,
                priority,
                impact,
                status,
                resolution,
                first_response_at,
                resolved_at,
                closed_at,
                reopen_count,
                sla_policy_id,
                first_response_due_at,
                resolution_due_at,
                sla_first_response_minutes,
                sla_resolution_minutes,
                sla_warning_percentage,
                sla_pause_on_waiting_client,
                sla_paused_at,
                sla_paused_seconds,
                version,
                created_at,
                updated_at
        `, [
            ticketId,
            teamId,
            actor.id,
            assignee.id,
            nextStatus,
            organizationId,
            data.version
        ]);

        if (result.rowCount !== 1) {
            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has already been assigned or updated. Refresh and try again.'
            );
        }

        const updated = result.rows[0];

        const previousValues = {
            teamId: ticket.team_id,
            assignedBy: ticket.assigned_by,
            assignedTo: ticket.assigned_to,
            assignedAt: ticket.assigned_at,
            status: ticket.status,
            version: ticket.version
        };

        const newValues = {
            teamId: updated.team_id,
            assignedBy: updated.assigned_by,
            assignedTo: updated.assigned_to,
            assignedAt: updated.assigned_at,
            status: updated.status,
            version: updated.version
        };


        // Record ticket history.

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
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);


        // Record platform audit event.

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
                $1, $2,
                'ticket_assigned',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);


        // Notify creator, assignee, and peer Team Leads in the organization shared queue.
        // Avoid notifying the actor about their own action.

        const peerLeadsResult = await db.query(`
            SELECT u.id
            FROM users u
            JOIN support_teams st
              ON st.id = u.team_id
             AND st.organization_id = u.organization_id
            WHERE u.organization_id = $1
              AND u.role = 'administrator'
              AND u.status = 'active'
              AND st.status = 'active'
              AND u.id <> $2
        `, [organizationId, actor.id]);

        const peerLeadIds = new Set(peerLeadsResult.rows.map(row => row.id));
        const recipients = new Set([
            ticket.created_by,
            assignee.id,
            ...peerLeadIds
        ]);

        recipients.delete(actor.id);
        recipients.delete(null);
        recipients.delete(undefined);

        let notificationsCreated = 0;

        for (const userId of recipients) {
            let message = `Ticket assigned to ${teamName}.`;
            if (userId === assignee.id) {
                message = `This ticket has been assigned to you (${teamName}).`;
            } else if (userId === ticket.created_by) {
                message = `Your ticket has been assigned to ${teamName}.`;
            }

            const notification = await createNotification({
                organizationId,
                userId,
                ticketId,
                type: 'ticket_assigned',
                title: `Ticket #${ticket.ticket_number} assigned`,
                message,
                deduplicationKey:
                    `ticket:${ticketId}:assigned:${updated.version}`
            }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            notificationsCreated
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

import {
    updateTicketSchema as ticketProfileUpdateSchema
} from '../validators/ticket.validator.js';


// Update ticket profile and recalculate SLA when priority changes.

export async function updateTicket(actorId, ticketId, input) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = ticketProfileUpdateSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId
        );

        assertTicketVersion(ticket, data.version);

        if (['resolved', 'closed'].includes(ticket.status)) {
            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Completed tickets cannot be edited'
            );
        }

        const editableFields = [
            'subject',
            'description',
            'category',
            'priority',
            'impact'
        ];

        const changes = {};

        for (const field of editableFields) {

            if (
                Object.hasOwn(data, field) &&
                data[field] !== ticket[field]
            ) {
                changes[field] = data[field];
            }
        }

        const changedFields = Object.keys(changes);

        if (changedFields.length === 0) {

            await db.query('COMMIT');

            return {
                ticket,
                changed: false,
                changedFields: [],
                slaRecalculated: false,
                notificationsCreated: 0
            };
        }

        const previousValues = {};
        const newValues = {};

        const values = [
            ticketId,
            organizationId,
            data.version
        ];

        const assignments = [];

        function parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }

        for (const field of changedFields) {

            previousValues[field] = ticket[field];
            newValues[field] = changes[field];

            assignments.push(
                `${field} = ${parameter(changes[field])}`
            );
        }

        let slaRecalculated = false;


        // Recalculate SLA only when priority changes.

        if (Object.hasOwn(changes, 'priority')) {

            await preservePendingSlaBreaches(
                db, ticketId, organizationId
            );

            const policyResult = await db.query(`
                SELECT
                    id,
                    first_response_minutes,
                    resolution_minutes,
                    warning_percentage,
                    pause_on_waiting_client
                FROM sla_policies
                WHERE organization_id = $1
                  AND priority = $2
                  AND is_active = TRUE
                FOR SHARE
            `, [
                organizationId,
                changes.priority
            ]);

            const policy = policyResult.rows[0];

            // Do not silently remove an existing SLA.

            if (!policy && ticket.sla_policy_id) {
                throw serviceError(
                    'SLA_POLICY_NOT_FOUND',
                    'No active SLA policy for the requested priority'
                );
            }

            if (policy) {

                // Preserve completed first-response deadlines.
                // Account for previously accumulated SLA pauses.

                const responseMinutes = parameter(
                    policy.first_response_minutes
                );

                const resolutionMinutes = parameter(
                    policy.resolution_minutes
                );

                const pauseEnabled = parameter(
                    policy.pause_on_waiting_client
                );

                assignments.push(
                    `sla_policy_id = ${parameter(policy.id)}`,

                    `sla_first_response_minutes = CASE
                        WHEN first_response_at IS NOT NULL
                        THEN sla_first_response_minutes
                        ELSE ${responseMinutes}::integer
                    END`,

                    `sla_resolution_minutes =
                        ${resolutionMinutes}::integer`,

                    `sla_warning_percentage =
                        ${parameter(policy.warning_percentage)}`,

                    `sla_pause_on_waiting_client =
                        ${pauseEnabled}::boolean`
                );

                const pauseAdjustment = `
                    make_interval(
                        secs => sla_paused_seconds
                    )
                `;

                assignments.push(`
                    first_response_due_at = CASE
                        WHEN first_response_at IS NOT NULL
                            THEN first_response_due_at
                        ELSE created_at
                            + make_interval(
                                mins => ${responseMinutes}::integer
                            )
                            + ${pauseAdjustment}
                    END
                `);

                assignments.push(`
                    resolution_due_at = created_at
                        + make_interval(
                            mins => ${resolutionMinutes}::integer
                        )
                        + ${pauseAdjustment}
                `);

                // Changing pause policy while a ticket is
                // currently paused requires separate handling.

                if (
                    ticket.sla_paused_at &&
                    !policy.pause_on_waiting_client
                ) {
                    throw serviceError(
                        'SLA_PAUSE_POLICY_CONFLICT',
                        'Resume the ticket before changing to this priority'
                    );
                }

                if (
                    ticket.status === 'waiting_client' &&
                    !ticket.sla_paused_at &&
                    policy.pause_on_waiting_client
                ) {
                    assignments.push(
                        'sla_paused_at = clock_timestamp()'
                    );
                }

                slaRecalculated = true;
            }
        }


        // Update with optimistic concurrency protection.

        assignments.push(
            'version = version + 1',
            'updated_at = NOW()'
        );

        const result = await db.query(`
            UPDATE tickets
            SET ${assignments.join(', ')}
            WHERE id = $1
              AND organization_id = $2
              AND version = $3
            RETURNING
                id,
                organization_id,
                team_id,
                ticket_number,
                created_by,
                assigned_to,
                subject,
                description,
                category,
                priority,
                impact,
                status,
                resolution,
                first_response_at,
                resolved_at,
                closed_at,
                reopen_count,
                sla_policy_id,
                first_response_due_at,
                resolution_due_at,
                sla_first_response_minutes,
                sla_resolution_minutes,
                sla_warning_percentage,
                sla_pause_on_waiting_client,
                sla_paused_at,
                sla_paused_seconds,
                version,
                created_at,
                updated_at
        `, values);

        if (result.rowCount !== 1) {
            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];

        previousValues.version = ticket.version;
        newValues.version = updated.version;


        // Preserve SLA recalculation history.

        if (slaRecalculated) {

            const slaFields = [
                'sla_policy_id',
                'first_response_due_at',
                'resolution_due_at',
                'sla_first_response_minutes',
                'sla_resolution_minutes',
                'sla_warning_percentage',
                'sla_pause_on_waiting_client',
                'sla_paused_at'
            ];

            for (const field of slaFields) {
                previousValues[field] = ticket[field];
                newValues[field] = updated[field];
            }

            for (const event of [
                {
                    type: 'first_response',
                    completed: Boolean(ticket.first_response_at),
                    deadline: updated.first_response_due_at,
                    previousDeadline: ticket.first_response_due_at
                },
                {
                    type: 'resolution',
                    completed: false,
                    deadline: updated.resolution_due_at,
                    previousDeadline: ticket.resolution_due_at
                }
            ]) {

                if (event.completed) {
                    continue;
                }

                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )
                    VALUES (
                        $1, $2, $3,
                        'recalculated',
                        $4, $5::jsonb
                    )
                `, [
                    organizationId,
                    ticketId,
                    event.type,
                    event.deadline,
                    JSON.stringify({
                        previousDeadline: event.previousDeadline,
                        previousPriority: ticket.priority,
                        newPriority: updated.priority,
                        version: updated.version
                    })
                ]);
            }
        }


        // Record ticket history.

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
                'ticket_updated',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);


        // Record audit event.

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
                'ticket_updated',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                changedFields,
                slaRecalculated
            })
        ]);


        // Notify relevant users without duplicate recipients.

        const recipients = new Set([
            ticket.created_by,
            ticket.assigned_to
        ]);

        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {

            const notification = await createNotification({
                organizationId,
                userId,
                ticketId,
                type: 'ticket_updated',
                title: `Ticket #${ticket.ticket_number} updated`,
                message: 'Your ticket details have been updated.',
                deduplicationKey:
                    `ticket:${ticketId}:updated:${updated.version}`
            }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            changedFields,
            slaRecalculated,
            notificationsCreated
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

import {
    updateTicketStatusSchema
} from '../validators/ticket.validator.js';

import {
    assertTicketTransition,
    shouldPauseSla,
    shouldResumeSla
} from '../utils/ticket-lifecycle.js';


export async function updateTicketStatus(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = updateTicketStatusSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId,
            teamId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'team_member'
            ]
        );

        assertTicketVersion(ticket, data.version);

        assertTicketTransition(
            ticket.status,
            data.status,
            actor.role
        );

        if (!ticket.assigned_to) {

            throw serviceError(
                'TICKET_NOT_ASSIGNED',
                'Assign the ticket before changing its status'
            );
        }

        const pause = shouldPauseSla(
            ticket,
            data.status
        );

        const resume = shouldResumeSla(
            ticket,
            data.status
        );


        // Use one database timestamp for the entire update.

        await preservePendingSlaBreaches(
            db, ticketId, organizationId
        );

        const result = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp() AS operation_timestamp
            ),

            timing AS (
                SELECT
                    operation_timestamp,

                    CASE
                        WHEN $6::boolean
                        THEN GREATEST(
                            0,
                            FLOOR(
                                EXTRACT(
                                    EPOCH FROM (
                                        operation_timestamp -
                                        t.sla_paused_at
                                    )
                                )
                            )
                        )::bigint

                        ELSE 0::bigint
                    END AS pause_seconds

                FROM tickets t
                CROSS JOIN ticket_clock

                WHERE t.id = $1
                  AND t.organization_id = $2
            )

            UPDATE tickets t

            SET
                status = $4::varchar,

                sla_paused_at = CASE
                    WHEN $5::boolean
                        THEN timing.operation_timestamp
                    WHEN $6::boolean
                        THEN NULL
                    ELSE t.sla_paused_at
                END,

                sla_paused_seconds =
                    t.sla_paused_seconds +
                    timing.pause_seconds,

                first_response_due_at = CASE
                    WHEN $6::boolean
                     AND t.first_response_at IS NULL
                     AND t.first_response_due_at IS NOT NULL

                    THEN t.first_response_due_at
                        + make_interval(
                            secs => timing.pause_seconds::double precision
                        )

                    ELSE t.first_response_due_at
                END,

                resolution_due_at = CASE
                    WHEN $6::boolean
                     AND t.resolution_due_at IS NOT NULL

                    THEN t.resolution_due_at
                        + make_interval(
                            secs => timing.pause_seconds::double precision
                        )

                    ELSE t.resolution_due_at
                END,

                version = t.version + 1,

                updated_at = timing.operation_timestamp

            FROM timing

            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3

            RETURNING
                t.id,
                t.organization_id,
                t.team_id,
                t.ticket_number,
                t.created_by,
                t.assigned_to,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.resolution,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,
                t.sla_paused_at,
                t.sla_paused_seconds,
                t.version,
                t.created_at,
                t.updated_at

        `, [
            ticketId,
            organizationId,
            data.version,
            data.status,
            pause,
            resume
        ]);

        if (result.rowCount !== 1) {

            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];

        const pauseSeconds =
            BigInt(updated.sla_paused_seconds) -
            BigInt(ticket.sla_paused_seconds);


        // Record SLA pause or resume events.

        if (pause || resume) {

            const eventType = pause
                ? 'paused'
                : 'resumed';

            const deadlines = [
                {
                    type: 'first_response',
                    completed: Boolean(
                        ticket.first_response_at
                    ),
                    previous:
                        ticket.first_response_due_at,
                    current:
                        updated.first_response_due_at
                },
                {
                    type: 'resolution',
                    completed: Boolean(
                        ticket.resolved_at
                    ),
                    previous:
                        ticket.resolution_due_at,
                    current:
                        updated.resolution_due_at
                }
            ];

            for (const deadline of deadlines) {

                if (
                    deadline.completed ||
                    !deadline.current
                ) {
                    continue;
                }

                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )
                    VALUES (
                        $1, $2, $3,
                        $4, $5, $6::jsonb
                    )
                `, [
                    organizationId,
                    ticketId,
                    deadline.type,
                    eventType,
                    deadline.current,
                    JSON.stringify({
                        previousDeadline:
                            deadline.previous,
                        previousStatus:
                            ticket.status,
                        newStatus:
                            updated.status,
                        pauseSeconds:
                            pauseSeconds.toString(),
                        version:
                            updated.version
                    })
                ]);
            }
        }


        // Maintain status change history.

        const previousValues = {
            status: ticket.status,
            version: ticket.version,
            slaPausedAt: ticket.sla_paused_at,
            slaPausedSeconds: ticket.sla_paused_seconds,
            firstResponseDueAt:
                ticket.first_response_due_at,
            resolutionDueAt:
                ticket.resolution_due_at
        };

        const newValues = {
            status: updated.status,
            version: updated.version,
            slaPausedAt: updated.sla_paused_at,
            slaPausedSeconds: updated.sla_paused_seconds,
            firstResponseDueAt:
                updated.first_response_due_at,
            resolutionDueAt:
                updated.resolution_due_at,
            reason: data.reason || null,
            publicRemark: data.publicRemark || null,
            internalNote: data.internalNote || null,
            visibility: 'public'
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
                'ticket_status_changed',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);

        if (data.internalNote) {
            await insertInternalProgressMessage(db, {
                organizationId,
                ticketId,
                actorId: actor.id,
                note: data.internalNote
            });
        }


        // Record audit event.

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
                'ticket_status_changed',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                slaPaused: pause,
                slaResumed: resume,
                pauseSeconds: pauseSeconds.toString()
            })
        ]);


        // Notify relevant users. When a Team Member reports
        // progress, the Team Lead is kept informed.

        const recipients = new Set([
            ticket.created_by,
            ticket.assigned_to
        ]);

        if (actor.role === 'team_member') {
            for (const leadId of await getTeamLeadIds(
                db,
                organizationId,
                teamId
            )) {
                recipients.add(leadId);
            }
        }

        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {

            const notification =
                await createNotification({
                    organizationId,
                    userId,
                    ticketId,
                    type: 'ticket_updated',
                    title:
                        `Ticket #${ticket.ticket_number} status updated`,
                    message: data.publicRemark
                        ? `Ticket status changed to ${updated.status.replaceAll('_', ' ')}: ${data.publicRemark.slice(0, 140)}`
                        : `Ticket status changed to ${updated.status.replaceAll('_', ' ')}.`,
                    deduplicationKey:
                        `ticket:${ticketId}:status:${updated.version}`
                }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            previousStatus: ticket.status,
            slaPaused: pause,
            slaResumed: resume,
            pauseSeconds: pauseSeconds.toString(),
            notificationsCreated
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

import {
    resolveTicketSchema as ticketResolutionSchema
} from '../validators/ticket.validator.js';


export async function resolveTicket(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = ticketResolutionSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId,
            teamId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'team_member'
            ]
        );

        assertTicketVersion(ticket, data.version);

        assertTicketTransition(
            ticket.status,
            'resolved',
            actor.role
        );

        if (!ticket.assigned_to) {

            throw serviceError(
                'TICKET_NOT_ASSIGNED',
                'Assign the ticket before resolving it'
            );
        }

        const resume = shouldResumeSla(
            ticket,
            'resolved'
        );

        await preservePendingSlaBreaches(
            db, ticketId, organizationId
        );

        const result = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp()
                    AS operation_timestamp
            ),

            timing AS (
                SELECT
                    operation_timestamp,

                    CASE
                        WHEN $5::boolean
                        THEN GREATEST(
                            0,
                            FLOOR(
                                EXTRACT(
                                    EPOCH FROM (
                                        operation_timestamp -
                                        t.sla_paused_at
                                    )
                                )
                            )
                        )::bigint

                        ELSE 0::bigint
                    END AS pause_seconds

                FROM tickets t
                CROSS JOIN ticket_clock

                WHERE t.id = $1
                  AND t.organization_id = $2
            )

            UPDATE tickets t

            SET
                status = 'resolved',

                resolution = $4,

                resolved_by = $6,

                review_status = 'pending_review',

                reviewed_by = NULL,

                reviewed_at = NULL,

                review_reason = NULL,

                resolved_at =
                    timing.operation_timestamp,

                first_response_at = COALESCE(
                    t.first_response_at,
                    timing.operation_timestamp
                ),

                sla_paused_at = NULL,

                sla_paused_seconds =
                    t.sla_paused_seconds +
                    timing.pause_seconds,

                first_response_due_at = CASE
                    WHEN $5::boolean
                     AND t.first_response_at IS NULL
                     AND t.first_response_due_at IS NOT NULL

                    THEN t.first_response_due_at
                        + make_interval(
                            secs => timing.pause_seconds::double precision
                        )

                    ELSE t.first_response_due_at
                END,

                resolution_due_at = CASE
                    WHEN $5::boolean
                     AND t.resolution_due_at IS NOT NULL

                    THEN t.resolution_due_at
                        + make_interval(
                            secs => timing.pause_seconds::double precision
                        )

                    ELSE t.resolution_due_at
                END,

                version = t.version + 1,

                updated_at =
                    timing.operation_timestamp

            FROM timing

            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3

            RETURNING
                t.id,
                t.organization_id,
                t.team_id,
                t.ticket_number,
                t.created_by,
                t.assigned_to,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.resolution,
                t.resolved_by,
                t.review_status,
                t.reviewed_by,
                t.reviewed_at,
                t.review_reason,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,
                t.sla_paused_at,
                t.sla_paused_seconds,
                t.version,
                t.created_at,
                t.updated_at

        `, [
            ticketId,
            organizationId,
            data.version,
            data.resolution,
            resume,
            actor.id
        ]);

        if (result.rowCount !== 1) {

            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];

        const pauseSeconds =
            BigInt(updated.sla_paused_seconds) -
            BigInt(ticket.sla_paused_seconds);

        const firstResponseCompleted =
            !ticket.first_response_at;

        const slaResults = {
            firstResponse: null,
            resolution: null
        };


        // Record SLA completion outcomes.

        const deadlines = [
            {
                type: 'first_response',
                key: 'firstResponse',
                alreadyCompleted:
                    Boolean(ticket.first_response_at),
                previousDeadline:
                    ticket.first_response_due_at,
                deadline:
                    updated.first_response_due_at,
                completedAt:
                    updated.first_response_at
            },
            {
                type: 'resolution',
                key: 'resolution',
                alreadyCompleted: false,
                previousDeadline:
                    ticket.resolution_due_at,
                deadline:
                    updated.resolution_due_at,
                completedAt:
                    updated.resolved_at
            }
        ];

        for (const item of deadlines) {

            if (
                item.alreadyCompleted ||
                !item.deadline
            ) {
                continue;
            }

            if (resume) {

                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )
                    VALUES (
                        $1, $2, $3,
                        'resumed',
                        $4, $5::jsonb
                    )
                `, [
                    organizationId,
                    ticketId,
                    item.type,
                    item.deadline,
                    JSON.stringify({
                        previousDeadline:
                            item.previousDeadline,
                        pauseSeconds:
                            pauseSeconds.toString(),
                        reason: 'ticket_resolved',
                        version: updated.version
                    })
                ]);
            }

            // Evaluate completion using database timestamps
            // to avoid JavaScript timestamp precision loss.

            const outcome = await db.query(`
                SELECT CASE

                    WHEN $3::text = 'first_response'
                    THEN CASE
                        WHEN first_response_at <=
                             first_response_due_at
                        THEN 'met'
                        ELSE 'breached'
                    END

                    ELSE CASE
                        WHEN resolved_at <=
                             resolution_due_at
                        THEN 'met'
                        ELSE 'breached'
                    END

                END AS outcome

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId,
                item.type
            ]);

            const eventType =
                outcome.rows[0].outcome;

            slaResults[item.key] = eventType;

            await db.query(`
                INSERT INTO sla_events (
                    organization_id,
                    ticket_id,
                    sla_type,
                    event_type,
                    deadline_at,
                    details
                )

                SELECT
                    organization_id,
                    id,
                    $3::varchar,
                    $4::varchar,

                    CASE
                        WHEN $3::varchar = 'first_response'
                        THEN first_response_due_at
                        ELSE resolution_due_at
                    END,

                    $5::jsonb

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2

                ON CONFLICT DO NOTHING

            `, [
                ticketId,
                organizationId,
                item.type,
                eventType,
                JSON.stringify({
                    completedAt: item.completedAt,
                    source: 'ticket_resolution',
                    version: updated.version
                })
            ]);
        }


        // Maintain resolution history.

        const previousValues = {
            status: ticket.status,
            resolution: ticket.resolution,
            resolvedAt: ticket.resolved_at,
            firstResponseAt:
                ticket.first_response_at,
            slaPausedAt: ticket.sla_paused_at,
            slaPausedSeconds:
                ticket.sla_paused_seconds,
            firstResponseDueAt:
                ticket.first_response_due_at,
            resolutionDueAt:
                ticket.resolution_due_at,
            version: ticket.version
        };

        const newValues = {
            status: updated.status,
            resolution: updated.resolution,
            resolvedAt: updated.resolved_at,
            firstResponseAt:
                updated.first_response_at,
            slaPausedAt: updated.sla_paused_at,
            slaPausedSeconds:
                updated.sla_paused_seconds,
            firstResponseDueAt:
                updated.first_response_due_at,
            resolutionDueAt:
                updated.resolution_due_at,
            internalNote: data.internalNote || null,
            publicRemark: data.publicRemark || null,
            visibility: 'public',
            version: updated.version,
            slaResults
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
                'ticket_resolved',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);

        if (data.internalNote) {
            await insertInternalProgressMessage(db, {
                organizationId,
                ticketId,
                actorId: actor.id,
                note: data.internalNote
            });
        }


        // Maintain audit history.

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
                'ticket_resolved',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                firstResponseCompleted,
                slaResumed: resume,
                pauseSeconds:
                    pauseSeconds.toString(),
                slaResults
            })
        ]);


        // Notify the ticket creator and assigned staff. When a Team
        // Member completes the ticket, the Team Lead reviews it.

        const recipients = new Set([
            ticket.created_by,
            ticket.assigned_to
        ]);

        if (actor.role === 'team_member') {
            for (const leadId of await getTeamLeadIds(
                db,
                organizationId,
                teamId
            )) {
                recipients.add(leadId);
            }
        }

        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {

            const notification =
                await createNotification({
                    organizationId,
                    userId,
                    ticketId,
                    type: 'ticket_resolved',

                    title:
                        `Ticket #${ticket.ticket_number} resolved`,

                    message:
                        'The ticket has been resolved. Open the ticket to review the resolution.',

                    deduplicationKey:
                        `ticket:${ticketId}:resolved:${updated.version}`

                }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            previousStatus: ticket.status,
            firstResponseCompleted,
            slaResumed: resume,
            pauseSeconds: pauseSeconds.toString(),
            slaResults,
            notificationsCreated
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

import {
    reopenTicketSchema as ticketReopenSchema,
    reviewTicketSchema
} from '../validators/ticket.validator.js';


export async function reviewTicket(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = reviewTicketSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            ['administrator']
        );

        assertTicketVersion(ticket, data.version);

        if (ticket.status !== 'resolved') {
            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Only completed tickets awaiting review can be reviewed'
            );
        }

        if (data.decision === 'approve') {

            if (
                data.close &&
                (
                    !ticket.resolved_at ||
                    !ticket.resolution ||
                    !ticket.resolution.trim() ||
                    ticket.sla_paused_at
                )
            ) {
                throw serviceError(
                    'INVALID_TICKET_STATE',
                    'Ticket resolution state is incomplete'
                );
            }

            const nextStatus = data.close ? 'closed' : 'resolved';

            const result = await db.query(`
                WITH ticket_clock AS (
                    SELECT clock_timestamp()
                        AS operation_timestamp
                )
                UPDATE tickets t
                SET
                    status = $4::varchar,
                    closed_at = CASE
                        WHEN $5::boolean
                        THEN ticket_clock.operation_timestamp
                        ELSE t.closed_at
                    END,
                    review_status = 'approved',
                    reviewed_by = $6,
                    reviewed_at = ticket_clock.operation_timestamp,
                    review_reason = $7,
                    version = t.version + 1,
                    updated_at = ticket_clock.operation_timestamp
                FROM ticket_clock
                WHERE t.id = $1
                  AND t.organization_id = $2
                  AND t.version = $3
                RETURNING
                    t.id,
                    t.organization_id,
                    t.team_id,
                    t.ticket_number,
                    t.created_by,
                    t.assigned_to,
                    t.subject,
                    t.description,
                    t.category,
                    t.priority,
                    t.impact,
                    t.status,
                    t.resolution,
                    t.resolved_by,
                    t.review_status,
                    t.reviewed_by,
                    t.reviewed_at,
                    t.review_reason,
                    t.first_response_at,
                    t.resolved_at,
                    t.closed_at,
                    t.reopen_count,
                    t.sla_policy_id,
                    t.first_response_due_at,
                    t.resolution_due_at,
                    t.sla_first_response_minutes,
                    t.sla_resolution_minutes,
                    t.sla_warning_percentage,
                    t.sla_pause_on_waiting_client,
                    t.sla_paused_at,
                    t.sla_paused_seconds,
                    t.version,
                    t.created_at,
                    t.updated_at
            `, [
                ticketId,
                organizationId,
                data.version,
                nextStatus,
                data.close,
                actor.id,
                data.reason ?? null
            ]);

            if (result.rowCount !== 1) {
                throw serviceError(
                    'VERSION_CONFLICT',
                    'Ticket has changed. Refresh and try again.'
                );
            }

            const updated = result.rows[0];

            const previousValues = {
                status: ticket.status,
                reviewStatus: ticket.review_status,
                closedAt: ticket.closed_at,
                version: ticket.version
            };

            const newValues = {
                status: updated.status,
                reviewStatus: updated.review_status,
                reviewedBy: updated.reviewed_by,
                reviewedAt: updated.reviewed_at,
                closedAt: updated.closed_at,
                reason: data.reason ?? null,
                version: updated.version
            };

            const historyAction = data.close
                ? 'ticket_closed'
                : 'ticket_review_approved';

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
                    $4,
                    $5::jsonb,
                    $6::jsonb
                )
            `, [
                organizationId,
                ticketId,
                actor.id,
                historyAction,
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
                    'ticket_review_approved',
                    'ticket',
                    $3,
                    'success',
                    $4::jsonb,
                    $5::jsonb,
                    $6::jsonb
                )
            `, [
                organizationId,
                actor.id,
                ticketId,
                JSON.stringify(previousValues),
                JSON.stringify(newValues),
                JSON.stringify({
                    closed: data.close
                })
            ]);

            const recipients = new Set(
                data.close
                    ? [ticket.created_by, ticket.assigned_to]
                    : [ticket.assigned_to]
            );
            recipients.delete(null);
            recipients.delete(actor.id);

            let notificationsCreated = 0;

            for (const userId of recipients) {
                const notification = await createNotification({
                    organizationId,
                    userId,
                    ticketId,
                    type: data.close ? 'ticket_closed' : 'ticket_updated',
                    title: data.close
                        ? `Ticket #${ticket.ticket_number} closed`
                        : `Ticket #${ticket.ticket_number} resolution approved`,
                    message: data.close
                        ? 'The Team Lead approved the resolution and closed the ticket.'
                        : 'The Team Lead approved your submitted resolution.',
                    deduplicationKey:
                        `ticket:${ticketId}:review:${updated.version}`
                }, db);

                if (notification.created) {
                    notificationsCreated++;
                }
            }

            await db.query('COMMIT');

            return {
                ticket: updated,
                decision: 'approve',
                closed: data.close,
                changed: true,
                notificationsCreated
            };
        }

        // Decision === 'rework': return incomplete work to the assignee.

        const result = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp()
                    AS operation_timestamp
            )
            UPDATE tickets t
            SET
                status = 'reopened',
                resolution = NULL,
                resolved_at = NULL,
                closed_at = NULL,
                sla_paused_at = NULL,
                reopen_count = t.reopen_count + 1,
                review_status = 'rework_requested',
                reviewed_by = $4,
                reviewed_at = ticket_clock.operation_timestamp,
                review_reason = $5,
                version = t.version + 1,
                updated_at = ticket_clock.operation_timestamp
            FROM ticket_clock
            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3
            RETURNING
                t.id,
                t.organization_id,
                t.team_id,
                t.ticket_number,
                t.created_by,
                t.assigned_to,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.resolution,
                t.resolved_by,
                t.review_status,
                t.reviewed_by,
                t.reviewed_at,
                t.review_reason,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,
                t.sla_paused_at,
                t.sla_paused_seconds,
                t.version,
                t.created_at,
                t.updated_at
        `, [
            ticketId,
            organizationId,
            data.version,
            actor.id,
            data.reason
        ]);

        if (result.rowCount !== 1) {
            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];
        let resolutionSlaStatus = null;

        if (updated.resolution_due_at) {
            const sla = await db.query(`
                SELECT CASE
                    WHEN resolution_due_at <= updated_at THEN 'breached'
                    ELSE 'on_track'
                END AS outcome
                FROM tickets
                WHERE id = $1
                  AND organization_id = $2
            `, [ticketId, organizationId]);

            resolutionSlaStatus = sla.rows[0].outcome;

            await db.query(`
                INSERT INTO sla_events (
                    organization_id,
                    ticket_id,
                    sla_type,
                    event_type,
                    deadline_at,
                    details
                )
                SELECT
                    organization_id,
                    id,
                    'resolution',
                    'recalculated',
                    resolution_due_at,
                    $3::jsonb
                FROM tickets
                WHERE id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId,
                JSON.stringify({
                    source: 'ticket_returned_for_rework',
                    deadlinePreserved: true,
                    reopenCount: updated.reopen_count,
                    previousResolvedAt: ticket.resolved_at,
                    version: updated.version
                })
            ]);

            if (resolutionSlaStatus === 'breached') {
                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )
                    SELECT
                        organization_id,
                        id,
                        'resolution',
                        'breached',
                        resolution_due_at,
                        $3::jsonb
                    FROM tickets
                    WHERE id = $1
                      AND organization_id = $2
                    ON CONFLICT DO NOTHING
                `, [
                    ticketId,
                    organizationId,
                    JSON.stringify({
                        source: 'ticket_returned_for_rework',
                        reopenCount: updated.reopen_count,
                        version: updated.version
                    })
                ]);
            }
        }

        const previousValues = {
            status: ticket.status,
            resolution: ticket.resolution,
            resolvedAt: ticket.resolved_at,
            reviewStatus: ticket.review_status,
            reopenCount: ticket.reopen_count,
            version: ticket.version
        };

        const newValues = {
            status: updated.status,
            resolution: updated.resolution,
            resolvedAt: updated.resolved_at,
            reviewStatus: updated.review_status,
            reviewedBy: updated.reviewed_by,
            reviewedAt: updated.reviewed_at,
            reviewReason: updated.review_reason,
            reopenCount: updated.reopen_count,
            reason: data.reason,
            resolutionSlaStatus,
            version: updated.version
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
                'ticket_reopened',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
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
                'ticket_returned_for_rework',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                deadlinePreserved: true,
                resolutionSlaStatus,
                reopenCount: updated.reopen_count
            })
        ]);

        const recipients = new Set([ticket.assigned_to]);
        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {
            const notification = await createNotification({
                organizationId,
                userId,
                ticketId,
                type: 'ticket_reopened',
                title: `Ticket #${ticket.ticket_number} returned for rework`,
                message: 'The Team Lead returned this ticket for rework. Check the review reason and reopen details.',
                deduplicationKey:
                    `ticket:${ticketId}:rework:${updated.version}`
            }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            decision: 'rework',
            closed: false,
            changed: true,
            previousStatus: ticket.status,
            resolutionSlaStatus,
            notificationsCreated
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


export async function reopenTicket(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = ticketReopenSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId,
            teamId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'client'
            ]
        );

        assertTicketVersion(ticket, data.version);

        assertTicketTransition(
            ticket.status,
            'reopened',
            actor.role
        );

        if (
            actor.role === 'client' &&
            ticket.created_by !== actor.id
        ) {

            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }

        const result = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp()
                    AS operation_timestamp
            )

            UPDATE tickets t

            SET
                status = 'reopened',

                resolution = NULL,

                resolved_at = NULL,

                closed_at = NULL,

                sla_paused_at = NULL,

                reopen_count = t.reopen_count + 1,

                review_status = CASE
                    WHEN $4::varchar = 'administrator' THEN 'rework_requested'
                    ELSE NULL
                END,

                reviewed_by = CASE
                    WHEN $4::varchar = 'administrator' THEN $5::uuid
                    ELSE NULL
                END,

                reviewed_at = CASE
                    WHEN $4::varchar = 'administrator'
                    THEN ticket_clock.operation_timestamp
                    ELSE NULL
                END,

                review_reason = CASE
                    WHEN $4::varchar = 'administrator' THEN $6::text
                    ELSE NULL
                END,

                version = t.version + 1,

                updated_at =
                    ticket_clock.operation_timestamp

            FROM ticket_clock

            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3

            RETURNING
                t.id,
                t.organization_id,
                t.team_id,
                t.ticket_number,
                t.created_by,
                t.assigned_to,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.resolution,
                t.resolved_by,
                t.review_status,
                t.reviewed_by,
                t.reviewed_at,
                t.review_reason,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,
                t.sla_paused_at,
                t.sla_paused_seconds,
                t.version,
                t.created_at,
                t.updated_at

        `, [
            ticketId,
            organizationId,
            data.version,
            actor.role,
            actor.id,
            data.reason
        ]);

        if (result.rowCount !== 1) {

            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];

        let resolutionSlaStatus = null;


        // Preserve the original resolution SLA deadline.
        // Record the reopening without resetting SLA history.

        if (updated.resolution_due_at) {

            const sla = await db.query(`
                SELECT CASE

                    WHEN resolution_due_at <= updated_at
                    THEN 'breached'

                    ELSE 'on_track'

                END AS outcome

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId
            ]);

            resolutionSlaStatus =
                sla.rows[0].outcome;

            await db.query(`
                INSERT INTO sla_events (
                    organization_id,
                    ticket_id,
                    sla_type,
                    event_type,
                    deadline_at,
                    details
                )

                SELECT
                    organization_id,
                    id,
                    'resolution',
                    'recalculated',
                    resolution_due_at,
                    $3::jsonb

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2

            `, [
                ticketId,
                organizationId,
                JSON.stringify({
                    source: 'ticket_reopened',
                    deadlinePreserved: true,
                    reopenCount: updated.reopen_count,
                    previousResolvedAt:
                        ticket.resolved_at,
                    version: updated.version
                })
            ]);

            if (resolutionSlaStatus === 'breached') {

                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )

                    SELECT
                        organization_id,
                        id,
                        'resolution',
                        'breached',
                        resolution_due_at,
                        $3::jsonb

                    FROM tickets

                    WHERE id = $1
                      AND organization_id = $2

                    ON CONFLICT DO NOTHING

                `, [
                    ticketId,
                    organizationId,
                    JSON.stringify({
                        source: 'ticket_reopened',
                        reopenCount:
                            updated.reopen_count,
                        version: updated.version
                    })
                ]);
            }
        }


        // Preserve the previous resolution in history.

        const previousValues = {
            status: ticket.status,
            resolution: ticket.resolution,
            resolvedAt: ticket.resolved_at,
            closedAt: ticket.closed_at,
            reopenCount: ticket.reopen_count,
            assignedTo: ticket.assigned_to,
            firstResponseAt:
                ticket.first_response_at,
            resolutionDueAt:
                ticket.resolution_due_at,
            version: ticket.version
        };

        const newValues = {
            status: updated.status,
            resolution: updated.resolution,
            resolvedAt: updated.resolved_at,
            closedAt: updated.closed_at,
            reopenCount: updated.reopen_count,
            assignedTo: updated.assigned_to,
            firstResponseAt:
                updated.first_response_at,
            resolutionDueAt:
                updated.resolution_due_at,
            reason: data.reason,
            resolutionSlaStatus,
            version: updated.version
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
                'ticket_reopened',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);


        // Maintain audit history.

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
                'ticket_reopened',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                deadlinePreserved: true,
                resolutionSlaStatus,
                reopenCount: updated.reopen_count
            })
        ]);


        // Notify the creator and active team lead.

        const administrators = await db.query(`
            SELECT id
            FROM users
            WHERE organization_id = $1
              AND team_id = $2
              AND role = 'administrator'
              AND status = 'active'
        `, [organizationId, teamId]);

        const recipients = new Set([
            ticket.created_by,
            ticket.assigned_to,
            ...administrators.rows.map(row => row.id)
        ]);

        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {

            const notification =
                await createNotification({
                    organizationId,
                    userId,
                    ticketId,

                    type: 'ticket_reopened',

                    title:
                        `Ticket #${ticket.ticket_number} reopened`,

                    message:
                        'The ticket has been reopened and requires further attention.',

                    deduplicationKey:
                        `ticket:${ticketId}:reopened:${updated.version}`

                }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            previousStatus: ticket.status,
            resolutionSlaStatus,
            notificationsCreated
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

import {
    closeTicketSchema as ticketClosureSchema
} from '../validators/ticket.validator.js';


export async function closeTicket(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = ticketClosureSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId,
            teamId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator'
            ]
        );

        assertTicketVersion(ticket, data.version);

        assertTicketTransition(
            ticket.status,
            'closed',
            actor.role
        );

        if (
            !ticket.resolved_at ||
            !ticket.resolution ||
            !ticket.resolution.trim() ||
            ticket.sla_paused_at
        ) {

            throw serviceError(
                'INVALID_TICKET_STATE',
                'Ticket resolution state is incomplete'
            );
        }


        // Close the ticket without modifying its SLA history.

        const result = await db.query(`
            WITH ticket_clock AS (
                SELECT clock_timestamp()
                    AS operation_timestamp
            )

            UPDATE tickets t

            SET
                status = 'closed',

                closed_at =
                    ticket_clock.operation_timestamp,

                review_status = CASE
                    WHEN t.review_status IS NULL
                      OR t.review_status = 'pending_review'
                    THEN 'approved'
                    ELSE t.review_status
                END,

                reviewed_by = COALESCE(
                    t.reviewed_by,
                    $4::uuid
                ),

                reviewed_at = COALESCE(
                    t.reviewed_at,
                    ticket_clock.operation_timestamp
                ),

                version = t.version + 1,

                updated_at =
                    ticket_clock.operation_timestamp

            FROM ticket_clock

            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3

            RETURNING
                t.id,
                t.organization_id,
                t.team_id,
                t.ticket_number,
                t.created_by,
                t.assigned_to,
                t.subject,
                t.description,
                t.category,
                t.priority,
                t.impact,
                t.status,
                t.resolution,
                t.resolved_by,
                t.review_status,
                t.reviewed_by,
                t.reviewed_at,
                t.review_reason,
                t.first_response_at,
                t.resolved_at,
                t.closed_at,
                t.reopen_count,
                t.sla_policy_id,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_first_response_minutes,
                t.sla_resolution_minutes,
                t.sla_warning_percentage,
                t.sla_pause_on_waiting_client,
                t.sla_paused_at,
                t.sla_paused_seconds,
                t.version,
                t.created_at,
                t.updated_at

        `, [
            ticketId,
            organizationId,
            data.version,
            actor.id
        ]);

        if (result.rowCount !== 1) {

            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket has changed. Refresh and try again.'
            );
        }

        const updated = result.rows[0];


        // Maintain closure history.

        const previousValues = {
            status: ticket.status,
            closedAt: ticket.closed_at,
            resolvedAt: ticket.resolved_at,
            resolution: ticket.resolution,
            reopenCount: ticket.reopen_count,
            version: ticket.version
        };

        const newValues = {
            status: updated.status,
            closedAt: updated.closed_at,
            resolvedAt: updated.resolved_at,
            resolution: updated.resolution,
            reopenCount: updated.reopen_count,
            reason: data.reason ?? null,
            version: updated.version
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
                'ticket_closed',
                $4::jsonb,
                $5::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actor.id,
            JSON.stringify(previousValues),
            JSON.stringify(newValues)
        ]);


        // Maintain audit history.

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
                'ticket_closed',
                'ticket',
                $3,
                'success',
                $4::jsonb,
                $5::jsonb,
                $6::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
            JSON.stringify({
                slaPreserved: true,
                closedByRole: actor.role,
                reopenCount: updated.reopen_count
            })
        ]);


        // Notify the ticket creator and team lead.

        const administrators = await db.query(`
            SELECT id
            FROM users
            WHERE organization_id = $1
              AND team_id = $2
              AND role = 'administrator'
              AND status = 'active'
        `, [organizationId, teamId]);

        const recipients = new Set([
            ticket.created_by,
            ticket.assigned_to,
            ...administrators.rows.map(row => row.id)
        ]);

        recipients.delete(null);
        recipients.delete(actor.id);

        let notificationsCreated = 0;

        for (const userId of recipients) {

            const notification =
                await createNotification({
                    organizationId,
                    userId,
                    ticketId,

                    type: 'ticket_closed',

                    title:
                        `Ticket #${ticket.ticket_number} closed`,

                    message:
                        'The resolved ticket has been closed.',

                    deduplicationKey:
                        `ticket:${ticketId}:closed:${updated.version}`

                }, db);

            if (notification.created) {
                notificationsCreated++;
            }
        }

        await db.query('COMMIT');

        return {
            ticket: updated,
            changed: true,
            previousStatus: ticket.status,
            slaPreserved: true,
            notificationsCreated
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


// ============================================================
// PUBLIC TICKET REPLY SERVICE
// ============================================================

import {
    createTicketMessageSchema as publicReplySchema
} from '../validators/ticket.validator.js';


export async function createPublicReply(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = publicReplySchema.parse(input);

    if (data.visibility !== 'public') {

        throw serviceError(
            'ACCESS_DENIED',
            'Public reply endpoint accepts public messages only'
        );
    }

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'team_member',
                'client'
            ]
        );

        if (
            actor.role === 'client' &&
            ticket.created_by !== actorId
        ) {

            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }

        if (
            ![
                'new',
                'assigned',
                'in_progress',
                'resolving',
                'waiting_client',
                'waiting_internal',
                'reopened'
            ].includes(ticket.status)
        ) {

            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Ticket does not accept new replies'
            );
        }

        await preservePendingSlaBreaches(
            db, ticketId, organizationId
        );

        const inserted = await db.query(`
            INSERT INTO ticket_messages (
                organization_id,
                ticket_id,
                author_id,
                message,
                visibility,
                created_at
            )
            VALUES (
                $1,
                $2,
                $3,
                $4,
                'public',
                clock_timestamp()
            )
            RETURNING
                id,
                organization_id,
                ticket_id,
                author_id,
                message,
                visibility,
                created_at
        `, [
            organizationId,
            ticketId,
            actorId,
            data.message
        ]);

        const reply = inserted.rows[0];

        // FIRST_RESPONSE_SLA_COMPLETION

        const firstResponseCompleted = Boolean(
            actor.role !== 'client' &&
            !ticket.first_response_at
        );

        // CLIENT_REPLY_SLA_RESUME

        const autoStatusChanged = Boolean(
            actor.role === 'client' &&
            ticket.status === 'waiting_client'
        );

        const nextStatus = autoStatusChanged
            ? 'in_progress'
            : ticket.status;

        const slaResumed = Boolean(
            autoStatusChanged &&
            shouldResumeSla(ticket, nextStatus)
        );

        if (autoStatusChanged && !ticket.assigned_to) {

            throw serviceError(
                'TICKET_NOT_ASSIGNED',
                'Waiting Client ticket must have an administrator'
            );
        }


        const updated = await db.query(`
            WITH reply_clock AS (
                SELECT
                    m.created_at AS operation_timestamp,

                    CASE
                        WHEN $7::boolean
                        THEN GREATEST(
                            0,
                            FLOOR(
                                EXTRACT(
                                    EPOCH FROM (
                                        m.created_at -
                                        t.sla_paused_at
                                    )
                                )
                            )
                        )::bigint

                        ELSE 0::bigint
                    END AS pause_seconds

                FROM ticket_messages m

                JOIN tickets t
                  ON t.id = m.ticket_id
                 AND t.organization_id = m.organization_id

                WHERE m.id = $5
                  AND m.ticket_id = $1
                  AND m.organization_id = $2
            )

            UPDATE tickets t

            SET
                updated_at =
                    reply_clock.operation_timestamp,

                version = t.version + 1,

                status = $6::varchar,

                sla_paused_at = CASE
                    WHEN $7::boolean
                    THEN NULL
                    ELSE t.sla_paused_at
                END,

                sla_paused_seconds =
                    t.sla_paused_seconds +
                    reply_clock.pause_seconds,

                resolution_due_at = CASE

                    WHEN $7::boolean
                     AND t.resolution_due_at IS NOT NULL

                    THEN t.resolution_due_at
                        + make_interval(
                            secs => reply_clock.pause_seconds::double precision
                        )

                    ELSE t.resolution_due_at
                END,

                first_response_at = CASE
                    WHEN $4::boolean
                    THEN reply_clock.operation_timestamp
                    ELSE t.first_response_at
                END,

                first_response_due_at = CASE

                    WHEN ($4::boolean OR $7::boolean)
                     AND t.first_response_at IS NULL
                     AND t.sla_paused_at IS NOT NULL
                     AND t.first_response_due_at IS NOT NULL

                    THEN t.first_response_due_at
                        + make_interval(
                            secs => GREATEST(
                                0,
                                FLOOR(
                                    EXTRACT(
                                        EPOCH FROM (
                                            reply_clock.operation_timestamp
                                            - t.sla_paused_at
                                        )
                                    )
                                )
                            )::double precision
                        )

                    ELSE t.first_response_due_at
                END

            FROM reply_clock

            WHERE t.id = $1
              AND t.organization_id = $2
              AND t.version = $3

            RETURNING
                t.id,
                t.status,
                t.version,
                t.updated_at,
                t.first_response_at,
                t.first_response_due_at,
                t.resolution_due_at,
                t.sla_paused_at,
                t.sla_paused_seconds

        `, [
            ticketId,
            organizationId,
            ticket.version,
            firstResponseCompleted,
            reply.id,
            nextStatus,
            slaResumed
        ]);

        if (updated.rowCount !== 1) {

            throw serviceError(
                'VERSION_CONFLICT',
                'Ticket was modified concurrently'
            );
        }

        const updatedTicket = updated.rows[0];

        let firstResponseSlaResult = null;

        if (
            firstResponseCompleted &&
            updatedTicket.first_response_due_at
        ) {

            const outcome = await db.query(`
                SELECT CASE
                    WHEN first_response_at <=
                         first_response_due_at
                    THEN 'met'
                    ELSE 'breached'
                END AS outcome

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId
            ]);

            firstResponseSlaResult =
                outcome.rows[0].outcome;

            await db.query(`
                INSERT INTO sla_events (
                    organization_id,
                    ticket_id,
                    sla_type,
                    event_type,
                    deadline_at,
                    details
                )

                SELECT
                    organization_id,
                    id,
                    'first_response',
                    $3::varchar,
                    first_response_due_at,
                    $4::jsonb

                FROM tickets

                WHERE id = $1
                  AND organization_id = $2

                ON CONFLICT DO NOTHING

            `, [
                ticketId,
                organizationId,
                firstResponseSlaResult,
                JSON.stringify({
                    source: 'ticket_public_reply',
                    messageId: reply.id,
                    completedAt:
                        updatedTicket.first_response_at,
                    previousDeadline:
                        ticket.first_response_due_at,
                    completedDuringPause:
                        Boolean(ticket.sla_paused_at),
                    version: updatedTicket.version
                })
            ]);
        }


        const pauseSeconds =
            BigInt(updatedTicket.sla_paused_seconds) -
            BigInt(ticket.sla_paused_seconds);

        if (slaResumed) {

            const deadlines = [
                {
                    type: 'first_response',
                    pending: !ticket.first_response_at,
                    previousDeadline:
                        ticket.first_response_due_at,
                    deadline:
                        updatedTicket.first_response_due_at
                },
                {
                    type: 'resolution',
                    pending: !ticket.resolved_at,
                    previousDeadline:
                        ticket.resolution_due_at,
                    deadline:
                        updatedTicket.resolution_due_at
                }
            ];

            for (const item of deadlines) {

                if (!item.pending || !item.deadline) {
                    continue;
                }

                await db.query(`
                    INSERT INTO sla_events (
                        organization_id,
                        ticket_id,
                        sla_type,
                        event_type,
                        deadline_at,
                        details
                    )

                    SELECT
                        organization_id,
                        id,
                        $3::varchar,
                        'resumed',

                        CASE
                            WHEN $3::varchar = 'first_response'
                            THEN first_response_due_at
                            ELSE resolution_due_at
                        END,

                        $4::jsonb

                    FROM tickets

                    WHERE id = $1
                      AND organization_id = $2

                `, [
                    ticketId,
                    organizationId,
                    item.type,
                    JSON.stringify({
                        source: 'client_public_reply',
                        messageId: reply.id,
                        previousDeadline:
                            item.previousDeadline,
                        pauseSeconds:
                            pauseSeconds.toString(),
                        previousStatus: ticket.status,
                        newStatus: updatedTicket.status,
                        version: updatedTicket.version
                    })
                ]);
            }
        }


        const metadata = {
            messageId: reply.id,
            visibility: 'public',
            authorRole: actor.role,
            version: updatedTicket.version,
            firstResponseCompleted,
            firstResponseAt:
                updatedTicket.first_response_at,
            firstResponseSlaResult,
            autoStatusChanged,
            previousStatus: ticket.status,
            newStatus: updatedTicket.status,
            slaResumed,
            pauseSeconds: pauseSeconds.toString()
        };

        await db.query(`
            INSERT INTO ticket_history (
                organization_id,
                ticket_id,
                performed_by,
                action,
                new_values
            )
            VALUES (
                $1,
                $2,
                $3,
                'ticket_public_reply',
                $4::jsonb
            )
        `, [
            organizationId,
            ticketId,
            actorId,
            JSON.stringify(metadata)
        ]);

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                metadata
            )
            VALUES (
                $1,
                $2,
                'ticket_public_reply',
                'ticket',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organizationId,
            actorId,
            ticketId,
            JSON.stringify(metadata)
        ]);

        const notificationsCreated =
            await notifyTicketMessage(
                db,
                actor,
                ticket,
                reply
            );

        await db.query('COMMIT');

        return {
            message: reply,
            notificationsCreated,
            ticket: updatedTicket,
            firstResponseCompleted,
            firstResponseSlaResult,
            autoStatusChanged,
            previousStatus: ticket.status,
            newStatus: updatedTicket.status,
            slaResumed,
            pauseSeconds: pauseSeconds.toString()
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


// ============================================================
// INTERNAL TICKET NOTE SERVICE
// ============================================================

export async function createInternalNote(
    actorId,
    ticketId,
    input
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = publicReplySchema.parse({
        visibility: 'internal',
        ...input
    });

    if (data.visibility !== 'internal') {

        throw serviceError(
            'ACCESS_DENIED',
            'Internal note service accepts internal messages only'
        );
    }

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'team_member'
            ]
        );

        if (
            ![
                'new',
                'assigned',
                'in_progress',
                'resolving',
                'waiting_client',
                'waiting_internal',
                'reopened'
            ].includes(ticket.status)
        ) {

            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Ticket does not accept internal notes'
            );
        }

        const inserted = await db.query(`
            INSERT INTO ticket_messages (
                organization_id,
                ticket_id,
                author_id,
                message,
                visibility,
                created_at
            )
            VALUES (
                $1,
                $2,
                $3,
                $4,
                'internal',
                clock_timestamp()
            )
            RETURNING
                id,
                organization_id,
                ticket_id,
                author_id,
                message,
                visibility,
                created_at
        `, [
            organizationId,
            ticketId,
            actorId,
            data.message
        ]);

        const note = inserted.rows[0];

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                metadata
            )
            VALUES (
                $1,
                $2,
                'ticket_internal_note',
                'ticket',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organizationId,
            actorId,
            ticketId,
            JSON.stringify({
                messageId: note.id,
                visibility: 'internal',
                authorRole: actor.role
            })
        ]);

        const notificationsCreated =
            await notifyTicketMessage(
                db,
                actor,
                ticket,
                note
            );

        await db.query('COMMIT');

        return {
            message: note,
            notificationsCreated,
            ticket: {
                id: ticket.id,
                status: ticket.status,
                version: ticket.version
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


// ============================================================
// MESSAGE_NOTIFICATION_DELIVERY
// ============================================================

async function notifyTicketMessage(
    db,
    actor,
    ticket,
    message
) {

    const internal =
        message.visibility === 'internal';

    const organizationId =
        ticket.organization_id;

    const staff = await db.query(`
        SELECT u.id, u.role
        FROM users u
        LEFT JOIN support_teams st
          ON st.id = u.team_id
         AND st.organization_id = u.organization_id
        WHERE u.status = 'active'
          AND (
              (
                  u.role = 'administrator'
                  AND u.organization_id = $1
                  AND (
                      ($3::uuid IS NULL AND NOT $2::boolean AND st.status = 'active')
                      OR u.team_id = $3
                  )
              )
              OR (
                  $2::boolean
                  AND u.role = 'super_admin'
              )
          )
    `, [
        organizationId,
        internal,
        ticket.team_id
    ]);

    const recipients = new Set();

    for (const user of staff.rows) {

        recipients.add(user.id);
    }

    // The assignee (Team Lead or Team Member) takes part in both
    // public replies and internal discussion. Only public replies
    // reach the client.

    recipients.add(ticket.assigned_to);

    if (!internal) {

        recipients.add(ticket.created_by);
    }

    recipients.delete(actor.id);
    recipients.delete(null);
    recipients.delete(undefined);

    let notificationsCreated = 0;

    for (const userId of recipients) {

        const result = await createNotification({

            organizationId,
            userId,

            ticketId: ticket.id,

            type: internal
                ? 'ticket_internal_note'
                : 'ticket_reply',

            title: internal
                ? `Internal update on ticket #${ticket.ticket_number}`
                : `New reply on ticket #${ticket.ticket_number}`,

            message: internal
                ? 'An authorized staff member added a private note. Open the ticket to review it.'
                : 'A new public reply is available. Open the ticket to review the conversation.',

            deduplicationKey:
                `ticket:${ticket.id}:message:${message.id}`

        }, db);

        if (result.created) {

            notificationsCreated++;
        }
    }

    return notificationsCreated;
}

import {
    ticketActivityListSchema as messagePaginationSchema
} from '../validators/ticket.validator.js';


// ============================================================
// SECURE TICKET MESSAGE RETRIEVAL
// ============================================================

export async function listTicketMessages(
    actorId,
    ticketId,
    input = {}
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const filters = messagePaginationSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query(`
            BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY
        `);

        const scope = await getTicketReadScope(
            db,
            actorId
        );

        const { actor } = scope;

        const ticketValues = [ticketId];

        const ticketConditions = [
            't.id = $1'
        ];

        if (scope.organizationId) {

            ticketValues.push(scope.organizationId);

            ticketConditions.push(
                `t.organization_id = $${ticketValues.length}`
            );
        }

        if (scope.teamId) {

            ticketValues.push(scope.teamId);

            ticketConditions.push(
                `t.team_id = $${ticketValues.length}`
            );
        }

        if (actor.role === 'client') {

            ticketValues.push(actor.id);

            ticketConditions.push(
                `t.created_by = $${ticketValues.length}`
            );
        }

        if (actor.role === 'team_member') {

            ticketValues.push(actor.id);

            ticketConditions.push(
                `t.assigned_to = $${ticketValues.length}`
            );
        }

        const ticketResult = await db.query(`
            SELECT
                t.id,
                t.organization_id,
                t.team_id,
                t.assigned_to
            FROM tickets t
            WHERE ${ticketConditions.join(' AND ')}
        `, ticketValues);

        if (ticketResult.rowCount !== 1) {

            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }

        const ticket = ticketResult.rows[0];
        const canReadInternal = actorCanReadInternalTicketContent(
            actor,
            ticket
        );

        const messageConditions = [
            'm.organization_id = $1',
            'm.ticket_id = $2'
        ];

        // Client and non-owning Team Lead visibility must be enforced in SQL.

        if (!canReadInternal) {

            messageConditions.push(
                "m.visibility = 'public'"
            );
        }

        const messageValues = [
            ticket.organization_id,
            ticket.id
        ];

        const whereClause =
            messageConditions.join(' AND ');

        // Count only messages visible to the current actor.

        const countResult = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM ticket_messages m
            WHERE ${whereClause}
        `, messageValues);

        const total = countResult.rows[0].total;

        const offset =
            (filters.page - 1) * filters.limit;

        // Sorting direction is restricted to fixed values.

        const direction =
            filters.sortOrder === 'desc'
                ? 'DESC'
                : 'ASC';

        const result = await db.query(`
            SELECT
                m.id,
                m.ticket_id,
                m.author_id,

                u.name AS author_name,
                u.role AS author_role,

                m.message,
                m.visibility,
                m.created_at

            FROM ticket_messages m

            JOIN users u
                ON u.id = m.author_id

            WHERE ${whereClause}

            ORDER BY
                m.created_at ${direction},
                m.id ${direction}

            LIMIT $3
            OFFSET $4

        `, [
            ...messageValues,
            filters.limit,
            offset
        ]);

        const totalPages = Math.ceil(
            total / filters.limit
        );

        await db.query('COMMIT');

        return {

            messages: result.rows,

            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages,
                hasNextPage:
                    filters.page < totalPages,
                hasPreviousPage:
                    filters.page > 1
            },

            access: {
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly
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


// ============================================================
// TRANSACTIONAL TICKET ATTACHMENT UPLOAD
// ============================================================

import {
    attachmentUploadSchema,
    validateAttachmentBatch
} from '../validators/attachment.validator.js';

import {
    ATTACHMENT_LIMITS
} from '../config/attachment.config.js';

import {
    attachmentStorage
} from './storage.service.js';


async function authorizeAttachmentUpload(
    db,
    actorId,
    ticketId,
    data,
    batch,
    {
        reserveCapacity = false
    } = {}
) {
        const {
            actor,
            ticket,
            organizationId
        } = await lockTicketForWrite(
            db,
            actorId,
            ticketId,
            [
                'administrator',
                'team_member',
                'client'
            ]
        );


        // Enforce active ticket lifecycle.

        if (
            ![
                'new',
                'assigned',
                'in_progress',
                'resolving',
                'waiting_client',
                'waiting_internal',
                'reopened'
            ].includes(ticket.status)
        ) {

            throw serviceError(
                'INVALID_TICKET_STATUS',
                'Ticket does not accept new attachments'
            );
        }


        // Clients cannot upload internal attachments.

        if (
            actor.role === 'client' &&
            data.visibility !== 'public'
        ) {

            throw serviceError(
                'ACCESS_DENIED',
                'Clients cannot upload internal attachments'
            );
        }


        // Validate optional message relationship.

        const messageId = data.messageId ?? null;

        if (messageId) {

            const message = await db.query(`
                SELECT id, author_id, visibility
                FROM ticket_messages
                WHERE id = $1
                  AND ticket_id = $2
                  AND organization_id = $3
                FOR SHARE
            `, [
                messageId,
                ticketId,
                organizationId
            ]);

            if (
                message.rowCount !== 1 ||
                (
                    actor.role === 'client' &&
                    message.rows[0].visibility !== 'public'
                )
            ) {

                throw serviceError(
                    'MESSAGE_NOT_FOUND',
                    'Ticket message not found'
                );
            }

            if (
                message.rows[0].visibility !==
                data.visibility
            ) {

                throw serviceError(
                    'ATTACHMENT_VISIBILITY_MISMATCH',
                    'Attachment visibility must match message visibility'
                );
            }

            if (message.rows[0].author_id !== actor.id) {

                throw serviceError(
                    'ACCESS_DENIED',
                    'Attachments can only be added to your own messages'
                );
            }
        }


        // Check capacity while holding the ticket lock.

        const capacity = await db.query(`
            SELECT attachment_count
            FROM tickets
            WHERE id = $1
              AND organization_id = $2
        `, [
            ticketId,
            organizationId
        ]);

        const currentCount =
            Number(capacity.rows[0].attachment_count);

        // ATTACHMENT_EARLY_CAPACITY_V3
        // Count live reservations only during initial reservation.
        // Final persistence validates committed capacity separately.

        let reservedCount = 0;

        if (reserveCapacity) {

            const activeReservations = await db.query(`
                SELECT COUNT(*)::integer AS reserved_count
                FROM attachment_upload_tracking
                WHERE organization_id = $1
                  AND ticket_id = $2
                  AND status = 'pending'
                  AND lease_expires_at > clock_timestamp()
            `, [
                organizationId,
                ticketId
            ]);

            reservedCount =
                activeReservations.rows[0].reserved_count;
        }

        if (
            currentCount +
            reservedCount +
            batch.files.length >
            ATTACHMENT_LIMITS.maxAttachmentsPerTicket
        ) {

            throw serviceError(
                'ATTACHMENT_LIMIT_REACHED',
                'Ticket attachment capacity exceeded'
            );
        }

    return {
        actor,
        ticket,
        organizationId,
        messageId
    };
}

async function reserveAttachmentUpload(
    actorId,
    ticketId,
    data,
    batch
) {

    const db = await pool.connect();

    let transactionStarted = false;
    let commitAttempted = false;
    let releaseError;

    try {

        await db.query('BEGIN');

        transactionStarted = true;

        const {
            actor,
            organizationId
        } = await authorizeAttachmentUpload(
            db,
            actorId,
            ticketId,
            data,
            batch,
            {
                reserveCapacity: true
            }
        );

        const reservation = await reserveUpload(db, {
            organizationId,
            ticketId,
            actorId: actor.id,
            files: batch.files
        });

        commitAttempted = true;

        await db.query('COMMIT');

        transactionStarted = false;

        return reservation;

    } catch (error) {

        if (transactionStarted) {

            try {

                await db.query('ROLLBACK');

            } catch (rollbackError) {

                releaseError = rollbackError;

                throw new AggregateError(
                    [error, rollbackError],
                    'Upload reservation rollback failed'
                );
            }
        }

        if (commitAttempted || !transactionStarted) {

            releaseError = error;
        }

        throw error;

    } finally {

        db.release(releaseError);
    }
}


async function recheckAttachmentUploadAfterScan(
    actorId,
    ticketId,
    data,
    batch,
    reservation
) {

    const db = await pool.connect();

    let transactionStarted = false;
    let releaseError;

    try {

        await db.query('BEGIN');

        transactionStarted = true;

        const {
            actor,
            organizationId
        } = await authorizeAttachmentUpload(
            db,
            actorId,
            ticketId,
            data,
            batch
        );

        if (
            organizationId !== reservation.organizationId ||
            actor.id !== reservation.actorId
        ) {
            throw serviceError(
                'UPLOAD_RESERVATION_INVALID',
                'Upload reservation ownership changed'
            );
        }

        await lockUploadTracking(db, reservation);

        await db.query('COMMIT');

        transactionStarted = false;

    } catch (error) {

        if (transactionStarted) {

            try {
                await db.query('ROLLBACK');
            } catch (rollbackError) {

                releaseError = rollbackError;

                throw new AggregateError(
                    [error, rollbackError],
                    'Post-scan authorization recovery failed'
                );
            }

        } else {

            releaseError = error;
        }

        throw error;

    } finally {

        db.release(releaseError);
    }
}


export async function uploadTicketAttachments(
    actorId,
    ticketId,
    files,
    input = {}
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const data = attachmentUploadSchema.parse(input);

    const batch = validateAttachmentBatch(files);

    // ATTACHMENT_DURABLE_UPLOAD_V2
    // Authorize and reserve capacity before scanner or storage I/O.

    const reservation = await reserveAttachmentUpload(
        actorId,
        ticketId,
        data,
        batch
    );

    let db;

    const storedFiles = [];

    const savedFiles = [];

    let transactionStarted = false;

    let commitAttempted = false;

    let committed = false;

    let releaseError;


    try {

        // ATTACHMENT_MALWARE_PROTECTION_V2
        // Scan only after authorization and capacity reservation.
        // Scanner failures follow durable reservation cleanup.

        await scanAttachmentBatch(batch.files);

        // ATTACHMENT_POST_SCAN_RECHECK_V3
        // Revalidate authorization and reservation ownership
        // before writing any physical attachment.

        await recheckAttachmentUploadAfterScan(
            actorId,
            ticketId,
            data,
            batch,
            reservation
        );

        // Storage operations must not hold database locks.

        for (let index = 0; index < batch.files.length; index++) {

            const renewed = await renewUploadLease(
                reservation.uploadId
            );

            if (renewed !== reservation.entries.length) {

                throw serviceError(
                    'UPLOAD_RESERVATION_INVALID',
                    'Upload reservation expired'
                );
            }

            const file = batch.files[index];

            const entry = reservation.entries[index];

            const stored = await attachmentStorage.save(
                file.buffer,
                entry.storageKey
            );

            if (stored.storageKey === entry.storageKey) {
                savedFiles.push(entry.storageKey);
            }

            if (
                stored.storageKey !== entry.storageKey ||
                stored.sizeBytes !== entry.sizeBytes ||
                stored.checksum !== entry.checksum
            ) {

                throw serviceError(
                    'STORAGE_ERROR',
                    'Stored attachment metadata mismatch'
                );
            }

            storedFiles.push(stored);
        }

        const renewed = await renewUploadLease(
            reservation.uploadId
        );

        if (renewed !== reservation.entries.length) {

            throw serviceError(
                'UPLOAD_RESERVATION_INVALID',
                'Upload reservation expired'
            );
        }

        db = await pool.connect();

        await db.query('BEGIN');

        transactionStarted = true;

        const {
            actor,
            ticket,
            organizationId,
            messageId
        } = await authorizeAttachmentUpload(
            db,
            actorId,
            ticketId,
            data,
            batch
        );


        if (
            organizationId !== reservation.organizationId ||
            actor.id !== reservation.actorId
        ) {

            throw serviceError(
                'UPLOAD_RESERVATION_INVALID',
                'Upload reservation ownership changed'
            );
        }

        await lockUploadTracking(db, reservation);

        const attachments = [];

        // Files are already stored. Persist metadata only.

        for (let index = 0; index < batch.files.length; index++) {

            const file = batch.files[index];

            const stored = storedFiles[index];

            const inserted = await db.query(`
                INSERT INTO attachments (
                    organization_id,
                    ticket_id,
                    message_id,
                    uploaded_by,
                    original_filename,
                    storage_key,
                    mime_type,
                    size_bytes,
                    checksum_sha256,
                    visibility
                )
                VALUES (
                    $1, $2, $3, $4, $5,
                    $6, $7, $8, $9, $10
                )
                RETURNING
                    id,
                    ticket_id,
                    message_id,
                    uploaded_by,
                    original_filename,
                    mime_type,
                    size_bytes,
                    visibility,
                    created_at
            `, [
                organizationId,
                ticketId,
                messageId,
                actor.id,
                file.originalFilename,
                stored.storageKey,
                file.mimeType,
                stored.sizeBytes,
                stored.checksum,
                data.visibility
            ]);

            attachments.push(inserted.rows[0]);
        }


        const metadata = {

            attachmentIds:
                attachments.map(item => item.id),

            messageId,

            visibility: data.visibility,

            fileCount: attachments.length,

            totalBytes: batch.totalBytes,

            uploaderRole: actor.role
        };


        // Internal uploads must not appear in public history.

        if (data.visibility === 'public') {

            await db.query(`
                INSERT INTO ticket_history (
                    organization_id,
                    ticket_id,
                    performed_by,
                    action,
                    new_values
                )
                VALUES (
                    $1, $2, $3,
                    'ticket_attachments_uploaded',
                    $4::jsonb
                )
            `, [
                organizationId,
                ticketId,
                actor.id,
                JSON.stringify(metadata)
            ]);
        }


        // Maintain platform audit records.

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                metadata
            )
            VALUES (
                $1, $2,
                'ticket_attachments_uploaded',
                'ticket',
                $3,
                'success',
                $4::jsonb
            )
        `, [
            organizationId,
            actor.id,
            ticketId,
            JSON.stringify(metadata)
        ]);


        // Recheck license expiry before final persistence.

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

            throw serviceError(
                'LICENSE_EXPIRED',
                'Organization license is read-only'
            );
        }


        await completeUploadTracking(
            db,
            reservation
        );

        commitAttempted = true;

        await db.query('COMMIT');

        committed = true;

        return {

            attachments,

            uploadedCount: attachments.length,

            totalBytes: batch.totalBytes,

            ticket: {
                id: ticket.id,
                status: ticket.status,
                version: ticket.version
            }
        };

    } catch (error) {

        const failures = [error];

        let rollbackConfirmed = !transactionStarted;

        if (db && transactionStarted && !committed) {

            try {

                await db.query('ROLLBACK');

                rollbackConfirmed = true;

            } catch (rollbackError) {

                failures.push(rollbackError);

                releaseError = rollbackError;
            }
        } else if (db && !transactionStarted) {

            releaseError = error;
        }

        // Release the connection before any cleanup operations.

        if (db) {

            db.release(
                releaseError ||
                (commitAttempted && !committed ? error : undefined)
            );

            db = undefined;
        }

        // Scheduling is durable. If COMMIT actually succeeded,
        // its tracking rows were already removed atomically.

        let cleanupScheduled = false;

        if (!committed) {

            try {

                const scheduled = await scheduleUploadCleanup(
                    reservation.uploadId,
                    error.code
                );

                cleanupScheduled =
                    scheduled === reservation.entries.length;

            } catch (trackingError) {

                failures.push(trackingError);

                console.error(
                    'Attachment cleanup scheduling failed',
                    { uploadId: reservation.uploadId }
                );
            }
        }

        // Preserve immediate cleanup for confirmed saved files.
        // Unknown or ambiguous writes remain tracked for recovery.

        if (
            !committed &&
            !commitAttempted &&
            rollbackConfirmed &&
            cleanupScheduled
        ) {

            for (const storageKey of savedFiles.reverse()) {

                try {

                    await attachmentStorage.remove(storageKey);

                } catch (cleanupError) {

                    failures.push(cleanupError);
                }
            }
        }

        if (!committed && commitAttempted) {

            console.error(
                'Attachment commit reconciliation required',
                { uploadId: reservation.uploadId }
            );
        }

        if (failures.length > 1) {

            throw new AggregateError(
                failures,
                'Attachment upload and recovery failed'
            );
        }

        throw error;

    } finally {

        if (db) {

            db.release(releaseError);
        }
    }
}


// ============================================================
// SECURE ATTACHMENT LISTING
// ============================================================

export async function listTicketAttachments(
    actorId,
    ticketId,
    input = {}
) {

    ticketIdSchema.parse({ id: actorId });

    ticketIdSchema.parse({ id: ticketId });

    const filters =
        messagePaginationSchema.parse(input);

    const db = await pool.connect();

    try {

        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const scope = await getTicketReadScope(
            db,
            actorId
        );

        const actorResult = await db.query(`
            SELECT id, role, organization_id, team_id
            FROM users
            WHERE id = $1
        `, [actorId]);

        const actor = actorResult.rows[0];

        if (!actor) {

            throw serviceError(
                'ACCESS_DENIED',
                'Access denied'
            );
        }

        const parameters = [ticketId];

        const conditions = [
            't.id = $1'
        ];

        if (actor.role !== 'super_admin') {

            parameters.push(
                actor.organization_id
            );

            conditions.push(
                `t.organization_id = $${parameters.length}`
            );

            if (actor.role === 'team_member') {
                parameters.push(
                    actor.team_id
                );

                conditions.push(
                    `t.team_id = $${parameters.length}`
                );
            }
        }

        if (actor.role === 'client') {

            parameters.push(actor.id);

            conditions.push(
                `t.created_by = $${parameters.length}`
            );
        }

        if (actor.role === 'team_member') {

            parameters.push(actor.id);

            conditions.push(
                `t.assigned_to = $${parameters.length}`
            );
        }

        const ticketResult = await db.query(`
            SELECT t.id, t.organization_id, t.team_id, t.assigned_to
            FROM tickets t
            WHERE ${conditions.join(' AND ')}
        `, parameters);

        if (ticketResult.rowCount !== 1) {

            throw serviceError(
                'TICKET_NOT_FOUND',
                'Ticket not found'
            );
        }

        const ticket = ticketResult.rows[0];
        const canReadInternal = actorCanReadInternalTicketContent(
            actor,
            ticket
        );

        const attachmentParameters = [
            ticket.id,
            ticket.organization_id
        ];

        const attachmentConditions = [
            'a.ticket_id = $1',
            'a.organization_id = $2'
        ];

        if (!canReadInternal) {

            attachmentConditions.push(
                "a.visibility = 'public'"
            );

            attachmentConditions.push(`
                (
                    a.message_id IS NULL
                    OR EXISTS (
                        SELECT 1
                        FROM ticket_messages m
                        WHERE m.id = a.message_id
                          AND m.ticket_id = a.ticket_id
                          AND m.organization_id =
                              a.organization_id
                          AND m.visibility = 'public'
                    )
                )
            `);
        }

        const where =
            attachmentConditions.join(' AND ');

        const countResult = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM attachments a
            WHERE ${where}
        `, attachmentParameters);

        const total = countResult.rows[0].total;

        const offset =
            (filters.page - 1) * filters.limit;

        const direction =
            filters.sortOrder === 'desc'
                ? 'DESC'
                : 'ASC';

        const records = await db.query(`
            SELECT
                a.id,
                a.ticket_id,
                a.message_id,
                a.uploaded_by,
                u.name AS uploader_name,
                u.role AS uploader_role,
                a.original_filename,
                a.mime_type,
                a.size_bytes,
                a.visibility,
                a.created_at
            FROM attachments a
            JOIN users u
              ON u.id = a.uploaded_by
            WHERE ${where}
            ORDER BY
                a.created_at ${direction},
                a.id ${direction}
            LIMIT $3
            OFFSET $4
        `, [
            ...attachmentParameters,
            filters.limit,
            offset
        ]);

        await db.query('COMMIT');

        return {

            attachments: records.rows,

            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages: Math.ceil(
                    total / filters.limit
                )
            },

            access: {
                licenseStatus:
                    scope.licenseStatus ?? null,

                readOnly:
                    scope.readOnly === true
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


// ============================================================
// SECURE ATTACHMENT DOWNLOAD
// ============================================================

export async function downloadTicketAttachment(
    actorId,
    ticketId,
    attachmentId
) {

    ticketIdSchema.parse({ id: actorId });

    ticketIdSchema.parse({ id: ticketId });

    ticketIdSchema.parse({ id: attachmentId });

    const db = await pool.connect();
    let releaseError;
    let transactionStarted = false;
    let released = false;

    try {

        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        transactionStarted = true;

        const scope = await getTicketReadScope(
            db,
            actorId
        );

        const { actor } = scope;

        const parameters = [
            attachmentId,
            ticketId
        ];

        const conditions = [
            'a.id = $1',
            'a.ticket_id = $2'
        ];

        if (actor.role !== 'super_admin') {

            parameters.push(
                actor.organization_id
            );

            conditions.push(
                `t.organization_id = $${parameters.length}`
            );

            if (actor.role === 'team_member') {
                parameters.push(
                    actor.team_id
                );

                conditions.push(
                    `t.team_id = $${parameters.length}`
                );
            }
        }

        if (actor.role === 'team_member') {

            parameters.push(actor.id);

            conditions.push(
                `t.assigned_to = $${parameters.length}`
            );
        }

        if (actor.role === 'administrator') {
            parameters.push(actor.team_id);

            conditions.push(`
                (
                    t.team_id = $${parameters.length}
                    OR (
                        a.visibility = 'public'
                        AND (
                            a.message_id IS NULL
                            OR EXISTS (
                                SELECT 1
                                FROM ticket_messages m
                                WHERE m.id = a.message_id
                                  AND m.ticket_id = a.ticket_id
                                  AND m.organization_id = a.organization_id
                                  AND m.visibility = 'public'
                            )
                        )
                    )
                )
            `);
        }

        if (actor.role === 'client') {

            parameters.push(actor.id);

            conditions.push(
                `t.created_by = $${parameters.length}`
            );

            conditions.push(
                "a.visibility = 'public'"
            );

            conditions.push(`
                (
                    a.message_id IS NULL
                    OR EXISTS (
                        SELECT 1
                        FROM ticket_messages m
                        WHERE m.id = a.message_id
                          AND m.ticket_id = a.ticket_id
                          AND m.organization_id =
                              a.organization_id
                          AND m.visibility = 'public'
                    )
                )
            `);
        }

        const result = await db.query(`
            SELECT
                a.id,
                a.ticket_id,
                a.message_id,
                a.original_filename,
                a.mime_type,
                a.size_bytes,
                a.visibility,
                a.created_at,
                a.storage_key,
                a.checksum_sha256
            FROM attachments a
            JOIN tickets t
              ON t.id = a.ticket_id
             AND t.organization_id =
                 a.organization_id
            WHERE ${conditions.join(' AND ')}
        `, parameters);

        if (result.rowCount !== 1) {

            throw serviceError(
                'ATTACHMENT_NOT_FOUND',
                'Attachment not found'
            );
        }

        const record = result.rows[0];

        const expectedSize = Number(
            record.size_bytes
        );

        // Authorization and metadata lookup completed.
        // Release the database connection before remote I/O.

        await db.query('COMMIT');

        transactionStarted = false;

        db.release();

        released = true;

        let stored;

        try {

            stored = await attachmentStorage.read(
                record.storage_key,
                {
                    sizeBytes: expectedSize,
                    checksum: record.checksum_sha256
                }
            );

        } catch (storageError) {

            console.error(
                'Attachment storage read failed',
                {
                    attachmentId: record.id,
                    code: storageError.code ||
                        'STORAGE_ERROR'
                }
            );

            throw serviceError(
                'ATTACHMENT_UNAVAILABLE',
                'Attachment temporarily unavailable'
            );
        }

        return {

            attachment: {
                id: record.id,
                ticket_id: record.ticket_id,
                message_id: record.message_id,
                original_filename:
                    record.original_filename,
                mime_type: record.mime_type,
                size_bytes: expectedSize,
                visibility: record.visibility,
                created_at: record.created_at
            },

            buffer: stored.buffer,

            access: {
                licenseStatus:
                    scope.licenseStatus ?? null,

                readOnly:
                    scope.readOnly === true
            }
        };

    } catch (error) {

        try {

            if (transactionStarted && !released) {
                await db.query('ROLLBACK');
            }

        } catch (rollbackError) {

            console.error(
                'Attachment download rollback failed',
                {
                    code: rollbackError.code ||
                        'DATABASE_ERROR'
                }
            );

            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Attachment download transaction failed'
            );
        }

        throw error;

    } finally {
        if (!released) {
            db.release(releaseError);
        }
    }
}


// ============================================================
// SECURE TICKET HISTORY
// ============================================================

async function insertInternalProgressMessage(
    db,
    { organizationId, ticketId, actorId, note }
) {
    await db.query(`
        INSERT INTO ticket_messages (
            organization_id,
            ticket_id,
            author_id,
            message,
            visibility,
            created_at
        )
        VALUES (
            $1,
            $2,
            $3,
            $4,
            'internal',
            clock_timestamp()
        )
    `, [organizationId, ticketId, actorId, note]);
}

async function resolveTicketHistoryAccess(db, actorId, ticketId) {
    const scope = await getTicketReadScope(db, actorId);
    const { actor } = scope;
    const values = [ticketId];
    const conditions = ['t.id = $1'];

    if (scope.organizationId) {
        values.push(scope.organizationId);
        conditions.push(`t.organization_id = $${values.length}`);
    }
    if (scope.teamId) {
        values.push(scope.teamId);
        conditions.push(`t.team_id = $${values.length}`);
    }
    if (actor.role === 'client') {
        values.push(actor.id);
        conditions.push(`t.created_by = $${values.length}`);
    }
    if (actor.role === 'team_member') {
        values.push(actor.id);
        conditions.push(`t.assigned_to = $${values.length}`);
    }

    const ticketResult = await db.query(`
        SELECT t.id, t.organization_id, t.team_id, t.assigned_to
        FROM tickets t
        WHERE ${conditions.join(' AND ')}
    `, values);

    if (ticketResult.rowCount !== 1) {
        throw serviceError('TICKET_NOT_FOUND', 'Ticket not found');
    }

    const ticket = ticketResult.rows[0];
    return {
        scope,
        actor,
        ticket,
        canReadInternal: actorCanReadInternalTicketContent(actor, ticket)
    };
}

export async function listTicketHistory(
    actorId,
    ticketId,
    input = {}
) {

    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const filters = messagePaginationSchema.parse(input);

    const db = await pool.connect();

    let releaseError;

    try {

        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const {
            scope,
            actor,
            ticket,
            canReadInternal
        } = await resolveTicketHistoryAccess(db, actorId, ticketId);

        const client = actor.role === 'client';

        const historyValues = [
            ticket.organization_id,
            ticket.id
        ];

        const historyConditions = [
            'h.organization_id = $1',
            'h.ticket_id = $2'
        ];

        // Client and non-owning Team Lead history uses a strict event allowlist.
        // Unknown and internal events remain restricted to owning staff and Super Admin.

        if (!canReadInternal) {

            historyConditions.push(`
                h.action IN (
                    'ticket_created',
                    'ticket_assigned',
                    'ticket_updated',
                    'ticket_status_changed',
                    'ticket_resolved',
                    'ticket_reopened',
                    'ticket_closed',
                    'ticket_public_reply',
                    'ticket_attachments_uploaded'
                )
            `);

            historyConditions.push(`
                COALESCE(
                    h.new_values ->> 'visibility',
                    'public'
                ) = 'public'
            `);
        }

        const where =
            historyConditions.join(' AND ');

        const count = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM ticket_history h
            WHERE ${where}
        `, historyValues);

        const total = count.rows[0].total;

        const direction =
            filters.sortOrder === 'desc'
                ? 'DESC'
                : 'ASC';

        // History responses contain event metadata, never raw audit values.
        const projection = client
            ? `
                h.id,
                h.ticket_id,
                h.action,
                h.created_at,
                u.role AS actor_role
            `
            : `
                h.id,
                h.ticket_id,
                h.action,
                u.name AS actor_name,
                u.role AS actor_role,
                h.created_at
            `;

        const result = await db.query(`
            SELECT ${projection}
            FROM ticket_history h
            JOIN users u
              ON u.id = h.performed_by
            WHERE ${where}
            ORDER BY
                h.created_at ${direction},
                h.id ${direction}
            LIMIT $3
            OFFSET $4
        `, [
            ...historyValues,
            filters.limit,
            (filters.page - 1) * filters.limit
        ]);

        const totalPages = Math.ceil(
            total / filters.limit
        );

        await db.query('COMMIT');

        return {

            history: result.rows,

            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages,
                hasNextPage:
                    filters.page < totalPages,
                hasPreviousPage:
                    filters.page > 1
            },

            access: {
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
                'History transaction failed'
            );
        }

        throw error;

    } finally {

        db.release(releaseError);
    }
}

export async function listTicketTimeline(
    actorId,
    ticketId,
    input = {}
) {
    ticketIdSchema.parse({ id: actorId });
    ticketIdSchema.parse({ id: ticketId });

    const filters = messagePaginationSchema.parse(input);

    const db = await pool.connect();

    let releaseError;

    try {
        await db.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const {
            scope,
            actor,
            ticket,
            canReadInternal
        } = await resolveTicketHistoryAccess(db, actorId, ticketId);

        const client = actor.role === 'client';

        const timelineValues = [
            ticket.organization_id,
            ticket.id
        ];

        const timelineConditions = [
            'h.organization_id = $1',
            'h.ticket_id = $2'
        ];

        if (!canReadInternal) {
            timelineConditions.push(`
                h.action IN (
                    'ticket_created',
                    'ticket_assigned',
                    'ticket_updated',
                    'ticket_status_changed',
                    'ticket_resolved',
                    'ticket_review_approved',
                    'ticket_reopened',
                    'ticket_closed',
                    'ticket_public_reply',
                    'ticket_attachments_uploaded'
                )
            `);

            timelineConditions.push(`
                COALESCE(
                    h.new_values ->> 'visibility',
                    'public'
                ) = 'public'
            `);
        }

        const where = timelineConditions.join(' AND ');

        const count = await db.query(`
            SELECT COUNT(*)::integer AS total
            FROM ticket_history h
            WHERE ${where}
        `, timelineValues);

        const total = count.rows[0].total;
        const direction = filters.sortOrder === 'desc' ? 'DESC' : 'ASC';

        const projection = `
            h.id,
            h.ticket_id,
            h.action,
            h.created_at,
            u.role AS actor_role,
            ${client ? 'NULL::text' : 'u.name'} AS actor_name,
            h.previous_values ->> 'status' AS previous_status,
            h.new_values ->> 'status' AS status,
            COALESCE(h.new_values ->> 'visibility', 'public') AS visibility,
            st.name AS assigned_team_name,
            assignee.name AS assignee_name,
            h.new_values ->> 'reviewStatus' AS review_status,
            CASE
                WHEN h.action = 'ticket_status_changed'
                     AND COALESCE(h.new_values ->> 'visibility', 'public') = 'public'
                    THEN NULLIF(h.new_values ->> 'publicRemark', '')
                WHEN h.action = 'ticket_resolved'
                    THEN COALESCE(
                        NULLIF(h.new_values ->> 'publicRemark', ''),
                        NULLIF(h.new_values ->> 'resolution', '')
                    )
                WHEN h.action = 'ticket_reopened'
                    THEN COALESCE(
                        NULLIF(h.new_values ->> 'reviewReason', ''),
                        NULLIF(h.new_values ->> 'reason', '')
                    )
                WHEN h.action IN ('ticket_closed', 'ticket_review_approved')
                    THEN NULLIF(h.new_values ->> 'reason', '')
                ELSE NULL
            END AS public_remark
            ${canReadInternal
                ? `,
                CASE
                    WHEN COALESCE(h.new_values ->> 'visibility', 'public') = 'internal'
                        THEN COALESCE(
                            NULLIF(h.new_values ->> 'internalNote', ''),
                            NULLIF(h.new_values ->> 'reason', '')
                        )
                    ELSE COALESCE(
                        NULLIF(h.new_values ->> 'internalNote', ''),
                        CASE
                            WHEN h.action = 'ticket_status_changed'
                                THEN NULLIF(h.new_values ->> 'reason', '')
                            ELSE NULL
                        END
                    )
                END AS internal_note`
                : ''}
        `;

        const result = await db.query(`
            SELECT ${projection}
            FROM ticket_history h
            JOIN users u
              ON u.id = h.performed_by
            LEFT JOIN users assignee
              ON assignee.id::text = (h.new_values ->> 'assignedTo')
            LEFT JOIN support_teams st
              ON st.id::text = (h.new_values ->> 'teamId')
            WHERE ${where}
            ORDER BY
                h.created_at ${direction},
                h.id ${direction}
            LIMIT $3
            OFFSET $4
        `, [
            ...timelineValues,
            filters.limit,
            (filters.page - 1) * filters.limit
        ]);

        const totalPages = Math.ceil(total / filters.limit);

        await db.query('COMMIT');

        return {
            timeline: result.rows,
            pagination: {
                page: filters.page,
                limit: filters.limit,
                total,
                totalPages,
                hasNextPage: filters.page < totalPages,
                hasPreviousPage: filters.page > 1
            },
            access: {
                licenseStatus: scope.licenseStatus,
                readOnly: scope.readOnly,
                canReadInternal
            }
        };
    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;
            throw new AggregateError(
                [error, rollbackError],
                'Timeline transaction failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}
