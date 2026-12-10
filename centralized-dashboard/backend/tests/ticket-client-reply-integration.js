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
            `Ticket Client Reply Team ${label}`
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
    createPublicReply,
    createInternalNote
} from '../src/services/ticket.service.js';


async function prepareWaiting(fixture, subject) {

    const working = await prepareWorking(
        fixture,
        subject
    );

    await updateTicketStatus(
        fixture.adminId,
        working.id,
        {
            status: 'waiting_client',
            version: working.version
        }
    );

    return (
        await getTicketDetails(
            fixture.adminId,
            working.id
        )
    ).ticket;
}


async function simulatePause(fixture, ticketId) {

    await pool.query(`
        UPDATE tickets
        SET sla_paused_at =
            clock_timestamp() - INTERVAL '120 seconds'
        WHERE id = $1
          AND sla_paused_at IS NOT NULL
    `, [ticketId]);

    return (
        await getTicketDetails(
            fixture.adminId,
            ticketId
        )
    ).ticket;
}


async function resumeEvents(ticketId) {

    const result = await pool.query(`
        SELECT *
        FROM sla_events
        WHERE ticket_id = $1
          AND event_type = 'resumed'
        ORDER BY sla_type, id
    `, [ticketId]);

    return result.rows;
}


async function reply(fixture, ticketId) {

    return createPublicReply(
        fixture.clientId,
        ticketId,
        {
            message: 'Here is the requested information.'
        }
    );
}


