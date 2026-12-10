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
            `Ticket Message Reliability Team ${label}`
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
    createInternalNote,
    listTicketMessages
} from '../src/services/ticket.service.js';


async function snapshot(ticketId) {

    const details = await getTicketDetails(
        superAdminId,
        ticketId
    );

    const messages = await pool.query(`
        SELECT *
        FROM ticket_messages
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const history = await pool.query(`
        SELECT *
        FROM ticket_history
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const audit = await pool.query(`
        SELECT *
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
        ORDER BY id
    `, [ticketId]);

    const events = await pool.query(`
        SELECT *
        FROM sla_events
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const notifications = await pool.query(`
        SELECT *
        FROM notifications
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    return {
        ticket: details.ticket,
        messages: messages.rows,
        history: history.rows,
        audit: audit.rows,
        events: events.rows,
        notifications: notifications.rows
    };
}


async function injectFailure(table, operation) {

    const originalConnect = pool.connect;

    let injected = false;

    const pattern = new RegExp(
        '\\bINSERT\\s+INTO\\s+' + table + '\\b',
        'i'
    );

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
            operation,
            error => error.code === '22012'
        );

        assert.equal(injected, true);

    } finally {

        pool.connect = originalConnect;
    }
}


async function verifyRollback(
    label,
    table,
    ticketId,
    operation
) {

    const before = await snapshot(ticketId);

    await injectFailure(
        table,
        operation
    );

    pass(`${label}: database failure injected`);

    const after = await snapshot(ticketId);

    assert.deepEqual(
        after.ticket,
        before.ticket
    );

    pass(`${label}: ticket state unchanged`);

    assert.deepEqual(
        after.messages,
        before.messages
    );

    pass(`${label}: no partial message persisted`);

    assert.deepEqual(
        after.history,
        before.history
    );

    assert.deepEqual(
        after.audit,
        before.audit
    );

    pass(`${label}: history and audit rolled back`);

    assert.deepEqual(
        after.events,
        before.events
    );

    pass(`${label}: SLA events rolled back`);

    assert.deepEqual(
        after.notifications,
        before.notifications
    );

    pass(`${label}: notifications rolled back`);

    const retry = await operation();

    assert.ok(retry.message.id);

    const final = await snapshot(ticketId);

    assert.equal(
        final.messages.length,
        before.messages.length + 1
    );

    pass(`${label}: successful retry creates exactly one message`);

    return {
        before,
        final,
        retry
    };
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

    pass('Isolated reliability fixture created');

    await addPolicy(
        a,
        'medium',
        30,
        240,
        true
    );

    pass('SLA policy configured');


    console.log('\n===== PUBLIC REPLY ROLLBACK =====');

    for (const table of [
        'ticket_messages',
        'sla_events',
        'ticket_history',
        'audit_logs',
        'notifications'
    ]) {

        const ticket = await makeTicket(
            a,
            `Public reply failure ${table}`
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

        const result = await verifyRollback(
            `Public reply / ${table}`,
            table,
            ticket.id,
            () => createPublicReply(
                a.adminId,
                ticket.id,
                {
                    message:
                        `Staff reply reliability test ${table}`
                }
            )
        );

        assert.equal(
            result.retry.firstResponseCompleted,
            true
        );

        assert.equal(
            result.retry.notificationsCreated,
            1
        );

        assert.equal(
            result.final.ticket.version,
            result.before.ticket.version + 1
        );

        assert.equal(
            result.final.events.length,
            result.before.events.length + 1
        );

        assert.equal(
            result.final.notifications.length,
            result.before.notifications.length + 1
        );

        pass(`${table}: retry completes SLA and notification once`);
    }


    console.log('\n===== CLIENT REPLY AND SLA RESUME ROLLBACK =====');

    const working = await prepareWorking(
        a,
        'Client reply SLA rollback'
    );

    const waiting = await updateTicketStatus(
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

    const resumed = await verifyRollback(
        'Client reply / SLA resume',
        'notifications',
        waiting.ticket.id,
        () => createPublicReply(
            a.clientId,
            waiting.ticket.id,
            {
                message:
                    'Client supplied requested information.'
            }
        )
    );

    assert.equal(
        resumed.before.ticket.status,
        'waiting_client'
    );

    assert.equal(
        resumed.retry.autoStatusChanged,
        true
    );

    assert.equal(
        resumed.final.ticket.status,
        'in_progress'
    );

    pass('Successful retry resumes ticket lifecycle');

    assert.equal(
        resumed.retry.slaResumed,
        true
    );

    assert.equal(
        resumed.final.ticket.sla_paused_at,
        null
    );

    pass('Successful retry resumes paused SLA');

    assert.ok(
        BigInt(resumed.retry.pauseSeconds) >= 120n
    );

    pass('Elapsed SLA pause accounted for');

    assert.equal(
        resumed.final.ticket.version,
        resumed.before.ticket.version + 1
    );

    pass('Automatic transition increments version once');


    console.log('\n===== INTERNAL NOTE ROLLBACK =====');

    for (const table of [
        'ticket_messages',
        'audit_logs',
        'notifications'
    ]) {

        const ticket = await makeTicket(
            a,
            `Internal note failure ${table}`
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

        const confidential =
            `CONFIDENTIAL_ROLLBACK_TEST_${table}`;

        const result = await verifyRollback(
            `Internal note / ${table}`,
            table,
            ticket.id,
            () => createInternalNote(
                a.adminId,
                ticket.id,
                {
                    message: confidential
                }
            )
        );

        assert.deepEqual(
            result.final.ticket,
            result.before.ticket
        );

        pass(`${table}: internal note preserves ticket state`);

        assert.deepEqual(
            result.final.history,
            result.before.history
        );

        assert.deepEqual(
            result.final.events,
            result.before.events
        );

        pass(`${table}: internal note creates no public history or SLA event`);

        const clientView = await listTicketMessages(
            a.clientId,
            ticket.id
        );

        assert.equal(
            clientView.messages.length,
            0
        );

        assert.ok(
            !JSON.stringify(clientView).includes(
                confidential
            )
        );

        pass(`${table}: retried internal note remains confidential`);

        assert.ok(
            result.retry.notificationsCreated >= 1
        );

        pass(`${table}: authorized notification created after retry`);
    }


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`MESSAGE RELIABILITY: ${passed} PASSED`);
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

            console.error(
                'Cleanup failed:',
                error.message
            );

            process.exitCode = 1;
        }
    }

    await pool.end();
}
