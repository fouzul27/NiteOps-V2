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
            `Ticket Message Notifications Team ${label}`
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

import {
    createNotification
} from '../src/services/notification.service.js';


async function messageNotifications(ticketId, messageId) {

    const result = await pool.query(`
        SELECT *
        FROM notifications
        WHERE ticket_id = $1
          AND deduplication_key = $2
        ORDER BY user_id
    `, [
        ticketId,
        `ticket:${ticketId}:message:${messageId}`
    ]);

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

    await addPolicy(a, 'medium', 30, 240, true);

    pass('SLA policy configured');

    const ticket = await makeTicket(
        a,
        'Message notification integration'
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


    console.log('\n===== CLIENT PUBLIC REPLY =====');

    const clientReply = await createPublicReply(
        a.clientId,
        ticket.id,
        {
            message: 'Private test content from client.'
        }
    );

    const clientNotifications =
        await messageNotifications(
            ticket.id,
            clientReply.message.id
        );

    assert.equal(clientReply.notificationsCreated, 1);
    assert.equal(clientNotifications.length, 1);

    pass('Client reply generates one notification');

    assert.equal(
        clientNotifications[0].user_id,
        a.adminId
    );

    pass('Client reply notifies correct Administrator');

    assert.equal(
        clientNotifications[0].notification_type,
        'ticket_reply'
    );

    pass('Public reply notification type correct');

    assert.equal(
        clientNotifications[0].organization_id,
        a.id
    );

    pass('Notification organization scope correct');

    assert.equal(
        clientNotifications[0].is_read,
        false
    );

    pass('New notification is unread');

    assert.ok(
        !clientNotifications[0].message.includes(
            clientReply.message.message
        )
    );

    pass('Notification excludes message content');


    console.log('\n===== ADMINISTRATOR PUBLIC REPLY =====');

    const staffReply = await createPublicReply(
        a.adminId,
        ticket.id,
        {
            message: 'Administrator investigation update.'
        }
    );

    const staffNotifications =
        await messageNotifications(
            ticket.id,
            staffReply.message.id
        );

    assert.equal(staffNotifications.length, 1);
    assert.equal(staffReply.notificationsCreated, 1);

    pass('Administrator reply generates one notification');

    assert.equal(
        staffNotifications[0].user_id,
        a.clientId
    );

    pass('Administrator reply notifies ticket creator');

    assert.ok(
        staffNotifications.every(
            row => row.user_id !== a.adminId
        )
    );

    pass('Message author excluded');


    console.log('\n===== SUPER ADMIN PUBLIC REPLY =====');

    await reject(
        'Super Admin cannot send public replies',
        () => createPublicReply(superAdminId, ticket.id, {
            message: 'Platform support update.'
        }),
        'ACCESS_DENIED'
    );


    console.log('\n===== INTERNAL NOTE PRIVACY =====');

    const confidentialText =
        'CONFIDENTIAL_INTERNAL_NOTE_TEST_CONTENT';

    const note = await createInternalNote(
        a.adminId,
        ticket.id,
        {
            message: confidentialText
        }
    );

    const noteNotifications =
        await messageNotifications(
            ticket.id,
            note.message.id
        );

    const activeSuperAdmins = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
        ORDER BY id
    `);

    assert.deepEqual(
        noteNotifications.map(
            row => row.user_id
        ).sort(),
        activeSuperAdmins.rows.map(
            row => row.id
        ).sort()
    );

    pass('Administrator internal note notifies active Super Admins');

    assert.equal(
        note.notificationsCreated,
        noteNotifications.length
    );

    pass('Internal notification count consistent');

    assert.ok(
        noteNotifications.every(
            row => row.notification_type ===
                'ticket_internal_note'
        )
    );

    pass('Internal note notification type correct');

    assert.ok(
        noteNotifications.every(
            row => row.user_id !== a.clientId
        )
    );

    pass('Client receives no internal note notification');

    assert.ok(
        noteNotifications.every(
            row => row.user_id !== b.adminId &&
                   row.user_id !== b.clientId
        )
    );

    pass('Unrelated organization receives no notification');

    assert.ok(
        noteNotifications.every(
            row => !JSON.stringify(row).includes(
                confidentialText
            )
        )
    );

    pass('Confidential note content excluded from notifications');


    console.log('\n===== SUPER ADMIN INTERNAL NOTE =====');

    await reject(
        'Super Admin cannot create internal notes',
        () => createInternalNote(superAdminId, ticket.id, {
            message: 'Private platform investigation.'
        }),
        'ACCESS_DENIED'
    );


    console.log('\n===== SERVICE LEVEL SECURITY =====');

    const base = {
        organizationId: a.id,
        ticketId: ticket.id,
        type: 'ticket_internal_note',
        title: 'Internal security test',
        message: 'Generic staff notification.',
        deduplicationKey:
            `ticket:${ticket.id}:security-test`
    };

    const deniedClient = await createNotification({
        ...base,
        userId: a.clientId
    });

    assert.equal(deniedClient.created, false);
    assert.equal(deniedClient.notification, null);

    pass('Notification service rejects internal note recipient client');

    const deniedForeign = await createNotification({
        ...base,
        userId: b.adminId
    });

    assert.equal(deniedForeign.created, false);

    pass('Notification service rejects foreign Administrator');

    const deniedForeignClient = await createNotification({
        ...base,
        type: 'ticket_reply',
        userId: b.clientId
    });

    assert.equal(deniedForeignClient.created, false);

    pass('Public reply notification rejects foreign client');


    console.log('\n===== DATABASE LEVEL SECURITY =====');

    await assert.rejects(
        () => pool.query(`
            INSERT INTO notifications (
                organization_id,
                user_id,
                ticket_id,
                notification_type,
                title,
                message,
                deduplication_key
            )
            VALUES (
                $1,
                $2,
                $3,
                'ticket_internal_note',
                'Unauthorized notification',
                'Security test',
                $4
            )
        `, [
            a.id,
            a.clientId,
            ticket.id,
            `ticket:${ticket.id}:direct-client-test`
        ]),
        error => error.code === '23514'
    );

    pass('Database trigger rejects direct client notification');

    await assert.rejects(
        () => pool.query(`
            INSERT INTO notifications (
                organization_id,
                user_id,
                ticket_id,
                notification_type,
                title,
                message,
                deduplication_key
            )
            VALUES (
                $1,
                $2,
                $3,
                'ticket_internal_note',
                'Unauthorized notification',
                'Security test',
                $4
            )
        `, [
            a.id,
            b.adminId,
            ticket.id,
            `ticket:${ticket.id}:direct-foreign-test`
        ]),
        error => error.code === '23514'
    );

    pass('Database trigger rejects foreign Administrator');


    console.log('\n===== NOTIFICATION DEDUPLICATION =====');

    const first = await createNotification({
        ...base,
        userId: a.adminId
    });

    assert.equal(first.created, true);

    pass('Authorized staff notification created');

    const duplicate = await createNotification({
        ...base,
        userId: a.adminId
    });

    assert.equal(duplicate.created, false);

    pass('Duplicate notification prevented');

    const duplicateCount = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM notifications
        WHERE user_id = $1
          AND deduplication_key = $2
    `, [
        a.adminId,
        base.deduplicationKey
    ]);

    assert.equal(
        duplicateCount.rows[0].count,
        1
    );

    pass('Exactly one deduplicated notification persisted');


    console.log('\n===== INACTIVE RECIPIENT SECURITY =====');

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    const inactiveReply = await createPublicReply(
        a.adminId,
        ticket.id,
        {
            message: 'Update for inactive recipient test.'
        }
    );

    assert.equal(
        inactiveReply.notificationsCreated,
        0
    );

    assert.equal(
        (await messageNotifications(
            ticket.id,
            inactiveReply.message.id
        )).length,
        0
    );

    pass('Inactive client receives no notification');

    await pool.query(`
        UPDATE users
        SET status = 'active'
        WHERE id = $1
    `, [a.clientId]);


    console.log('\n===== CONCURRENT MESSAGE NOTIFICATIONS =====');

    const concurrent = await makeTicket(
        a,
        'Concurrent notification delivery'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            (_, index) => createPublicReply(
                a.clientId,
                concurrent.id,
                {
                    message:
                        `Concurrent client message ${index + 1}`
                }
            )
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    assert.equal(successful.length, 20);

    pass('All 20 concurrent public replies succeeded');

    assert.ok(
        successful.every(
            result =>
                result.value.notificationsCreated === 1
        )
    );

    pass('Each concurrent reply generates one notification');

    const concurrentNotifications = await pool.query(`
        SELECT *
        FROM notifications
        WHERE ticket_id = $1
          AND notification_type = 'ticket_reply'
    `, [concurrent.id]);

    assert.equal(
        concurrentNotifications.rowCount,
        20
    );

    pass('All 20 notifications persisted');

    assert.equal(
        new Set(
            concurrentNotifications.rows.map(
                row => row.deduplication_key
            )
        ).size,
        20
    );

    pass('Concurrent notification keys remain unique');

    assert.ok(
        concurrentNotifications.rows.every(
            row => row.user_id === a.adminId
        )
    );

    pass('All concurrent notifications reach correct recipient');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`MESSAGE NOTIFICATIONS: ${passed} PASSED`);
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