async function messageCount(ticketId) {

    const result = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM ticket_messages
        WHERE ticket_id = $1
    `, [ticketId]);

    return result.rows[0].count;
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

    await addPolicy(a, 'medium', 30, 240, true);
    await addPolicy(b, 'medium', 30, 240, false);

    pass('Enabled and disabled SLA pause policies configured');


    console.log('\n===== AUTOMATIC STATUS TRANSITION =====');

    const waiting = await prepareWaiting(
        a,
        'Automatic client reply transition'
    );

    const before = await simulatePause(
        a,
        waiting.id
    );

    assert.equal(before.status, 'waiting_client');
    assert.ok(before.sla_paused_at);

    pass('Waiting Client ticket has active SLA pause');

    const result = await reply(a, before.id);

    assert.equal(result.autoStatusChanged, true);

    pass('Client reply triggers automatic transition');

    assert.equal(result.previousStatus, 'waiting_client');
    assert.equal(result.ticket.status, 'in_progress');

    pass('Ticket automatically returns to In Progress');

    assert.equal(result.slaResumed, true);

    pass('Paused SLA resumes automatically');

    assert.equal(result.ticket.sla_paused_at, null);

    pass('Active SLA pause cleared');

    const seconds = Number(result.pauseSeconds);

    assert.ok(seconds >= 120);

    pass('Elapsed pause duration calculated');

    assert.equal(
        Number(result.ticket.sla_paused_seconds),
        Number(before.sla_paused_seconds) + seconds
    );

    pass('Accumulated pause duration updated');

    assert.equal(
        milliseconds(result.ticket.first_response_due_at),
        milliseconds(before.first_response_due_at) +
            seconds * 1000
    );

    pass('Pending first-response deadline extended');

    assert.equal(
        milliseconds(result.ticket.resolution_due_at),
        milliseconds(before.resolution_due_at) +
            seconds * 1000
    );

    pass('Resolution deadline extended');

    assert.equal(result.firstResponseCompleted, false);
    assert.equal(result.ticket.first_response_at, null);

    pass('Client reply does not complete first response');

    assert.equal(
        result.ticket.version,
        before.version + 1
    );

    pass('Message and status transition increment version once');

    const events = await resumeEvents(before.id);

    assert.equal(events.length, 2);

    assert.deepEqual(
        events.map(event => event.sla_type).sort(),
        ['first_response', 'resolution']
    );

    pass('Both pending SLA resume events persisted');


    console.log('\n===== HISTORY AND AUDIT =====');

    const history = await pool.query(`
        SELECT new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_public_reply'
    `, [before.id]);

    assert.equal(history.rowCount, 1);

    assert.equal(
        history.rows[0].new_values.autoStatusChanged,
        true
    );

    assert.equal(
        history.rows[0].new_values.newStatus,
        'in_progress'
    );

    pass('Automatic transition recorded in ticket history');

    const audit = await pool.query(`
        SELECT metadata
        FROM audit_logs
        WHERE resource_id = $1
          AND action = 'ticket_public_reply'
    `, [before.id]);

    assert.equal(audit.rowCount, 1);

    assert.equal(
        audit.rows[0].metadata.slaResumed,
        true
    );

    pass('Automatic SLA resume recorded in audit log');


    console.log('\n===== SUBSEQUENT CLIENT REPLY =====');

    const second = await reply(a, before.id);

    assert.equal(second.autoStatusChanged, false);
    assert.equal(second.slaResumed, false);

    pass('Subsequent reply does not repeat transition');

    assert.equal(second.pauseSeconds, '0');

    pass('Pause duration is not counted twice');

    assert.deepEqual(
        await resumeEvents(before.id),
        events
    );

    pass('No duplicate SLA resume events generated');

    assert.equal(await messageCount(before.id), 2);

    pass('Both client replies persisted');


    console.log('\n===== COMPLETED FIRST RESPONSE =====');

    const completedWaiting = await prepareWaiting(
        a,
        'Completed first response before client reply'
    );

    await createPublicReply(
        a.adminId,
        completedWaiting.id,
        {
            message: 'Please provide additional details.'
        }
    );

    const completedBefore = await simulatePause(
        a,
        completedWaiting.id
    );

    const completedAfter = await reply(
        a,
        completedWaiting.id
    );

    assert.equal(completedAfter.slaResumed, true);

    pass('Resolution SLA resumes after completed response');

    assert.equal(
        milliseconds(completedAfter.ticket.first_response_at),
        milliseconds(completedBefore.first_response_at)
    );

    pass('Completed first-response timestamp preserved');

    assert.equal(
        milliseconds(
            completedAfter.ticket.first_response_due_at
        ),
        milliseconds(
            completedBefore.first_response_due_at
        )
    );

    pass('Completed first-response deadline preserved');

    const completedEvents = await resumeEvents(
        completedWaiting.id
    );

    assert.equal(completedEvents.length, 1);
    assert.equal(completedEvents[0].sla_type, 'resolution');

    pass('Only pending resolution SLA receives resume event');


    console.log('\n===== DISABLED PAUSE POLICY =====');

    const disabled = await prepareWaiting(
        b,
        'Client reply with disabled SLA pause'
    );

    assert.equal(disabled.sla_paused_at, null);

    pass('Disabled pause policy respected');

    const disabledReply = await reply(b, disabled.id);

    assert.equal(disabledReply.autoStatusChanged, true);
    assert.equal(disabledReply.ticket.status, 'in_progress');

    pass('Client reply changes status without SLA pause');

    assert.equal(disabledReply.slaResumed, false);

    pass('No unnecessary SLA resume');

    assert.equal(
        milliseconds(disabledReply.ticket.resolution_due_at),
        milliseconds(disabled.resolution_due_at)
    );

    pass('Unpaused resolution deadline unchanged');

    assert.equal(
        (await resumeEvents(disabled.id)).length,
        0
    );

    pass('No fabricated SLA resume events');


    console.log('\n===== STAFF MESSAGE BEHAVIOR =====');

    const staffWaiting = await prepareWaiting(
        a,
        'Staff message status preservation'
    );

    const staffReply = await createPublicReply(
        a.adminId,
        staffWaiting.id,
        { message: 'We are waiting for your response.' }
    );

    assert.equal(staffReply.autoStatusChanged, false);
    assert.equal(staffReply.ticket.status, 'waiting_client');

    pass('Staff reply preserves Waiting Client status');

    assert.equal(staffReply.slaResumed, false);
    assert.ok(staffReply.ticket.sla_paused_at);

    pass('Staff reply does not resume resolution SLA');

    const noteBefore = (
        await getTicketDetails(
            a.adminId,
            staffWaiting.id
        )
    ).ticket;

    await createInternalNote(
        a.adminId,
        staffWaiting.id,
        { message: 'Confidential investigation update.' }
    );

    const noteAfter = (
        await getTicketDetails(
            a.adminId,
            staffWaiting.id
        )
    ).ticket;

    assert.deepEqual(noteAfter, noteBefore);

    pass('Internal note preserves ticket and SLA state');


    console.log('\n===== OTHER TICKET STATUSES =====');

    const fresh = await makeTicket(
        a,
        'New ticket client reply'
    );

    const freshReply = await reply(a, fresh.id);

    assert.equal(freshReply.ticket.status, 'new');
    assert.equal(freshReply.autoStatusChanged, false);

    pass('Client reply preserves New status');

    const internal = await prepareWorking(
        a,
        'Waiting Internal client reply'
    );

    await updateTicketStatus(
        a.adminId,
        internal.id,
        {
            status: 'waiting_internal',
            version: internal.version
        }
    );

    const internalReply = await reply(a, internal.id);

    assert.equal(
        internalReply.ticket.status,
        'waiting_internal'
    );

    assert.equal(internalReply.slaResumed, false);

    pass('Client reply preserves Waiting Internal status');


    console.log('\n===== TENANT SECURITY =====');

    await reject(
        'Foreign client cannot resume ticket',
        () => reply(b, staffWaiting.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign administrator cannot reply',
        () => createPublicReply(
            b.adminId,
            staffWaiting.id,
            { message: 'Unauthorized reply' }
        ),
        'TICKET_NOT_FOUND'
    );


    console.log('\n===== CONCURRENT CLIENT REPLIES =====');

    const concurrent = await prepareWaiting(
        a,
        'Concurrent client reply resume'
    );

    const concurrentBefore = await simulatePause(
        a,
        concurrent.id
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => reply(a, concurrent.id)
        )
    );

    const successful = results.filter(
        item => item.status === 'fulfilled'
    );

    assert.equal(successful.length, 20);

    pass('All 20 concurrent client replies succeeded');

    assert.equal(
        successful.filter(
            item => item.value.autoStatusChanged
        ).length,
        1
    );

    pass('Exactly one automatic status transition');

    assert.equal(
        successful.filter(
            item => item.value.slaResumed
        ).length,
        1
    );

    pass('Exactly one automatic SLA resume');

    assert.equal(
        (await resumeEvents(concurrent.id)).length,
        2
    );

    pass('Concurrent replies create one SLA resume event set');

    assert.equal(
        await messageCount(concurrent.id),
        20
    );

    pass('All concurrent messages persisted');

    const final = (
        await getTicketDetails(
            a.adminId,
            concurrent.id
        )
    ).ticket;

    assert.equal(final.status, 'in_progress');
    assert.equal(final.sla_paused_at, null);

    pass('Final concurrent ticket state consistent');

    assert.equal(
        final.version,
        concurrentBefore.version + 20
    );

    pass('Concurrent ticket version consistent');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`CLIENT REPLY INTEGRATION: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    for (const fixture of [...fixtures].reverse()) {

        try {

            await cleanup(fixture);

        } catch (error) {

            console.error('Cleanup failed:', error.message);

            process.exitCode = 1;
        }
    }

    await pool.end();
}
