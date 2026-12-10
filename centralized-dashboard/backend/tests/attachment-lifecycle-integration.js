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




import {
    uploadTicketAttachments
} from '../src/services/ticket.service.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

const attachmentTicketIds = new Set();

function makeAttachment() {

    return {
        originalname: 'lifecycle-test.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from(
            'NiteOps attachment lifecycle test.'
        )
    };
}

async function upload(actorId, ticket) {

    return uploadTicketAttachments(
        actorId,
        ticket.id,
        [makeAttachment()]
    );
}

async function attachmentState(ticketId) {

    const result = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const counter = await pool.query(`
        SELECT attachment_count
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    return {
        records: result.rows,
        count: counter.rows[0].attachment_count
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

    pass('Active Super Admin available');

    const a = await createFixture('A');

    pass('Temporary organization created');

    const ticket = await prepareAssigned(
        a,
        'Attachment license restriction test'
    );

    attachmentTicketIds.add(ticket.id);

    const initial = await upload(
        a.clientId,
        ticket
    );

    assert.equal(initial.uploadedCount, 1);

    pass('Active license permits client upload');

    const before = await attachmentState(ticket.id);

    await reject(
        'Super Admin cannot upload attachments',
        () => upload(superAdminId, ticket),
        'ACCESS_DENIED'
    );

    console.log('\n===== EXPIRED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '30 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await reject(
            `${role} upload blocked by expired license`,
            () => upload(actorId, ticket),
            'LICENSE_EXPIRED'
        );
    }

    const readable = await getTicketDetails(
        a.clientId,
        ticket.id
    );

    assert.equal(
        readable.activity.attachmentCount,
        1
    );

    pass('Expired license preserves existing attachment count access');

    assert.deepEqual(
        await attachmentState(ticket.id),
        before
    );

    pass('Expired license attempts leave attachments unchanged');


    console.log('\n===== SUSPENDED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await reject(
            `${role} upload blocked by suspended license`,
            () => upload(actorId, ticket),
            'LICENSE_SUSPENDED'
        );
    }

    assert.deepEqual(
        await attachmentState(ticket.id),
        before
    );

    pass('Suspended license attempts leave attachments unchanged');


    console.log('\n===== SCHEDULED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() + INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await reject(
            `${role} upload blocked by scheduled license`,
            () => upload(actorId, ticket),
            'LICENSE_NOT_ACTIVE'
        );
    }

    assert.deepEqual(
        await attachmentState(ticket.id),
        before
    );

    pass('Scheduled license attempts leave attachments unchanged');


    console.log('\n===== LICENSE RESTORATION =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);

    const restored = await upload(
        a.adminId,
        ticket
    );

    assert.equal(restored.uploadedCount, 1);

    pass('Restored active license permits uploads');


    console.log('\n===== TICKET LIFECYCLE =====');

    const working = await prepareWorking(
        a,
        'Attachment lifecycle restriction test'
    );

    attachmentTicketIds.add(working.id);

    const workingUpload = await upload(
        a.adminId,
        working
    );

    assert.equal(workingUpload.uploadedCount, 1);

    pass('In-progress ticket accepts attachments');

    const resolvedResult = await resolveTicket(
        a.adminId,
        working.id,
        {
            resolution: 'Temporary issue resolved successfully.',
            version: working.version
        }
    );

    const resolved = resolvedResult.ticket;

    assert.equal(resolved.status, 'resolved');

    pass('Ticket resolved successfully');

    const resolvedBefore = await attachmentState(
        resolved.id
    );

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await reject(
            `${role} upload blocked on resolved ticket`,
            () => upload(actorId, resolved),
            'INVALID_TICKET_STATUS'
        );
    }

    assert.deepEqual(
        await attachmentState(resolved.id),
        resolvedBefore
    );

    pass('Resolved ticket attachments unchanged');

    const reopenedResult = await reopenTicket(
        a.clientId,
        resolved.id,
        {
            reason: 'Additional diagnostic evidence available.',
            version: resolved.version
        }
    );

    const reopened = reopenedResult.ticket;

    assert.equal(reopened.status, 'reopened');

    pass('Client successfully reopens ticket');

    const reopenedUpload = await upload(
        a.clientId,
        reopened
    );

    assert.equal(reopenedUpload.uploadedCount, 1);

    pass('Reopened ticket accepts additional evidence');

    const resumedResult = await updateTicketStatus(
        a.adminId,
        reopened.id,
        {
            status: 'in_progress',
            version: reopened.version
        }
    );

    const resumed = resumedResult.ticket;

    const secondResolution = await resolveTicket(
        a.adminId,
        resumed.id,
        {
            resolution: 'Additional evidence reviewed and issue resolved.',
            version: resumed.version
        }
    );

    const closedResult = await closeTicket(
        a.adminId,
        secondResolution.ticket.id,
        {
            version: secondResolution.ticket.version
        }
    );

    const closed = closedResult.ticket;

    assert.equal(closed.status, 'closed');

    pass('Ticket closed successfully');

    const closedBefore = await attachmentState(
        closed.id
    );

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await reject(
            `${role} upload blocked on closed ticket`,
            () => upload(actorId, closed),
            'INVALID_TICKET_STATUS'
        );
    }

    assert.deepEqual(
        await attachmentState(closed.id),
        closedBefore
    );

    pass('Closed ticket attachments unchanged');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `ATTACHMENT LIFECYCLE SECURITY: ${passed} PASSED`
    );

    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        for (const ticketId of attachmentTicketIds) {

            const records = await pool.query(`
                DELETE FROM attachments
                WHERE ticket_id = $1
                RETURNING storage_key
            `, [ticketId]);

            for (const record of records.rows) {

                await attachmentStorage.remove(
                    record.storage_key
                );
            }
        }

        for (const fixture of [...fixtures].reverse()) {

            await cleanup(fixture);
        }

        console.log(
            'Temporary organization, records and files cleaned.'
        );

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}