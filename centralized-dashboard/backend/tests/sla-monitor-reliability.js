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

        await assertTestCleanupAllowed(db);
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
            `Test Support Team ${label}`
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

    pass('Temporary organization created');

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        await initializeDefaultSlaPolicies(db, a.id);

        await db.query('COMMIT');

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();
    }

    const ticket = await makeTicket(
        a, 'SLA transaction reliability test'
    );

    await configureDeadline(ticket.id, -10, -5);

    pass('Overdue SLA ticket prepared');

    assert.equal(
        (await monitorEvents(ticket.id)).length,
        0
    );

    assert.equal(
        (await monitorNotifications(ticket.id)).length,
        0
    );

    pass('Initial event and notification state verified');

    const originalConnect = pool.connect;

    let injected = false;

    pool.connect = async function (...args) {

        const client = await originalConnect.apply(
            this, args
        );

        const originalQuery = client.query;
        const originalRelease = client.release;

        client.query = function (...queryArgs) {

            const sql =
                typeof queryArgs[0] === 'string'
                    ? queryArgs[0]
                    : queryArgs[0]?.text || '';

            if (
                !injected &&
                /INSERT\s+INTO\s+notifications/i.test(sql)
            ) {

                injected = true;

                return originalQuery.call(
                    this,
                    'SELECT 1 / 0'
                );
            }

            return originalQuery.apply(
                this, queryArgs
            );
        };

        client.release = function (...releaseArgs) {

            client.query = originalQuery;
            client.release = originalRelease;

            return originalRelease.apply(
                this, releaseArgs
            );
        };

        return client;
    };

    try {

        await assert.rejects(
            () => scanSlaDeadlines(),
            error => error.code === '22012'
        );

    } finally {

        pool.connect = originalConnect;
    }

    assert.equal(injected, true);

    pass('Notification database failure injected');

    assert.equal(
        (await monitorEvents(ticket.id)).length,
        0
    );

    pass('SLA events rolled back after failure');

    assert.equal(
        (await monitorNotifications(ticket.id)).length,
        0
    );

    pass('No partial notifications persisted');

    const retry = await scanSlaDeadlines();

    assert.equal(retry.skipped, false);

    pass('Monitoring recovered after transaction failure');

    const events = await monitorEvents(ticket.id);

    assert.equal(events.length, 2);

    assert.ok(
        events.every(
            event => event.event_type === 'breached'
        )
    );

    pass('Retry created exactly two breach events');

    const notifications =
        await monitorNotifications(ticket.id);

    for (const event of events) {

        for (const userId of [
            a.adminId,
            superAdminId
        ]) {

            assert.equal(
                notifications.filter(
                    item =>
                        item.user_id === userId &&
                        item.deduplication_key ===
                            `sla:${event.id}`
                ).length,
                1
            );
        }
    }

    pass('Each required recipient received each breach once');

    await scanSlaDeadlines();

    assert.deepEqual(
        await monitorEvents(ticket.id),
        events
    );

    assert.deepEqual(
        await monitorNotifications(ticket.id),
        notifications
    );

    pass('Recovery scan remains idempotent');

    const resolved = await prepareWorking(
        a, 'Resolved SLA exclusion test'
    );

    await resolveTicket(
        a.adminId,
        resolved.id,
        {
            resolution: 'Issue successfully resolved',
            version: resolved.version
        }
    );

    const before = await monitorEvents(resolved.id);

    await configureDeadline(resolved.id, -10, -5);

    await scanSlaDeadlines();

    assert.deepEqual(
        await monitorEvents(resolved.id),
        before
    );

    pass('Resolved tickets excluded from monitoring');

    const suspended = await makeTicket(
        a, 'Suspended license exclusion test'
    );

    await configureDeadline(
        suspended.id, -10, -5
    );

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    await scanSlaDeadlines();

    assert.equal(
        (await monitorEvents(suspended.id)).length,
        0
    );

    pass('Suspended organization excluded');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);

    await scanSlaDeadlines();

    assert.equal(
        (await monitorEvents(suspended.id)).length,
        2
    );

    pass('Monitoring resumes after license reactivation');

    assert.equal(pool.waitingCount, 0);

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('Database connections released after failures');

    console.log('\n====================================');
    console.log(`SLA MONITOR RELIABILITY: ${passed} PASSED`);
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