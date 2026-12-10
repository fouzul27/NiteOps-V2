import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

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
        teamId: randomUUID(),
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
            fixture.teamId,
            fixture.id,
            `SLAM Test Team ${label} ${suffix.slice(0, 8)}`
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
                fixture.teamId,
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
    scanSlaDeadlines
} from '../src/services/sla-monitor.service.js';

import {
    initializeDefaultSlaPolicies
} from '../src/services/sla-policy.service.js';

async function monitorEvents(ticketId) {

    const result = await pool.query(`
        SELECT id, sla_type, event_type
        FROM sla_events
        WHERE ticket_id = $1
          AND event_type IN ('warning','breached')
        ORDER BY sla_type, event_type
    `, [ticketId]);

    return result.rows;
}

async function monitorNotifications(ticketId) {

    const result = await pool.query(`
        SELECT user_id, notification_type,
               deduplication_key
        FROM notifications
        WHERE ticket_id = $1
          AND notification_type IN (
              'sla_warning',
              'sla_breached'
          )
        ORDER BY user_id, deduplication_key
    `, [ticketId]);

    return result.rows;
}

async function configureDeadline(
    ticketId,
    responseOffset,
    resolutionOffset,
    paused = false
) {

    await pool.query(`
        UPDATE tickets
        SET first_response_due_at =
                NOW() + $2::integer * INTERVAL '1 minute',
            resolution_due_at =
                NOW() + $3::integer * INTERVAL '1 minute',
            sla_paused_at = CASE
                WHEN $4::boolean THEN NOW()
                ELSE NULL
            END
        WHERE id = $1
    `, [
        ticketId,
        responseOffset,
        resolutionOffset,
        paused
    ]);
}

try {

    const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST);
    const isDevTarget = process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2';
    const isIsolatedTestTarget = process.env.NODE_ENV === 'test' && /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/.test(process.env.DB_NAME || '');
    if (!isLocalHost || (!isDevTarget && !isIsolatedTestTarget)) {
        throw new Error('Local development or isolated test database required');
    }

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

    pass('Isolated organizations created');

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await initializeDefaultSlaPolicies(db, a.id);
        await initializeDefaultSlaPolicies(db, b.id);

        await db.query('COMMIT');

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();
    }

    pass('Default SLA policies initialized');

    const warning = await makeTicket(
        a, 'SLA warning test'
    );

    const breached = await makeTicket(
        a, 'SLA breach test'
    );

    const healthy = await makeTicket(
        a, 'SLA healthy test'
    );

    const paused = await makeTicket(
        a, 'SLA paused test'
    );

    const expired = await makeTicket(
        b, 'SLA expired organization test'
    );

    for (const ticket of [
        warning, breached, healthy, paused, expired
    ]) {

        const result = await pool.query(`
            SELECT sla_policy_id
            FROM tickets
            WHERE id = $1
        `, [ticket.id]);

        assert.ok(result.rows[0].sla_policy_id);
    }

    pass('All test tickets have SLA snapshots');

    await configureDeadline(warning.id, 5, 600);
    await configureDeadline(breached.id, -5, -2);
    await configureDeadline(healthy.id, 120, 1440);
    await configureDeadline(paused.id, -5, -2, true);
    await configureDeadline(expired.id, -5, -2);

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '30 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE organization_id = $1
    `, [b.id]);

    pass('Warning, breach and exclusion scenarios prepared');

    const first = await scanSlaDeadlines();

    assert.equal(first.skipped, false);

    console.log('Monitoring result:', first);

    const warningEvents = await monitorEvents(
        warning.id
    );

    assert.equal(warningEvents.length, 1);
    assert.equal(warningEvents[0].sla_type, 'first_response');
    assert.equal(warningEvents[0].event_type, 'warning');

    pass('First-response warning generated');

    const breachEvents = await monitorEvents(
        breached.id
    );

    assert.equal(breachEvents.length, 2);

    assert.ok(
        breachEvents.every(
            event => event.event_type === 'breached'
        )
    );

    pass('Both overdue SLA timers breached');

    assert.equal(
        (await monitorEvents(healthy.id)).length,
        0
    );

    pass('Healthy ticket excluded');

    assert.equal(
        (await monitorEvents(paused.id)).length,
        0
    );

    pass('Paused SLA excluded');

    assert.equal(
        (await monitorEvents(expired.id)).length,
        0
    );

    pass('Expired organization excluded');

    const notifications =
        await monitorNotifications(breached.id);

    const recipientIds = new Set(
        notifications.map(item => item.user_id)
    );

    assert.ok(recipientIds.has(a.adminId));
    assert.ok(recipientIds.has(superAdminId));

    pass('Escalation delivered to authorized staff');

    assert.ok(!recipientIds.has(a.clientId));
    assert.ok(!recipientIds.has(b.clientId));
    assert.ok(!recipientIds.has(b.adminId));

    pass('Clients and foreign administrators excluded');

    assert.ok(
        notifications.every(
            item =>
                item.notification_type === 'sla_breached'
        )
    );

    pass('Correct breach notification type');

    const warningNotifications =
        await monitorNotifications(warning.id);

    assert.ok(
        warningNotifications.some(
            item => item.user_id === a.adminId
        )
    );

    assert.ok(
        warningNotifications.every(
            item =>
                item.notification_type === 'sla_warning'
        )
    );

    pass('Warning notifications verified');

    await scanSlaDeadlines();

    assert.deepEqual(
        await monitorEvents(breached.id),
        breachEvents
    );

    assert.deepEqual(
        await monitorNotifications(breached.id),
        notifications
    );

    pass('Repeated scans do not duplicate events or notifications');

    const concurrentTicket = await makeTicket(
        a, 'Concurrent SLA monitoring test'
    );

    await configureDeadline(
        concurrentTicket.id, -10, -5
    );

    const concurrent = await Promise.all(
        Array.from(
            { length: 20 },
            () => scanSlaDeadlines()
        )
    );

    assert.equal(concurrent.length, 20);

    pass('Twenty concurrent monitoring requests completed');

    const concurrentEvents =
        await monitorEvents(concurrentTicket.id);

    assert.equal(concurrentEvents.length, 2);

    pass('Concurrent scans generated exactly two breach events');

    const concurrentNotifications =
        await monitorNotifications(concurrentTicket.id);

    const keys = concurrentNotifications.map(
        item =>
            `${item.user_id}:${item.deduplication_key}`
    );

    assert.equal(
        new Set(keys).size,
        keys.length
    );

    pass('Concurrent notifications remain unique');

    assert.equal(pool.waitingCount, 0);

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('Database connections released');

    console.log('\n====================================');
    console.log(`SLA MONITOR INTEGRATION: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error);
    process.exitCode = 1;

} finally {

    try {

        for (const fixture of [...fixtures].reverse()) {
            await cleanup(fixture);
        }

        console.log('Temporary fixtures cleaned.');

    } catch (error) {

        console.error('CLEANUP FAILED:', error);
        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}