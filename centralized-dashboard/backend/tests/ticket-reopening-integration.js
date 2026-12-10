import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    getTicketDetails,
    assignTicket,
    updateTicket
} from '../src/services/ticket.service.js';

const suffix = randomUUID();
const fixtures = [];

let passed = 0;
let superAdminId;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function reject(name, callback, code) {
    await assert.rejects(
        callback,
        error => error.code === code
    );

    pass(name);
}

async function createFixture(label) {

    const fixture = {
        id: randomUUID(),
        adminId: randomUUID(),
        clientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Ticket Update Test ${label} ${suffix}`
    };

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            fixture.id,
            `UPDATE-${label}-${suffix.slice(0, 20)}`,
            fixture.name,
            `${fixture.id}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, $3, 'active')
        `, [
            fixture.id,
            fixture.id,
            `Ticket Reopening Team ${label}`
        ]);

        for (const user of [
            {
                id: fixture.adminId,
                role: 'administrator'
            },
            {
                id: fixture.clientId,
                role: 'client'
            }
        ]) {

            await db.query(`
                INSERT INTO users (
                    id, organization_id, team_id,
                    name, username, email,
                    password_hash, role,
                    status, must_change_password
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    'TEST_ONLY_INVALID_HASH',
                    $7, 'active', FALSE
                )
            `, [
                user.id,
                fixture.id,
                fixture.id,
                `Assignment Test ${user.role}`,
                `update-${user.id}`,
                `${user.id}@example.invalid`,
                user.role
            ]);
        }

        await db.query(`
            INSERT INTO organization_licenses (
                id, organization_id,
                starts_at, expires_at,
                max_users, created_by
            )
            VALUES (
                $1, $2,
                NOW() - INTERVAL '1 day',
                NOW() + INTERVAL '365 days',
                100, $3
            )
        `, [
            fixture.licenseId,
            fixture.id,
            superAdminId
        ]);

        await db.query('COMMIT');

        fixtures.push(fixture);

        return fixture;

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

async function makeTicket(fixture, subject) {

    const result = await createTicket(
        fixture.clientId,
        {
            subject,
            description:
                'Temporary ticket update integration test.'
        }
    );

    return result.ticket;
}

async function assignmentCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_assigned'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_assigned'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_assigned'
            ) AS notifications
    `, [ticketId]);

    return result.rows[0];
}

