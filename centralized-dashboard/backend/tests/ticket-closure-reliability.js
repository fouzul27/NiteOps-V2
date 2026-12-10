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
            `Ticket Closure Reliability Team ${label}`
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

async function verifyClosureRollback(
    fixture,
    table,
    mode
) {

    const current = await prepareResolved(
        fixture,
        `Closure rollback ${mode} ${table}`
    );

    if (mode === 'client') {
        await assert.rejects(
            () => close(
                fixture.clientId,
                current,
                'Unauthorized closure attempt'
            ),
            error => error.code === 'ACCESS_DENIED'
        );

        pass(`${mode}: client closure denied`);
        return;
    }

    const actorId = mode === 'client'
        ? fixture.clientId
        : fixture.adminId;

    const before = await getTicketDetails(
        superAdminId,
        current.id
    );

    const beforeCounts = await closureCounts(
        current.id
    );

    const beforeSlaEvents = await getSlaEvents(
        current.id
    );

    const originalConnect = pool.connect;

    let injected = false;

    pool.connect = async function (...args) {

        const db = await originalConnect.apply(
            pool,
            args
        );

        const originalQuery = db.query;
        const originalRelease = db.release;

        db.query = function (...queryArgs) {

            const sql =
                typeof queryArgs[0] === 'string'
                    ? queryArgs[0]
                    : queryArgs[0]?.text || '';

            const pattern = new RegExp(
                `INSERT\\s+INTO\\s+${table}\\b`,
                'i'
            );

            if (!injected && pattern.test(sql)) {

                injected = true;

                return originalQuery.call(
                    db,
                    'SELECT 1 / 0'
                );
            }

            return originalQuery.apply(
                db,
                queryArgs
            );
        };

        db.release = function (...releaseArgs) {

            db.query = originalQuery;
            db.release = originalRelease;

            return originalRelease.apply(
                db,
                releaseArgs
            );
        };

        return db;
    };

    try {

        await assert.rejects(
            () => close(
                actorId,
                current,
                'Closure reliability test'
            ),
            error => error.code === '22012'
        );

        assert.equal(injected, true);

        pass(`${mode}: forced ${table} failure detected`);

    } finally {

        pool.connect = originalConnect;
    }

    const after = await getTicketDetails(
        superAdminId,
        current.id
    );

    assert.deepEqual(
        after.ticket,
        before.ticket
    );

    pass(`${mode}: complete ticket state preserved`);

    assert.deepEqual(
        await closureCounts(current.id),
        beforeCounts
    );

    pass(`${mode}: no partial closure events persisted`);

    assert.deepEqual(
        await getSlaEvents(current.id),
        beforeSlaEvents
    );

    pass(`${mode}: SLA history unchanged after rollback`);

    const retried = await close(
        actorId,
        current,
        'Closure reliability test'
    );

    assert.equal(
        retried.ticket.status,
        'closed'
    );

    assert.equal(
        retried.ticket.version,
        current.version + 1
    );

    assert.ok(retried.ticket.closed_at);

    assert.equal(
        retried.ticket.resolution,
        current.resolution
    );

    assert.deepEqual(
        retried.ticket.resolved_at,
        current.resolved_at
    );

    assert.equal(
        retried.slaPreserved,
        true
    );

    assert.deepEqual(
        await closureCounts(current.id),
        {
            history: beforeCounts.history + 1,
            audit: beforeCounts.audit + 1,
            notifications:
                beforeCounts.notifications + 1
        }
    );

    pass(`${mode}: retry succeeds without duplicate events`);

    assert.deepEqual(
        await getSlaEvents(current.id),
        beforeSlaEvents
    );

    pass(`${mode}: SLA history unchanged after successful closure`);
}


async function verifyClosureAfterReopening(fixture) {

    const original = await prepareResolved(
        fixture,
        'Closure after repeated resolution'
    );

    const reopened = await reopen(
        fixture.clientId,
        original
    );

    const working = await updateTicketStatus(
        fixture.adminId,
        reopened.ticket.id,
        {
            status: 'in_progress',
            version: reopened.ticket.version
        }
    );

    const resolved = await resolveTicket(
        fixture.adminId,
        working.ticket.id,
        {
            resolution:
                'Additional investigation completed successfully.',
            version: working.ticket.version
        }
    );

    assert.equal(
        resolved.ticket.reopen_count,
        1
    );

    pass('Reopened ticket resolved successfully');

    const beforeEvents = await getSlaEvents(
        original.id
    );

    const completed = await close(
        fixture.adminId,
        resolved.ticket
    );

    assert.equal(
        completed.ticket.status,
        'closed'
    );

    pass('Previously reopened ticket can be closed');

    assert.equal(
        completed.ticket.reopen_count,
        1
    );

    pass('Reopen count preserved after closure');

    assert.equal(
        completed.ticket.resolution,
        resolved.ticket.resolution
    );

    pass('Latest resolution preserved');

    assert.deepEqual(
        await getSlaEvents(original.id),
        beforeEvents
    );

    pass('Historical SLA events preserved');

    assert.deepEqual(
        await closureCounts(original.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Final closure event set consistent');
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

    const fixture = await createFixture('A');

    pass('Isolated test organization created');

    await addPolicy(
        fixture,
        'medium',
        120,
        1440,
        true
    );

    pass('SLA policy configured');

    const tables = [
        'ticket_history',
        'audit_logs',
        'notifications'
    ];

    console.log('\n===== UNAUTHORIZED CLIENT CLOSURE =====');

    for (const table of tables) {

        await verifyClosureRollback(
            fixture,
            table,
            'client'
        );
    }

    console.log('\n===== ADMINISTRATOR CLOSURE ROLLBACK =====');

    for (const table of tables) {

        await verifyClosureRollback(
            fixture,
            table,
            'administrator'
        );
    }

    console.log('\n===== CLOSURE AFTER REOPENING =====');

    await verifyClosureAfterReopening(
        fixture
    );

    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(
        pool.idleCount,
        pool.totalCount
    );

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`CLOSURE RELIABILITY TESTS: ${passed} PASSED`);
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
