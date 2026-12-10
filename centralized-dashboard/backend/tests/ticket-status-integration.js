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
            `Ticket Status Team ${label}`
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

    await addPolicy(
        b, 'medium', 120, 1440, false
    );

    pass('Enabled and disabled pause policies configured');


    console.log('\n===== STATUS TRANSITIONS =====');

    const fresh = await makeTicket(
        a,
        'Unassigned status transition test'
    );

    await reject(
        'Unassigned ticket cannot be modified',
        () => updateTicketStatus(
            a.adminId,
            fresh.id,
            {
                status: 'in_progress',
                version: fresh.version
            }
        ),
        'ACCESS_DENIED'
    );

    const assigned = await prepareAssigned(
        a,
        'Status lifecycle integration test'
    );

    assert.equal(assigned.status, 'assigned');

    pass('Ticket assigned successfully');

    await reject(
        'Super Admin cannot update ticket status with an active license',
        () => updateTicketStatus(superAdminId, assigned.id, {
            status: 'in_progress',
            version: assigned.version
        }),
        'ACCESS_DENIED'
    );

    const started = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: assigned.version
        }
    );

    assert.equal(
        started.ticket.status,
        'in_progress'
    );

    pass('Assigned ticket moved to In Progress');

    assert.equal(
        started.ticket.version,
        assigned.version + 1
    );

    pass('Status update increments version');

    assert.equal(
        started.previousStatus,
        'assigned'
    );

    pass('Previous status correctly returned');

    assert.equal(started.slaPaused, false);
    assert.equal(started.slaResumed, false);

    pass('Starting work does not pause SLA');

    assert.deepEqual(
        await statusCounts(assigned.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            paused: 0,
            resumed: 0
        }
    );

    pass('Status history, audit and notification recorded');


    console.log('\n===== SLA PAUSE =====');

    const waiting = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'waiting_client',
            reason: 'Waiting for additional information',
            version: started.ticket.version
        }
    );

    assert.equal(
        waiting.ticket.status,
        'waiting_client'
    );

    pass('Ticket moved to Waiting Client');

    assert.equal(waiting.slaPaused, true);
    assert.ok(waiting.ticket.sla_paused_at);

    pass('SLA pause timestamp recorded');

    assert.equal(
        milliseconds(
            waiting.ticket.first_response_due_at
        ),
        milliseconds(
            started.ticket.first_response_due_at
        )
    );

    pass('Pause preserves response deadline');

    assert.equal(
        milliseconds(
            waiting.ticket.resolution_due_at
        ),
        milliseconds(
            started.ticket.resolution_due_at
        )
    );

    pass('Pause preserves resolution deadline');

    assert.equal(
        (await statusCounts(assigned.id)).paused,
        2
    );

    pass('Both pending SLA pause events recorded');

    await reject(
        'Duplicate waiting transition rejected',
        () => updateTicketStatus(
            a.adminId,
            assigned.id,
            {
                status: 'waiting_client',
                version: waiting.ticket.version
            }
        ),
        'INVALID_TICKET_TRANSITION'
    );


    console.log('\n===== SLA RESUME =====');

    // Simulate an elapsed ten-minute pause.
    // No actual ten-minute delay is necessary.

    await pool.query(`
        UPDATE tickets
        SET sla_paused_at =
            clock_timestamp() - INTERVAL '10 minutes'
        WHERE id = $1
    `, [assigned.id]);

    const resumed = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: waiting.ticket.version
        }
    );

    assert.equal(resumed.slaResumed, true);

    pass('SLA resumed successfully');

    assert.equal(
        resumed.ticket.sla_paused_at,
        null
    );

    pass('Active pause timestamp cleared');

    const elapsed = Number(
        resumed.pauseSeconds
    );

    assert.ok(elapsed >= 600);

    pass('Elapsed pause duration calculated');

    assert.equal(
        Number(resumed.ticket.sla_paused_seconds),
        Number(waiting.ticket.sla_paused_seconds)
            + elapsed
    );

    pass('Accumulated pause duration updated');

    assert.equal(
        milliseconds(
            resumed.ticket.first_response_due_at
        ),
        milliseconds(
            waiting.ticket.first_response_due_at
        ) + elapsed * 1000
    );

    pass('Response deadline extended by pause duration');

    assert.equal(
        milliseconds(
            resumed.ticket.resolution_due_at
        ),
        milliseconds(
            waiting.ticket.resolution_due_at
        ) + elapsed * 1000
    );

    pass('Resolution deadline extended by pause duration');

    assert.equal(
        (await statusCounts(assigned.id)).resumed,
        2
    );

    pass('Both pending SLA resume events recorded');


    console.log('\n===== WAITING INTERNAL =====');

    const internal = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'waiting_internal',
            version: resumed.ticket.version
        }
    );

    assert.equal(
        internal.ticket.status,
        'waiting_internal'
    );

    pass('Ticket moved to Waiting Internal');

    assert.equal(internal.slaPaused, false);
    assert.equal(internal.ticket.sla_paused_at, null);

    pass('Waiting Internal does not pause SLA');

    assert.equal(
        milliseconds(
            internal.ticket.resolution_due_at
        ),
        milliseconds(
            resumed.ticket.resolution_due_at
        )
    );

    pass('Waiting Internal preserves deadline');

    const working = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: internal.ticket.version
        }
    );

    assert.equal(working.slaResumed, false);

    pass('Unpaused SLA does not resume again');


    console.log('\n===== COMPLETED FIRST RESPONSE =====');

    await pool.query(`
        UPDATE tickets
        SET first_response_at = clock_timestamp()
        WHERE id = $1
    `, [assigned.id]);

    const secondPause = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'waiting_client',
            version: working.ticket.version
        }
    );

    assert.equal(secondPause.slaPaused, true);

    pass('Pending resolution SLA can still pause');

    assert.equal(
        (await statusCounts(assigned.id)).paused,
        3
    );

    pass('Completed response does not receive another pause event');

    await pool.query(`
        UPDATE tickets
        SET sla_paused_at =
            clock_timestamp() - INTERVAL '5 minutes'
        WHERE id = $1
    `, [assigned.id]);

    const secondResume = await updateTicketStatus(
        a.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: secondPause.ticket.version
        }
    );

    assert.equal(
        milliseconds(
            secondResume.ticket.first_response_due_at
        ),
        milliseconds(
            secondPause.ticket.first_response_due_at
        )
    );

    pass('Completed response deadline preserved');

    assert.equal(
        milliseconds(
            secondResume.ticket.resolution_due_at
        ),
        milliseconds(
            secondPause.ticket.resolution_due_at
        ) + Number(secondResume.pauseSeconds) * 1000
    );

    pass('Pending resolution deadline extended');

    assert.equal(
        (await statusCounts(assigned.id)).resumed,
        3
    );

    pass('Completed response does not receive resume event');


    console.log('\n===== DISABLED PAUSE POLICY =====');

    const foreign = await prepareAssigned(
        b,
        'Disabled pause policy test'
    );

    const foreignStarted = await updateTicketStatus(
        b.adminId,
        foreign.id,
        {
            status: 'in_progress',
            version: foreign.version
        }
    );

    const foreignWaiting = await updateTicketStatus(
        b.adminId,
        foreign.id,
        {
            status: 'waiting_client',
            version: foreignStarted.ticket.version
        }
    );

    assert.equal(
        foreignWaiting.ticket.status,
        'waiting_client'
    );

    pass('Waiting Client allowed with disabled pause policy');

    assert.equal(foreignWaiting.slaPaused, false);
    assert.equal(
        foreignWaiting.ticket.sla_paused_at,
        null
    );

    pass('Disabled pause policy respected');

    assert.equal(
        (await statusCounts(foreign.id)).paused,
        0
    );

    pass('No SLA pause events generated');


    console.log('\n===== SECURITY =====');

    await reject(
        'Client cannot modify ticket status',
        () => updateTicketStatus(
            a.clientId,
            assigned.id,
            {
                status: 'waiting_client',
                version: secondResume.ticket.version
            }
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Foreign administrator cannot modify ticket',
        () => updateTicketStatus(
            b.adminId,
            assigned.id,
            {
                status: 'waiting_client',
                version: secondResume.ticket.version
            }
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Stale ticket version rejected',
        () => updateTicketStatus(
            a.adminId,
            assigned.id,
            {
                status: 'waiting_client',
                version: 1
            }
        ),
        'VERSION_CONFLICT'
    );


    console.log('\n===== LICENSE ENFORCEMENT =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks administrator status update',
        () => updateTicketStatus(
            a.adminId,
            assigned.id,
            {
                status: 'waiting_client',
                version: secondResume.ticket.version
            }
        ),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin ticket status updates are forbidden regardless of license',
        () => updateTicketStatus(
            superAdminId,
            assigned.id,
            {
                status: 'waiting_client',
                version: secondResume.ticket.version
            }
        ),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== CONCURRENT STATUS UPDATES =====');

    const concurrent = await prepareAssigned(
        a,
        'Concurrent status transition test'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => updateTicketStatus(
                a.adminId,
                concurrent.id,
                {
                    status: 'in_progress',
                    version: concurrent.version
                }
            )
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    assert.equal(successful.length, 1);

    pass('Exactly one concurrent transition succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 transitions rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing transitions rejected as stale');

    assert.deepEqual(
        await statusCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            paused: 0,
            resumed: 0
        }
    );

    pass('Concurrent transition creates one event set');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(
        finalTicket.ticket.status,
        'in_progress'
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
    console.log(`STATUS INTEGRATION TESTS: ${passed} PASSED`);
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