async function cleanup(fixture) {

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        const identity = await db.query(`
            SELECT id
            FROM organizations
            WHERE id = $1 AND name = $2
            FOR UPDATE
        `, [fixture.id, fixture.name]);

        assert.equal(identity.rowCount, 1);

        for (const table of [
            'notifications',
            'audit_logs',
            'attachments',
            'sla_events',
            'ticket_messages',
            'ticket_history',
            'tickets',
            'sla_policies'
        ]) {

            await db.query(`
                DELETE FROM ${table}
                WHERE organization_id = $1
            `, [fixture.id]);
        }

        await db.query(`
            DELETE FROM license_history
            WHERE license_id = $1
        `, [fixture.licenseId]);

        await db.query(`
            DELETE FROM organization_licenses
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM sessions
            WHERE user_id IN (
                SELECT id FROM users
                WHERE organization_id = $1
            )
        `, [fixture.id]);

        await db.query(`
            DELETE FROM users
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM support_teams
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM organizations
            WHERE id = $1 AND name = $2
        `, [fixture.id, fixture.name]);

        await db.query('COMMIT');

        console.log(`Cleaned fixture: ${fixture.id}`);

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

async function updateCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_updated'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_updated'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'recalculated'
            ) AS recalculations
    `, [ticketId]);

    return result.rows[0];
}

async function addPolicy(
    fixture,
    priority,
    response,
    resolution,
    pause = true
) {

    const result = await pool.query(`
        INSERT INTO sla_policies (
            organization_id,
            priority,
            first_response_minutes,
            resolution_minutes,
            warning_percentage,
            pause_on_waiting_client,
            is_active
        )
        VALUES ($1, $2, $3, $4, 80, $5, TRUE)
        RETURNING id
    `, [
        fixture.id,
        priority,
        response,
        resolution,
        pause
    ]);

    return result.rows[0].id;
}

function milliseconds(value) {
    return new Date(value).getTime();
}


import {
    updateTicketStatus
} from '../src/services/ticket.service.js';

async function statusCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_status_changed'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_status_changed'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'paused'
            ) AS paused,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function prepareAssigned(fixture, subject) {

    const ticket = await makeTicket(
        fixture,
        subject
    );

    const assigned = await assignTicket(
        fixture.adminId,
        ticket.id,
        {
            administratorId: fixture.adminId,
            version: ticket.version
        }
    );

    return assigned.ticket;
}

import {
    resolveTicket
} from '../src/services/ticket.service.js';


async function prepareWorking(fixture, subject) {

    const assigned = await prepareAssigned(
        fixture,
        subject
    );

    const started = await updateTicketStatus(
        fixture.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: assigned.version
        }
    );

    return started.ticket;
}


async function resolutionCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_resolved'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_resolved'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_resolved'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'met'
            ) AS met,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'breached'
            ) AS breached,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function resolve(
    fixture,
    ticket,
    actorId = fixture.adminId
) {

    return resolveTicket(
        actorId,
        ticket.id,
        {
            resolution: 'Issue investigated and successfully resolved.',
            version: ticket.version
        }
    );
}

import {
    reopenTicket
} from '../src/services/ticket.service.js';


async function prepareResolved(fixture, subject) {

    const working = await prepareWorking(
        fixture,
        subject
    );

    const result = await resolve(
        fixture,
        working
    );

    return result.ticket;
}


async function reopen(actorId, ticket) {

    return reopenTicket(
        actorId,
        ticket.id,
        {
            reason: 'The reported issue still persists.',
            version: ticket.version
        }
    );
}


async function reopeningCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_reopened'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_reopened'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_reopened'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND sla_type = 'resolution'
                  AND event_type = 'recalculated'
            ) AS recalculated,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND sla_type = 'resolution'
                  AND event_type = 'breached'
            ) AS breached

    `, [ticketId]);

    return result.rows[0];
}


