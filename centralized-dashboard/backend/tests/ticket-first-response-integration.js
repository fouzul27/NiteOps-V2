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
            `Ticket First Response Team ${label}`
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


async function responseEvents(ticketId) {

    const result = await pool.query(`
        SELECT *
        FROM sla_events
        WHERE ticket_id = $1
          AND sla_type = 'first_response'
          AND event_type IN ('met', 'breached')
        ORDER BY created_at, id
    `, [ticketId]);

    return result.rows;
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

    pass('First-response SLA policy configured');


    console.log('\n===== PUBLIC REPLY PERSISTENCE =====');

    const ticket = await makeTicket(
        a,
        'First-response public reply test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [ticket.id, a.id, a.adminId]);

    const clientReply = await createPublicReply(
        a.clientId,
        ticket.id,
        { message: 'Additional issue information.' }
    );

    assert.equal(clientReply.message.visibility, 'public');
    assert.equal(clientReply.message.author_id, a.clientId);

    pass('Client public reply persisted');

    assert.equal(clientReply.firstResponseCompleted, false);
    assert.equal(clientReply.ticket.first_response_at, null);

    pass('Client reply does not complete first response');

    assert.equal(
        (await responseEvents(ticket.id)).length,
        0
    );

    pass('Client reply generates no SLA completion event');


    console.log('\n===== INTERNAL NOTE PRIVACY =====');

    const beforeNote = await getTicketDetails(
        a.clientId,
        ticket.id
    );

    const note = await createInternalNote(
        a.adminId,
        ticket.id,
        { message: 'Confidential staff investigation.' }
    );

    assert.equal(note.message.visibility, 'internal');

    pass('Administrator internal note persisted');

    const afterNote = await getTicketDetails(
        a.clientId,
        ticket.id
    );

    assert.deepEqual(
        afterNote.ticket,
        beforeNote.ticket
    );

    pass('Internal note does not modify public ticket state');

    assert.deepEqual(
        afterNote.activity,
        beforeNote.activity
    );

    pass('Internal note hidden from client activity counts');

    assert.equal(
        (await responseEvents(ticket.id)).length,
        0
    );

    pass('Internal note does not complete first response');

    await reject(
        'Client cannot create internal note',
        () => createInternalNote(
            a.clientId,
            ticket.id,
            { message: 'Unauthorized note' }
        ),
        'ACCESS_DENIED'
    );


    console.log('\n===== FIRST STAFF RESPONSE =====');

    const staffReply = await createPublicReply(
        a.adminId,
        ticket.id,
        { message: 'We are investigating your issue.' }
    );

    assert.equal(
        staffReply.firstResponseCompleted,
        true
    );

    pass('Administrator completes first response');

    assert.equal(
        milliseconds(staffReply.ticket.first_response_at),
        milliseconds(staffReply.message.created_at)
    );

    pass('First-response timestamp matches message timestamp');

    assert.equal(
        staffReply.firstResponseSlaResult,
        'met'
    );

    pass('On-time response meets SLA');

    assert.equal(
        milliseconds(staffReply.ticket.resolution_due_at),
        milliseconds(ticket.resolution_due_at)
    );

    pass('Resolution deadline remains unchanged');

    const firstEvents = await responseEvents(ticket.id);

    assert.equal(firstEvents.length, 1);
    assert.equal(firstEvents[0].event_type, 'met');

    pass('Exactly one first-response SLA event persisted');

    const secondReply = await createPublicReply(
        a.adminId,
        ticket.id,
        { message: 'Further investigation is in progress.' }
    );

    assert.equal(
        secondReply.firstResponseCompleted,
        false
    );

    pass('Subsequent staff reply does not complete SLA again');

    assert.equal(
        milliseconds(secondReply.ticket.first_response_at),
        milliseconds(staffReply.ticket.first_response_at)
    );

    pass('Original first-response timestamp preserved');

    assert.deepEqual(
        await responseEvents(ticket.id),
        firstEvents
    );

    pass('Original SLA event remains unchanged');

    assert.equal(await messageCount(ticket.id), 4);

    pass('All four public and internal messages persisted');


    console.log('\n===== OVERDUE FIRST RESPONSE =====');

    const overdue = await makeTicket(
        a,
        'Overdue first-response test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [overdue.id, a.id, a.adminId]);

    await pool.query(`
        UPDATE tickets
        SET first_response_due_at =
            clock_timestamp() - INTERVAL '5 minutes'
        WHERE id = $1
    `, [overdue.id]);

    const lateReply = await createPublicReply(
        a.adminId,
        overdue.id,
        { message: 'We apologize for the delayed response.' }
    );

    assert.equal(
        lateReply.firstResponseSlaResult,
        'breached'
    );

    pass('Overdue staff response breaches SLA');

    const lateEvents = await responseEvents(overdue.id);

    assert.equal(lateEvents.length, 1);
    assert.equal(lateEvents[0].event_type, 'breached');

    pass('First-response breach persisted exactly once');


    console.log('\n===== RESPONSE DURING SLA PAUSE =====');

    const working = await prepareWorking(
        a,
        'Paused first-response test'
    );

    await updateTicketStatus(
        a.adminId,
        working.id,
        {
            status: 'waiting_client',
            version: working.version
        }
    );

    await pool.query(`
        UPDATE tickets
        SET sla_paused_at =
            clock_timestamp() - INTERVAL '120 seconds'
        WHERE id = $1
    `, [working.id]);

    const paused = (
        await getTicketDetails(a.adminId, working.id)
    ).ticket;

    const pausedReply = await createPublicReply(
        a.adminId,
        working.id,
        { message: 'Please provide the requested information.' }
    );

    assert.equal(
        pausedReply.firstResponseCompleted,
        true
    );

    pass('Staff response completes first response during pause');

    assert.ok(
        milliseconds(pausedReply.ticket.first_response_due_at) >=
        milliseconds(paused.first_response_due_at) + 120000
    );

    pass('Elapsed pause included in first-response deadline');

    assert.equal(
        milliseconds(pausedReply.ticket.sla_paused_at),
        milliseconds(paused.sla_paused_at)
    );

    pass('Resolution SLA remains paused');

    assert.equal(
        milliseconds(pausedReply.ticket.resolution_due_at),
        milliseconds(paused.resolution_due_at)
    );

    pass('Paused resolution deadline remains unchanged');

    assert.equal(
        pausedReply.ticket.status,
        'waiting_client'
    );

    pass('Staff reply preserves Waiting Client status');


    console.log('\n===== UNCONFIGURED SLA =====');

    const unconfigured = await makeTicket(
        b,
        'Unconfigured first-response test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [unconfigured.id, b.id, b.adminId]);

    await reject(
        'Super Admin cannot send public replies',
        () => createPublicReply(
            superAdminId,
            unconfigured.id,
            { message: 'Your request is being reviewed.' }
        ),
        'ACCESS_DENIED'
    );

    const noSlaReply = await createPublicReply(
        b.adminId,
        unconfigured.id,
        { message: 'Your request is being reviewed.' }
    );

    assert.equal(
        noSlaReply.firstResponseCompleted,
        true
    );

    assert.ok(noSlaReply.ticket.first_response_at);

    pass('Administrator records first response without SLA');

    assert.equal(
        noSlaReply.firstResponseSlaResult,
        null
    );

    assert.equal(
        (await responseEvents(unconfigured.id)).length,
        0
    );

    pass('Unconfigured SLA produces no fabricated events');


    console.log('\n===== TENANT SECURITY =====');

    await reject(
        'Foreign administrator reply rejected',
        () => createPublicReply(
            b.adminId,
            ticket.id,
            { message: 'Unauthorized reply' }
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client reply rejected',
        () => createPublicReply(
            b.clientId,
            ticket.id,
            { message: 'Unauthorized reply' }
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign administrator internal note rejected',
        () => createInternalNote(
            b.adminId,
            ticket.id,
            { message: 'Unauthorized note' }
        ),
        'TICKET_NOT_FOUND'
    );


    console.log('\n===== CONCURRENT STAFF REPLIES =====');

    const concurrent = await makeTicket(
        a,
        'Concurrent first-response test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [concurrent.id, a.id, a.adminId]);

    const replies = await Promise.allSettled(
        Array.from(
            { length: 20 },
            (_, index) => createPublicReply(
                a.adminId,
                concurrent.id,
                {
                    message: `Concurrent staff reply ${index + 1}`
                }
            )
        )
    );

    const successful = replies.filter(
        result => result.status === 'fulfilled'
    );

    assert.equal(successful.length, 20);

    pass('All 20 concurrent staff replies succeeded');

    assert.equal(
        successful.filter(
            result => result.value.firstResponseCompleted
        ).length,
        1
    );

    pass('Only one concurrent reply completes first response');

    assert.equal(
        (await responseEvents(concurrent.id)).length,
        1
    );

    pass('Concurrent replies generate exactly one SLA event');

    assert.equal(
        await messageCount(concurrent.id),
        20
    );

    pass('All concurrent messages persisted without loss');

    const final = (
        await getTicketDetails(a.adminId, concurrent.id)
    ).ticket;

    assert.equal(
        final.version,
        concurrent.version + 20
    );

    pass('Concurrent ticket version remains consistent');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`FIRST-RESPONSE INTEGRATION: ${passed} PASSED`);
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
