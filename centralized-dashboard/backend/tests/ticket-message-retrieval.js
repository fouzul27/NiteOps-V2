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
            `Ticket Message Retrieval Team ${label}`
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
    listTicketMessages,
    createPublicReply,
    createInternalNote
} from '../src/services/ticket.service.js';

import {
    listNotifications,
    getUnreadCount
} from '../src/services/notification.service.js';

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
        'Secure conversation retrieval'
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

    const foreignTicket = await makeTicket(
        b,
        'Foreign organization conversation'
    );

    const empty = await listTicketMessages(
        a.clientId,
        ticket.id
    );

    assert.equal(empty.messages.length, 0);
    assert.equal(empty.pagination.total, 0);
    assert.equal(empty.pagination.totalPages, 0);

    pass('Empty conversation handled correctly');


    console.log('\n===== CONVERSATION FIXTURES =====');

    const publicIds = [];
    const internalIds = [];

    const confidential =
        'CONFIDENTIAL_NOTE_RETRIEVAL_TEST';

    for (let index = 1; index <= 6; index++) {

        const reply = await createPublicReply(
            index % 2 === 0
                ? a.adminId
                : a.clientId,
            ticket.id,
            {
                message: `Public message ${index}`
            }
        );

        publicIds.push(reply.message.id);

        if (index <= 3) {

            const note = await createInternalNote(
                a.adminId,
                ticket.id,
                {
                    message: `${confidential}_${index}`
                }
            );

            internalIds.push(note.message.id);
        }
    }

    pass('Six public replies and three internal notes created');


    console.log('\n===== ROLE-BASED RETRIEVAL =====');

    const clientResult = await listTicketMessages(
        a.clientId,
        ticket.id
    );

    assert.equal(clientResult.messages.length, 6);

    pass('Client receives six public replies');

    assert.equal(clientResult.pagination.total, 6);

    pass('Client pagination excludes internal notes');

    assert.ok(
        clientResult.messages.every(
            row => row.visibility === 'public'
        )
    );

    pass('Client receives public visibility only');

    assert.deepEqual(
        clientResult.messages.map(
            row => row.id
        ).sort(),
        [...publicIds].sort()
    );

    pass('Client receives exact authorized message IDs');

    assert.ok(
        !JSON.stringify(clientResult).includes(
            confidential
        )
    );

    pass('Confidential note content hidden from client');

    assert.ok(
        internalIds.every(
            id => !JSON.stringify(clientResult).includes(id)
        )
    );

    pass('Internal message identifiers hidden from client');

    const staffResult = await listTicketMessages(
        a.adminId,
        ticket.id
    );

    assert.equal(staffResult.messages.length, 9);
    assert.equal(staffResult.pagination.total, 9);

    pass('Administrator receives complete conversation');

    assert.equal(
        staffResult.messages.filter(
            row => row.visibility === 'internal'
        ).length,
        3
    );

    pass('Administrator can read internal notes');

    const superResult = await listTicketMessages(
        superAdminId,
        ticket.id
    );

    assert.deepEqual(
        superResult.messages,
        staffResult.messages
    );

    pass('Super Admin receives complete conversation');


    console.log('\n===== AUTHOR DATA PROTECTION =====');

    assert.ok(
        staffResult.messages.every(
            row => row.author_name &&
                   row.author_role &&
                   row.author_id
        )
    );

    pass('Authorized author information returned');

    const allowedFields = [
        'id',
        'ticket_id',
        'author_id',
        'author_name',
        'author_role',
        'message',
        'visibility',
        'created_at'
    ].sort();

    for (const row of staffResult.messages) {

        assert.deepEqual(
            Object.keys(row).sort(),
            allowedFields
        );
    }

    pass('Sensitive account fields excluded');


    console.log('\n===== PAGINATION AND SORTING =====');

    const pages = [];

    for (let page = 1; page <= 3; page++) {

        const result = await listTicketMessages(
            a.clientId,
            ticket.id,
            {
                page,
                limit: 2
            }
        );

        assert.equal(result.messages.length, 2);
        assert.equal(result.pagination.total, 6);
        assert.equal(result.pagination.totalPages, 3);

        assert.equal(
            result.pagination.hasNextPage,
            page < 3
        );

        assert.equal(
            result.pagination.hasPreviousPage,
            page > 1
        );

        pages.push(...result.messages);

        pass(`Client pagination page ${page} verified`);
    }

    assert.equal(
        new Set(pages.map(row => row.id)).size,
        6
    );

    pass('No duplicate messages across pages');

    assert.deepEqual(
        pages,
        clientResult.messages
    );

    pass('Paginated conversation contains all authorized messages');

    const descending = await listTicketMessages(
        a.clientId,
        ticket.id,
        {
            sortOrder: 'desc'
        }
    );

    assert.deepEqual(
        descending.messages,
        [...clientResult.messages].reverse()
    );

    pass('Descending message sorting verified');

    const beyond = await listTicketMessages(
        a.clientId,
        ticket.id,
        {
            page: 100,
            limit: 2
        }
    );

    assert.equal(beyond.messages.length, 0);
    assert.equal(beyond.pagination.total, 6);
    assert.equal(beyond.pagination.hasNextPage, false);

    pass('Out-of-range pagination handled correctly');


    console.log('\n===== TENANT AND OWNERSHIP SECURITY =====');

    await reject(
        'Foreign Administrator cannot read conversation',
        () => listTicketMessages(
            b.adminId,
            ticket.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client cannot read conversation',
        () => listTicketMessages(
            b.clientId,
            ticket.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Reverse organization isolation enforced',
        () => listTicketMessages(
            a.adminId,
            foreignTicket.id
        ),
        'TICKET_NOT_FOUND'
    );

    const otherTicketResult = await createTicket(
        a.adminId,
        {
            subject: 'Same organization ownership test',
            description:
                'Ticket owned by another organization member.'
        }
    );

    const otherTicket = otherTicketResult.ticket;

    await reject(
        'Client cannot read another member ticket',
        () => listTicketMessages(
            a.clientId,
            otherTicket.id
        ),
        'TICKET_NOT_FOUND'
    );

    const otherStaffResult = await listTicketMessages(
        a.adminId,
        otherTicket.id
    );

    assert.equal(
        otherStaffResult.pagination.total,
        0
    );

    pass('Administrator retains organization-level access');


    console.log('\n===== INPUT SECURITY =====');

    for (const input of [
        { includeInternal: true },
        { visibility: 'internal' },
        { organizationId: b.id },
        { limit: 101 },
        { page: 0 },
        { sortOrder: 'ASC; SELECT 1' }
    ]) {

        await assert.rejects(
            () => listTicketMessages(
                a.clientId,
                ticket.id,
                input
            ),
            error => error.name === 'ZodError'
        );

        pass(
            `Unauthorized input rejected: ${JSON.stringify(input)}`
        );
    }


    console.log('\n===== NOTIFICATION RETRIEVAL PRIVACY =====');

    const clientIdentity = {
        id: a.clientId,
        role: 'client',
        organizationId: a.id
    };

    const staffIdentity = {
        id: superAdminId,
        role: 'super_admin',
        organizationId: null
    };

    const clientNotifications = await listNotifications(
        clientIdentity,
        {
            type: 'ticket_internal_note'
        }
    );

    assert.equal(
        clientNotifications.notifications.length,
        0
    );

    assert.equal(
        clientNotifications.pagination.total,
        0
    );

    pass('Client internal notification filter returns no records');

    const allClientNotifications =
        await listNotifications(
            clientIdentity,
            {
                limit: 100
            }
        );

    assert.ok(
        allClientNotifications.notifications.every(
            row =>
                row.notification_type !==
                    'ticket_internal_note'
        )
    );

    pass('Client notification listing excludes internal notes');

    const staffNote = await createInternalNote(
        a.adminId,
        ticket.id,
        {
            message: confidential + '_staff_notification'
        }
    );

    const staffNotifications = await listNotifications(
        staffIdentity,
        {
            type: 'ticket_internal_note'
        }
    );

    assert.ok(
        staffNotifications.notifications.some(
            row => row.ticket_id === ticket.id
        )
    );

    assert.ok(staffNote.notificationsCreated >= 1);

    pass('Authorized staff can retrieve internal notifications');

    assert.ok(
        !JSON.stringify(staffNotifications).includes(
            confidential
        )
    );

    pass('Internal notification content remains generic');

    const unread = await getUnreadCount(
        clientIdentity
    );

    const expectedUnread = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM notifications
        WHERE user_id = $1
          AND organization_id = $2
          AND is_read = FALSE
          AND notification_type <> 'ticket_internal_note'
    `, [
        a.clientId,
        a.id
    ]);

    assert.equal(
        unread.unreadCount,
        expectedUnread.rows[0].count
    );

    pass('Client unread notification count is correctly scoped');


    console.log('\n===== LICENSE SECURITY =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    const expiredClient = await listTicketMessages(
        a.clientId,
        ticket.id
    );

    assert.equal(expiredClient.access.readOnly, true);
    assert.equal(
        expiredClient.access.licenseStatus,
        'expired'
    );

    assert.equal(
        expiredClient.messages.length,
        6
    );

    pass('Expired client retains public read-only access');

    const expiredStaff = await listTicketMessages(
        a.adminId,
        ticket.id
    );

    assert.equal(expiredStaff.access.readOnly, true);
    assert.equal(expiredStaff.messages.length, 10);

    pass('Expired Administrator retains staff read-only access');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Suspended license blocks client retrieval',
        () => listTicketMessages(
            a.clientId,
            ticket.id
        ),
        'LICENSE_SUSPENDED'
    );

    await reject(
        'Suspended license blocks Administrator retrieval',
        () => listTicketMessages(
            a.adminId,
            ticket.id
        ),
        'LICENSE_SUSPENDED'
    );

    const platformAccess = await listTicketMessages(
        superAdminId,
        ticket.id
    );

    assert.equal(platformAccess.messages.length, 10);

    pass('Super Admin retains platform oversight');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE,
            expires_at = NOW() + INTERVAL '30 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== ACCOUNT SECURITY =====');

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Inactive client cannot retrieve messages',
        () => listTicketMessages(
            a.clientId,
            ticket.id
        ),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Mandatory password change enforced',
        () => listTicketMessages(
            a.clientId,
            ticket.id
        ),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
    `, [a.clientId]);

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    await reject(
        'Suspended organization cannot retrieve messages',
        () => listTicketMessages(
            a.adminId,
            ticket.id
        ),
        'ORGANIZATION_INACTIVE'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'active'
        WHERE id = $1
    `, [a.id]);


    console.log('\n===== CONCURRENT READS =====');

    const reads = await Promise.all(
        Array.from(
            { length: 20 },
            (_, index) => listTicketMessages(
                index % 2 === 0
                    ? a.clientId
                    : a.adminId,
                ticket.id
            )
        )
    );

    assert.equal(reads.length, 20);

    pass('All 20 concurrent retrieval requests succeeded');

    assert.ok(
        reads.every(
            (result, index) =>
                result.messages.length ===
                    (index % 2 === 0 ? 6 : 10)
        )
    );

    pass('Concurrent reads preserve role-based visibility');

    assert.ok(
        reads.filter(
            (_, index) => index % 2 === 0
        ).every(
            result =>
                !JSON.stringify(result).includes(confidential)
        )
    );

    pass('Concurrent client reads expose no internal content');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`MESSAGE RETRIEVAL INTEGRATION: ${passed} PASSED`);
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
