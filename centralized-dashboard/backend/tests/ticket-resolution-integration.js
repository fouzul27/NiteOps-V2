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
            `Ticket Resolution Team ${label}`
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


    console.log('\n===== BASIC RESOLUTION =====');

    const working = await prepareWorking(
        a,
        'Successful resolution test'
    );

    const resolved = await resolve(a, working);

    assert.equal(resolved.ticket.status, 'resolved');

    pass('Administrator resolves ticket');

    assert.equal(
        resolved.ticket.resolution,
        'Issue investigated and successfully resolved.'
    );

    pass('Resolution description saved');

    assert.ok(resolved.ticket.resolved_at);

    pass('Resolution timestamp recorded');

    assert.equal(resolved.ticket.closed_at, null);

    pass('Resolution does not automatically close ticket');

    assert.equal(
        resolved.ticket.version,
        working.version + 1
    );

    pass('Ticket version incremented');

    assert.equal(
        resolved.previousStatus,
        'in_progress'
    );

    pass('Previous status correctly returned');

    assert.equal(
        resolved.firstResponseCompleted,
        true
    );

    assert.ok(resolved.ticket.first_response_at);

    pass('Resolution completes pending first response');

    assert.equal(
        milliseconds(resolved.ticket.first_response_at),
        milliseconds(resolved.ticket.resolved_at)
    );

    pass('First response and resolution timestamps consistent');

    assert.equal(
        resolved.slaResults.firstResponse,
        'met'
    );

    pass('First-response SLA met');

    assert.equal(
        resolved.slaResults.resolution,
        'met'
    );

    pass('Resolution SLA met');

    assert.deepEqual(
        await resolutionCounts(working.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            met: 2,
            breached: 0,
            resumed: 0
        }
    );

    pass('Resolution history, audit, notification and SLA events recorded');


    console.log('\n===== INVALID TRANSITIONS =====');

    const fresh = await makeTicket(
        a,
        'New ticket resolution rejection'
    );

    await reject(
        'Unassigned ticket cannot be resolved',
        () => resolve(a, fresh),
        'ACCESS_DENIED'
    );

    const assigned = await prepareAssigned(
        a,
        'Assigned ticket resolution rejection'
    );

    await reject(
        'Assigned ticket cannot skip In Progress',
        () => resolve(a, assigned),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Resolved ticket cannot be resolved again',
        () => resolve(a, resolved.ticket),
        'INVALID_TICKET_TRANSITION'
    );

    await reject(
        'Stale resolution version rejected',
        () => resolve(a, working),
        'VERSION_CONFLICT'
    );


    console.log('\n===== SLA BREACH TRACKING =====');

    const overdue = await prepareWorking(
        a,
        'Overdue resolution test'
    );

    await pool.query(`
        UPDATE tickets
        SET created_at = NOW() - INTERVAL '30 hours',
            first_response_due_at =
                NOW() - INTERVAL '28 hours',
            resolution_due_at =
                NOW() - INTERVAL '6 hours'
        WHERE id = $1
    `, [overdue.id]);

    const late = await resolve(a, overdue);

    assert.equal(
        late.slaResults.firstResponse,
        'breached'
    );

    pass('Overdue first-response SLA breached');

    assert.equal(
        late.slaResults.resolution,
        'breached'
    );

    pass('Overdue resolution SLA breached');

    assert.equal(
        (await resolutionCounts(overdue.id)).breached,
        2
    );

    pass('Both breach events persisted');


    console.log('\n===== EXISTING FIRST RESPONSE =====');

    const responded = await prepareWorking(
        a,
        'Existing first response test'
    );

    const response = await pool.query(`
        UPDATE tickets
        SET first_response_at = clock_timestamp()
        WHERE id = $1
        RETURNING first_response_at
    `, [responded.id]);

    const completed = await resolve(a, responded);

    assert.equal(
        completed.firstResponseCompleted,
        false
    );

    pass('Existing first response is not completed twice');

    assert.equal(
        milliseconds(completed.ticket.first_response_at),
        milliseconds(response.rows[0].first_response_at)
    );

    pass('Original first-response timestamp preserved');

    assert.equal(
        completed.slaResults.firstResponse,
        null
    );

    pass('Existing first-response outcome not recalculated');

    assert.equal(
        (await resolutionCounts(responded.id)).met,
        1
    );

    pass('Only resolution completion event generated');


    console.log('\n===== RESOLUTION DURING SLA PAUSE =====');

    const pauseWorking = await prepareWorking(
        a,
        'Paused ticket resolution test'
    );

    const waiting = await updateTicketStatus(
        a.adminId,
        pauseWorking.id,
        {
            status: 'waiting_client',
            version: pauseWorking.version
        }
    );

    await pool.query(`
        UPDATE tickets
        SET sla_paused_at =
            clock_timestamp() - INTERVAL '10 minutes'
        WHERE id = $1
    `, [waiting.ticket.id]);

    const pauseResolved = await resolve(
        a,
        waiting.ticket
    );

    assert.equal(
        pauseResolved.ticket.status,
        'resolved'
    );

    pass('Waiting Client ticket can be resolved');

    assert.equal(pauseResolved.slaResumed, true);

    pass('Resolution ends active SLA pause');

    assert.equal(
        pauseResolved.ticket.sla_paused_at,
        null
    );

    pass('Active pause timestamp cleared');

    const elapsed = Number(
        pauseResolved.pauseSeconds
    );

    assert.ok(elapsed >= 600);

    pass('Elapsed pause duration calculated');

    assert.equal(
        Number(pauseResolved.ticket.sla_paused_seconds),
        Number(waiting.ticket.sla_paused_seconds)
            + elapsed
    );

    pass('Accumulated pause duration preserved');

    assert.equal(
        milliseconds(
            pauseResolved.ticket.first_response_due_at
        ),
        milliseconds(
            waiting.ticket.first_response_due_at
        ) + elapsed * 1000
    );

    pass('Pending response deadline adjusted');

    assert.equal(
        milliseconds(
            pauseResolved.ticket.resolution_due_at
        ),
        milliseconds(
            waiting.ticket.resolution_due_at
        ) + elapsed * 1000
    );

    pass('Resolution deadline adjusted');

    assert.equal(
        (await resolutionCounts(waiting.ticket.id)).resumed,
        2
    );

    pass('Both SLA resume events recorded');


    console.log('\n===== WAITING INTERNAL =====');

    const internalWorking = await prepareWorking(
        a,
        'Waiting Internal resolution test'
    );

    const internal = await updateTicketStatus(
        a.adminId,
        internalWorking.id,
        {
            status: 'waiting_internal',
            version: internalWorking.version
        }
    );

    const internalResolved = await resolve(
        a,
        internal.ticket
    );

    assert.equal(
        internalResolved.ticket.status,
        'resolved'
    );

    pass('Waiting Internal ticket can be resolved');

    assert.equal(
        internalResolved.slaResumed,
        false
    );

    pass('Waiting Internal does not resume an unpaused SLA');


    console.log('\n===== AUTHORIZATION =====');

    const secured = await prepareWorking(
        a,
        'Resolution security test'
    );

    await reject(
        'Client cannot resolve own ticket',
        () => resolve(a, secured, a.clientId),
        'ACCESS_DENIED'
    );

    await reject(
        'Foreign administrator cannot resolve ticket',
        () => resolve(a, secured, b.adminId),
        'TICKET_NOT_FOUND'
    );

    const foreign = await prepareWorking(
        b,
        'Unconfigured SLA resolution test'
    );

    await reject(
        'Super Admin cannot resolve tickets',
        () => resolve(b, foreign, superAdminId),
        'ACCESS_DENIED'
    );

    const noSla = await resolve(b, foreign);

    assert.equal(
        noSla.ticket.status,
        'resolved'
    );

    pass('Organization Administrator can resolve authorized ticket');

    assert.deepEqual(
        noSla.slaResults,
        {
            firstResponse: null,
            resolution: null
        }
    );

    pass('Unconfigured SLA produces no fabricated outcomes');

    const noSlaCounts = await resolutionCounts(
        foreign.id
    );

    assert.equal(noSlaCounts.met, 0);
    assert.equal(noSlaCounts.breached, 0);

    pass('No SLA completion events without policy');


    console.log('\n===== LICENSE ENFORCEMENT =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks administrator resolution',
        () => resolve(a, secured),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin resolution remains forbidden regardless of license',
        () => resolve(a, secured, superAdminId),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== CONCURRENT RESOLUTION =====');

    const concurrent = await prepareWorking(
        a,
        'Concurrent resolution test'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => resolve(a, concurrent)
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    assert.equal(successful.length, 1);

    pass('Exactly one concurrent resolution succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 resolution requests rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing resolutions rejected as stale');

    assert.deepEqual(
        await resolutionCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            met: 2,
            breached: 0,
            resumed: 0
        }
    );

    pass('Concurrent resolution creates one event set');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(
        finalTicket.ticket.status,
        'resolved'
    );

    assert.equal(
        finalTicket.ticket.version,
        concurrent.version + 1
    );

    pass('Final concurrent ticket state consistent');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`RESOLUTION INTEGRATION TESTS: ${passed} PASSED`);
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