try {

    assertTestDatabaseEnvironment();

    const admin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);

    superAdminId = admin.rows[0].id;

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Two isolated organizations created');

    await addPolicy(
        a, 'medium', 120, 1440, true
    );

    pass('SLA policy configured');


    console.log('\n===== CLIENT REOPENING =====');

    const resolved = await prepareResolved(
        a,
        'Client reopening test'
    );

    const reopened = await reopen(
        a.clientId,
        resolved
    );

    assert.equal(
        reopened.ticket.status,
        'reopened'
    );

    pass('Client can reopen own resolved ticket');

    assert.equal(
        reopened.previousStatus,
        'resolved'
    );

    pass('Previous status correctly returned');

    assert.equal(
        reopened.ticket.resolution,
        null
    );

    pass('Current resolution cleared');

    assert.equal(
        reopened.ticket.resolved_at,
        null
    );

    pass('Current resolution timestamp cleared');

    assert.equal(
        reopened.ticket.closed_at,
        null
    );

    pass('Reopened ticket remains unclosed');

    assert.equal(
        reopened.ticket.reopen_count,
        resolved.reopen_count + 1
    );

    pass('Reopen count incremented');

    assert.equal(
        reopened.ticket.version,
        resolved.version + 1
    );

    pass('Ticket version incremented');

    assert.equal(
        reopened.ticket.assigned_to,
        resolved.assigned_to
    );

    pass('Original administrator assignment preserved');

    assert.deepEqual(
        reopened.ticket.first_response_at,
        resolved.first_response_at
    );

    pass('Original first-response timestamp preserved');

    assert.deepEqual(
        reopened.ticket.first_response_due_at,
        resolved.first_response_due_at
    );

    pass('First-response deadline preserved');

    assert.deepEqual(
        reopened.ticket.resolution_due_at,
        resolved.resolution_due_at
    );

    pass('Original resolution deadline preserved');

    assert.equal(
        Number(reopened.ticket.sla_paused_seconds),
        Number(resolved.sla_paused_seconds)
    );

    pass('Accumulated SLA pause duration preserved');

    assert.equal(
        reopened.ticket.sla_paused_at,
        null
    );

    pass('Reopened SLA is not paused');

    assert.equal(
        reopened.resolutionSlaStatus,
        'on_track'
    );

    pass('Future resolution deadline remains on track');

    assert.equal(
        reopened.notificationsCreated,
        1
    );

    pass('Administrator notified');

    assert.deepEqual(
        await reopeningCounts(resolved.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            recalculated: 1,
            breached: 0
        }
    );

    pass('Reopening events persisted exactly once');


    console.log('\n===== HISTORY PRESERVATION =====');

    const history = await pool.query(`
        SELECT previous_values, new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_reopened'
    `, [resolved.id]);

    assert.equal(history.rowCount, 1);

    assert.equal(
        history.rows[0].previous_values.resolution,
        resolved.resolution
    );

    pass('Previous resolution description preserved');

    assert.equal(
        history.rows[0].new_values.reason,
        'The reported issue still persists.'
    );

    pass('Reopening reason preserved');

    assert.equal(
        history.rows[0].new_values.status,
        'reopened'
    );

    pass('Reopening history records new status');


    console.log('\n===== REPEATED REOPENING =====');

    await reject(
        'Already reopened ticket cannot reopen again',
        () => reopen(a.clientId, reopened.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Stale reopening version rejected',
        () => reopen(a.clientId, resolved),
        'VERSION_CONFLICT'
    );

    const workingAgain = await updateTicketStatus(
        a.adminId,
        reopened.ticket.id,
        {
            status: 'in_progress',
            version: reopened.ticket.version
        }
    );

    assert.equal(
        workingAgain.ticket.status,
        'in_progress'
    );

    pass('Reopened ticket returns to In Progress');

    const resolvedAgain = await resolve(
        a,
        workingAgain.ticket
    );

    assert.equal(
        resolvedAgain.ticket.status,
        'resolved'
    );

    pass('Reopened ticket can be resolved again');

    const reopenedAgain = await reopen(
        a.adminId,
        resolvedAgain.ticket
    );

    assert.equal(
        reopenedAgain.ticket.reopen_count,
        2
    );

    pass('Second reopening increments count correctly');

    assert.deepEqual(
        reopenedAgain.ticket.resolution_due_at,
        resolved.resolution_due_at
    );

    pass('Repeated reopening does not reset SLA deadline');

    assert.deepEqual(
        await reopeningCounts(resolved.id),
        {
            history: 2,
            audit: 2,
            notifications: 2,
            recalculated: 2,
            breached: 0
        }
    );

    pass('Repeated reopening maintains consistent events');


    console.log('\n===== INVALID STATUS TRANSITIONS =====');

    const fresh = await makeTicket(
        a,
        'New ticket reopening rejection'
    );

    await reject(
        'Unassigned ticket cannot be reopened',
        () => reopen(a.adminId, fresh),
        'ACCESS_DENIED'
    );

    const working = await prepareWorking(
        a,
        'Working ticket reopening rejection'
    );

    await reject(
        'In Progress ticket cannot be reopened',
        () => reopen(a.adminId, working),
        'INVALID_TICKET_TRANSITION'
    );

    const closed = await prepareResolved(
        a,
        'Closed ticket reopening rejection'
    );

    await pool.query(`
        UPDATE tickets
        SET status = 'closed',
            closed_at = clock_timestamp()
        WHERE id = $1
    `, [closed.id]);

    await reject(
        'Closed ticket cannot be reopened',
        () => reopen(a.adminId, closed),
        'INVALID_TICKET_TRANSITION'
    );


    console.log('\n===== SLA BREACH ON REOPENING =====');

    const overdue = await prepareResolved(
        a,
        'Overdue reopening test'
    );

    await pool.query(`
        UPDATE tickets
        SET created_at =
                NOW() - INTERVAL '30 hours',
            first_response_at =
                NOW() - INTERVAL '29 hours',
            first_response_due_at =
                NOW() - INTERVAL '28 hours',
            resolved_at =
                NOW() - INTERVAL '7 hours',
            resolution_due_at =
                NOW() - INTERVAL '6 hours'
        WHERE id = $1
    `, [overdue.id]);

    const late = await reopen(
        a.clientId,
        overdue
    );

    assert.equal(
        late.resolutionSlaStatus,
        'breached'
    );

    pass('Overdue resolution deadline detected');

    assert.equal(
        (await reopeningCounts(overdue.id)).breached,
        1
    );

    pass('Resolution breach event recorded');

    const breach = await pool.query(`
        SELECT id, deadline_at, details
        FROM sla_events
        WHERE ticket_id = $1
          AND sla_type = 'resolution'
          AND event_type = 'breached'
    `, [overdue.id]);

    assert.equal(
        breach.rows[0].details.source,
        'ticket_reopened'
    );

    pass('Breach event identifies reopening source');

    assert.deepEqual(
        breach.rows[0].deadline_at,
        late.ticket.resolution_due_at
    );

    pass('Breach uses preserved SLA deadline');


    console.log('\n===== TENANT AND ROLE SECURITY =====');

    const secured = await prepareResolved(
        a,
        'Reopening security test'
    );

    await reject(
        'Foreign administrator cannot reopen ticket',
        () => reopen(b.adminId, secured),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client cannot reopen ticket',
        () => reopen(b.clientId, secured),
        'TICKET_NOT_FOUND'
    );

    const adminOwnedWorking = await createTicket(
        a.adminId,
        {
            subject: 'Administrator owned ticket',
            description:
                'Test ticket for client ownership enforcement.'
        }
    );

    const adminAssigned = await assignTicket(
        a.adminId,
        adminOwnedWorking.ticket.id,
        {
            administratorId: a.adminId,
            version: adminOwnedWorking.ticket.version
        }
    );

    const adminStarted = await updateTicketStatus(
        a.adminId,
        adminAssigned.ticket.id,
        {
            status: 'in_progress',
            version: adminAssigned.ticket.version
        }
    );

    const adminResolved = await resolve(
        a,
        adminStarted.ticket
    );

    await reject(
        'Client cannot reopen another user ticket in same organization',
        () => reopen(a.clientId, adminResolved.ticket),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Super Admin cannot reopen tickets',
        () => reopen(superAdminId, secured),
        'ACCESS_DENIED'
    );


    console.log('\n===== UNCONFIGURED SLA =====');

    const noSla = await prepareResolved(
        b,
        'Reopening without SLA policy'
    );

    const noSlaReopened = await reopen(
        b.clientId,
        noSla
    );

    assert.equal(
        noSlaReopened.ticket.status,
        'reopened'
    );

    pass('Ticket without SLA can be reopened');

    assert.equal(
        noSlaReopened.resolutionSlaStatus,
        null
    );

    pass('No fabricated SLA status returned');

    const noSlaCounts = await reopeningCounts(
        noSla.id
    );

    assert.equal(noSlaCounts.recalculated, 0);
    assert.equal(noSlaCounts.breached, 0);

    pass('No SLA events generated without policy');


    console.log('\n===== LICENSE ENFORCEMENT =====');

    const licensed = await prepareResolved(
        a,
        'Expired license reopening rejection'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks client reopening',
        () => reopen(a.clientId, licensed),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Expired license blocks administrator reopening',
        () => reopen(a.adminId, licensed),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin reopening remains forbidden regardless of license',
        () => reopen(superAdminId, licensed),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== CONCURRENT REOPENING =====');

    const concurrent = await prepareResolved(
        a,
        'Concurrent reopening test'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => reopen(a.clientId, concurrent)
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    assert.equal(successful.length, 1);

    pass('Exactly one concurrent reopening succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 requests rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing requests rejected as stale');

    assert.deepEqual(
        await reopeningCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            recalculated: 1,
            breached: 0
        }
    );

    pass('Concurrent reopening creates one event set');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(
        finalTicket.ticket.status,
        'reopened'
    );

    assert.equal(
        finalTicket.ticket.reopen_count,
        concurrent.reopen_count + 1
    );

    assert.equal(
        finalTicket.ticket.version,
        concurrent.version + 1
    );

    pass('Final concurrent ticket state consistent');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(
        pool.idleCount,
        pool.totalCount
    );

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`REOPENING INTEGRATION TESTS: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('\nTEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    for (const fixture of fixtures.reverse()) {

        try {

            await cleanup(fixture);

            const remaining = await pool.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
            `, [fixture.id]);

            assert.equal(remaining.rowCount, 0);

        } catch (error) {

            console.error(
                'Cleanup failed:',
                fixture.id,
                error.message
            );

            process.exitCode = 1;
        }
    }

    await pool.end();
}
