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
            `Ticket Closure Team ${label}`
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

import {
    closeTicket
} from '../src/services/ticket.service.js';


async function close(actorId, ticket, reason) {

    const input = {
        version: ticket.version
    };

    if (reason !== undefined) {
        input.reason = reason;
    }

    return closeTicket(
        actorId,
        ticket.id,
        input
    );
}


async function closureCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_closed'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_closed'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_closed'
            ) AS notifications

    `, [ticketId]);

    return result.rows[0];
}


async function getSlaEvents(ticketId) {

    const result = await pool.query(`
        SELECT *
        FROM sla_events
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    return result.rows;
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


    console.log('\n===== CLOSURE AUTHORIZATION =====');

    const resolved = await prepareResolved(
        a,
        'Client closure test'
    );

    const originalEvents = await getSlaEvents(
        resolved.id
    );

    await reject(
        'Client cannot close a resolved ticket',
        () => close(
            a.clientId,
            resolved,
            'Resolution accepted'
        ),
        'ACCESS_DENIED'
    );

    const closed = await close(
        a.adminId,
        resolved,
        'Resolution accepted'
    );

    assert.equal(
        closed.ticket.status,
        'closed'
    );

    pass('Administrator can close resolved ticket');

    assert.equal(
        closed.previousStatus,
        'resolved'
    );

    pass('Previous status correctly returned');

    assert.ok(closed.ticket.closed_at);

    pass('Closure timestamp recorded');

    assert.ok(
        milliseconds(closed.ticket.closed_at) >=
        milliseconds(resolved.resolved_at)
    );

    pass('Closure timestamp follows resolution');

    assert.equal(
        closed.ticket.version,
        resolved.version + 1
    );

    pass('Ticket version incremented');

    assert.equal(
        closed.ticket.resolution,
        resolved.resolution
    );

    pass('Resolution description preserved');

    assert.deepEqual(
        closed.ticket.resolved_at,
        resolved.resolved_at
    );

    pass('Resolution timestamp preserved');

    assert.deepEqual(
        closed.ticket.first_response_at,
        resolved.first_response_at
    );

    pass('First-response timestamp preserved');

    assert.deepEqual(
        closed.ticket.first_response_due_at,
        resolved.first_response_due_at
    );

    pass('First-response deadline preserved');

    assert.deepEqual(
        closed.ticket.resolution_due_at,
        resolved.resolution_due_at
    );

    pass('Resolution deadline preserved');

    assert.equal(
        Number(closed.ticket.sla_paused_seconds),
        Number(resolved.sla_paused_seconds)
    );

    pass('Accumulated SLA pause preserved');

    assert.equal(
        closed.ticket.assigned_to,
        resolved.assigned_to
    );

    pass('Administrator assignment preserved');

    assert.equal(
        closed.ticket.reopen_count,
        resolved.reopen_count
    );

    pass('Reopen count preserved');

    assert.equal(
        closed.slaPreserved,
        true
    );

    pass('SLA preservation confirmed');

    assert.deepEqual(
        await getSlaEvents(resolved.id),
        originalEvents
    );

    pass('All existing SLA events unchanged');

    assert.equal(
        closed.notificationsCreated,
        1
    );

    pass('Administrator notified');

    assert.deepEqual(
        await closureCounts(resolved.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Closure events persisted exactly once');


    console.log('\n===== CLOSURE HISTORY =====');

    const history = await pool.query(`
        SELECT previous_values, new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_closed'
    `, [resolved.id]);

    assert.equal(history.rowCount, 1);

    assert.equal(
        history.rows[0].previous_values.status,
        'resolved'
    );

    pass('Previous status preserved in history');

    assert.equal(
        history.rows[0].new_values.status,
        'closed'
    );

    pass('New status recorded in history');

    assert.equal(
        history.rows[0].new_values.reason,
        'Resolution accepted'
    );

    pass('Closure reason recorded');


    console.log('\n===== TERMINAL STATUS ENFORCEMENT =====');

    await reject(
        'Closed ticket cannot be closed again',
        () => close(a.adminId, closed.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Closed ticket cannot be reopened',
        () => reopen(a.adminId, closed.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Closed ticket cannot be resolved again',
        () => resolve(a, closed.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Closed ticket cannot return to In Progress',
        () => updateTicketStatus(
            a.adminId,
            closed.ticket.id,
            {
                status: 'in_progress',
                version: closed.ticket.version
            }
        ),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Closed ticket cannot be reassigned',
        () => assignTicket(
            a.adminId,
            closed.ticket.id,
            {
                administratorId: a.adminId,
                version: closed.ticket.version
            }
        ),
        'INVALID_TICKET_STATUS'
    );

    await reject(
        'Stale closure version rejected',
        () => close(a.adminId, resolved),
        'VERSION_CONFLICT'
    );


    console.log('\n===== INVALID CLOSURE STATES =====');

    const fresh = await makeTicket(
        a,
        'New ticket closure rejection'
    );

    await reject(
        'New ticket cannot be closed',
        () => close(a.adminId, fresh),
        'ACCESS_DENIED'
    );

    const assigned = await prepareAssigned(
        a,
        'Assigned ticket closure rejection'
    );

    await reject(
        'Assigned ticket cannot be closed',
        () => close(a.adminId, assigned),
        'INVALID_TICKET_TRANSITION'
    );

    const working = await prepareWorking(
        a,
        'Working ticket closure rejection'
    );

    await reject(
        'In Progress ticket cannot be closed',
        () => close(a.adminId, working),
        'INVALID_TICKET_TRANSITION'
    );

    const reopenSource = await prepareResolved(
        a,
        'Reopened ticket closure rejection'
    );

    const reopened = await reopen(
        a.clientId,
        reopenSource
    );

    await reject(
        'Reopened ticket must be resolved before closure',
        () => close(a.adminId, reopened.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    const incomplete = await prepareResolved(
        a,
        'Incomplete resolution state test'
    );

    await pool.query(`
        UPDATE tickets
        SET resolution = NULL
        WHERE id = $1
    `, [incomplete.id]);

    await reject(
        'Incomplete resolution state rejected',
        () => close(a.adminId, incomplete),
        'INVALID_TICKET_STATE'
    );


    console.log('\n===== ROLE AND TENANT SECURITY =====');

    const secured = await prepareResolved(
        a,
        'Closure security test'
    );

    await reject(
        'Foreign administrator cannot close ticket',
        () => close(b.adminId, secured),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client cannot close ticket',
        () => close(b.clientId, secured),
        'ACCESS_DENIED'
    );

    const adminOwned = await createTicket(
        a.adminId,
        {
            subject: 'Administrator owned closure test',
            description:
                'Test closure ownership within organization.'
        }
    );

    const adminAssigned = await assignTicket(
        a.adminId,
        adminOwned.ticket.id,
        {
            administratorId: a.adminId,
            version: adminOwned.ticket.version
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
        'Client cannot close another user ticket',
        () => close(a.clientId, adminResolved.ticket),
        'ACCESS_DENIED'
    );

    const adminClosed = await close(
        a.adminId,
        secured
    );

    assert.equal(
        adminClosed.ticket.status,
        'closed'
    );

    pass('Administrator can close organization ticket');

    const noReasonHistory = await pool.query(`
        SELECT new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_closed'
    `, [secured.id]);

    assert.equal(
        noReasonHistory.rows[0].new_values.reason,
        null
    );

    pass('Closure without reason supported');

    const superSource = await prepareResolved(
        a,
        'Super Admin closure test'
    );

    await reject(
        'Super Admin cannot close tickets',
        () => close(superAdminId, superSource),
        'ACCESS_DENIED'
    );

    const administratorClosed = await close(
        a.adminId,
        superSource
    );

    assert.equal(administratorClosed.ticket.status, 'closed');
    pass('Organization Administrator can close resolved ticket');


    console.log('\n===== UNCONFIGURED SLA =====');

    const noSla = await prepareResolved(
        b,
        'Closure without SLA'
    );

    const noSlaClosed = await close(
        b.adminId,
        noSla
    );

    assert.equal(
        noSlaClosed.ticket.status,
        'closed'
    );

    pass('Ticket without SLA can be closed');

    assert.deepEqual(
        await getSlaEvents(noSla.id),
        []
    );

    pass('No fabricated SLA events generated');


    console.log('\n===== LICENSE ENFORCEMENT =====');

    const licensed = await prepareResolved(
        a,
        'Expired license closure test'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks client closure',
        () => close(a.clientId, licensed),
        'ACCESS_DENIED'
    );

    await reject(
        'Expired license blocks administrator closure',
        () => close(a.adminId, licensed),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin closure remains forbidden regardless of license',
        () => close(superAdminId, licensed),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== CONCURRENT CLOSURE =====');

    const concurrent = await prepareResolved(
        a,
        'Concurrent closure test'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => close(a.adminId, concurrent)
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    assert.equal(successful.length, 1);

    pass('Exactly one concurrent closure succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 requests rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing requests rejected as stale');

    assert.deepEqual(
        await closureCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Concurrent closure creates one event set');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(
        finalTicket.ticket.status,
        'closed'
    );

    assert.equal(
        finalTicket.ticket.version,
        concurrent.version + 1
    );

    pass('Final concurrent ticket state consistent');


    console.log('\n===== CLOSE VS REOPEN RACE =====');

    const competing = await prepareResolved(
        a,
        'Closure versus reopening race'
    );

    const race = await Promise.allSettled([
        close(a.adminId, competing),
        reopen(a.clientId, competing)
    ]);

    assert.equal(
        race.filter(
            result => result.status === 'fulfilled'
        ).length,
        1
    );

    pass('Only one competing lifecycle action succeeded');

    const failed = race.find(
        result => result.status === 'rejected'
    );

    assert.equal(
        failed.reason.code,
        'VERSION_CONFLICT'
    );

    pass('Competing lifecycle action rejected as stale');

    const raceTicket = await getTicketDetails(
        superAdminId,
        competing.id
    );

    assert.ok(
        ['closed', 'reopened'].includes(
            raceTicket.ticket.status
        )
    );

    assert.equal(
        raceTicket.ticket.version,
        competing.version + 1
    );

    pass('Competing lifecycle actions preserve consistent state');

    const closeEvents = await closureCounts(
        competing.id
    );

    const reopenEvents = await reopeningCounts(
        competing.id
    );

    assert.equal(
        closeEvents.history + reopenEvents.history,
        1
    );

    assert.equal(
        closeEvents.audit + reopenEvents.audit,
        1
    );

    assert.equal(
        closeEvents.notifications +
        reopenEvents.notifications,
        1
    );

    pass('Only winning lifecycle action creates events');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(
        pool.idleCount,
        pool.totalCount
    );

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`CLOSURE INTEGRATION TESTS: ${passed} PASSED`);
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
