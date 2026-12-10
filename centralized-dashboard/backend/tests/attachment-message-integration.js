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




import { randomUUID as attachmentTestUUID }
    from 'node:crypto';

import {
    createPublicReply,
    createInternalNote,
    uploadTicketAttachments
} from '../src/services/ticket.service.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

const attachmentTicketIds = new Set();

function makeAttachment() {

    return {
        originalname: 'message-evidence.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from(
            'NiteOps message attachment evidence.'
        )
    };
}

async function upload(
    actorId,
    ticket,
    messageId,
    visibility = 'public'
) {

    return uploadTicketAttachments(
        actorId,
        ticket.id,
        [makeAttachment()],
        {
            messageId,
            visibility
        }
    );
}

async function getAttachmentState(ticketId) {

    const records = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const ticket = await pool.query(`
        SELECT attachment_count, version, updated_at
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    return {
        records: records.rows,
        ticket: ticket.rows[0]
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
    const b = await createFixture('B');

    pass('Isolated organization fixtures created');

    const ticketA = await prepareAssigned(
        a,
        'Message attachment test A'
    );

    attachmentTicketIds.add(ticketA.id);

    const ticketB = await makeTicket(
        b,
        'Message attachment test B'
    );

    attachmentTicketIds.add(ticketB.id);

    const anotherTicket = await makeTicket(
        a,
        'Second message attachment test A'
    );

    attachmentTicketIds.add(anotherTicket.id);

    pass('Three independent tickets created');


    console.log('\n===== MESSAGE PREPARATION =====');

    const clientReply = await createPublicReply(
        a.clientId,
        ticketA.id,
        {
            message: 'Client public evidence message.'
        }
    );

    pass('Client public reply created');

    const adminReply = await createPublicReply(
        a.adminId,
        ticketA.id,
        {
            message: 'Administrator public response.'
        }
    );

    pass('Administrator public reply created');

    const internalNote = await createInternalNote(
        a.adminId,
        ticketA.id,
        {
            message: 'Private diagnostic information.'
        }
    );

    pass('Administrator internal note created');

    const foreignReply = await createPublicReply(
        b.clientId,
        ticketB.id,
        {
            message: 'Foreign organization message.'
        }
    );

    pass('Foreign organization reply created');

    const otherReply = await createPublicReply(
        a.clientId,
        anotherTicket.id,
        {
            message: 'Message from another ticket.'
        }
    );

    pass('Separate ticket reply created');

    const administratorNote = await createInternalNote(
        a.adminId,
        ticketA.id,
        {
            message: 'Platform private diagnostic note.'
        }
    );

    pass('Administrator internal note created');


    console.log('\n===== AUTHORIZED MESSAGE ATTACHMENTS =====');

    const clientUpload = await upload(
        a.clientId,
        ticketA,
        clientReply.message.id
    );

    assert.equal(clientUpload.uploadedCount, 1);

    pass('Client can attach files to own public reply');

    assert.equal(
        clientUpload.attachments[0].message_id,
        clientReply.message.id
    );

    pass('Client attachment message relationship correct');

    const adminUpload = await upload(
        a.adminId,
        ticketA,
        adminReply.message.id
    );

    assert.equal(adminUpload.uploadedCount, 1);

    pass('Administrator public reply attachment accepted');

    const internalUpload = await upload(
        a.adminId,
        ticketA,
        internalNote.message.id,
        'internal'
    );

    assert.equal(internalUpload.uploadedCount, 1);

    pass('Administrator internal note attachment accepted');

    assert.equal(
        internalUpload.attachments[0].visibility,
        'internal'
    );

    pass('Internal attachment visibility preserved');

    await reject(
        'Super Admin cannot upload attachments',
        () => upload(
            superAdminId,
            ticketA,
            administratorNote.message.id,
            'internal'
        ),
        'ACCESS_DENIED'
    );


    console.log('\n===== INVALID MESSAGE RELATIONSHIPS =====');

    const before = await getAttachmentState(
        ticketA.id
    );

    await reject(
        'Nonexistent message rejected',
        () => upload(
            a.clientId,
            ticketA,
            attachmentTestUUID()
        ),
        'MESSAGE_NOT_FOUND'
    );

    await reject(
        'Cross-organization message rejected',
        () => upload(
            a.clientId,
            ticketA,
            foreignReply.message.id
        ),
        'MESSAGE_NOT_FOUND'
    );

    await reject(
        'Same organization different ticket message rejected',
        () => upload(
            a.clientId,
            ticketA,
            otherReply.message.id
        ),
        'MESSAGE_NOT_FOUND'
    );

    await reject(
        'Client cannot attach to administrator reply',
        () => upload(
            a.clientId,
            ticketA,
            adminReply.message.id
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Administrator cannot attach to client reply',
        () => upload(
            a.adminId,
            ticketA,
            clientReply.message.id
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Client cannot discover internal message through upload',
        () => upload(
            a.clientId,
            ticketA,
            internalNote.message.id
        ),
        'MESSAGE_NOT_FOUND'
    );

    await reject(
        'Client internal upload denied',
        () => upload(
            a.clientId,
            ticketA,
            internalNote.message.id,
            'internal'
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Public attachment cannot reference internal note',
        () => upload(
            a.adminId,
            ticketA,
            internalNote.message.id,
            'public'
        ),
        'ATTACHMENT_VISIBILITY_MISMATCH'
    );

    await reject(
        'Internal attachment cannot reference public reply',
        () => upload(
            a.adminId,
            ticketA,
            adminReply.message.id,
            'internal'
        ),
        'ATTACHMENT_VISIBILITY_MISMATCH'
    );

    await reject(
        'Super Admin cannot modify another authors note',
        () => upload(
            superAdminId,
            ticketA,
            internalNote.message.id,
            'internal'
        ),
        'ACCESS_DENIED'
    );

    assert.deepEqual(
        await getAttachmentState(ticketA.id),
        before
    );

    pass('Rejected uploads leave attachment state unchanged');


    console.log('\n===== CONFIDENTIALITY VERIFICATION =====');

    const clientDetails = await getTicketDetails(
        a.clientId,
        ticketA.id
    );

    assert.equal(
        clientDetails.activity.attachmentCount,
        2
    );

    pass('Client sees only two public attachments');

    const adminDetails = await getTicketDetails(
        a.adminId,
        ticketA.id
    );

    assert.equal(
        adminDetails.activity.attachmentCount,
        3
    );

    pass('Administrator sees all three attachments');

    const records = await pool.query(`
        SELECT
            a.id,
            a.visibility AS attachment_visibility,
            m.visibility AS message_visibility,
            a.uploaded_by,
            m.author_id
        FROM attachments a
        JOIN ticket_messages m
          ON m.id = a.message_id
         AND m.ticket_id = a.ticket_id
         AND m.organization_id = a.organization_id
        WHERE a.ticket_id = $1
    `, [ticketA.id]);

    assert.equal(records.rowCount, 3);

    pass('All attachment message relationships valid');

    assert.ok(
        records.rows.every(
            row =>
                row.attachment_visibility ===
                row.message_visibility
        )
    );

    pass('All attachment visibility values match messages');

    assert.ok(
        records.rows.every(
            row =>
                row.uploaded_by === row.author_id
        )
    );

    pass('All message attachments belong to message authors');

    const history = await pool.query(`
        SELECT new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_attachments_uploaded'
    `, [ticketA.id]);

    assert.equal(history.rowCount, 2);

    pass('Only public attachments recorded in public history');

    assert.ok(
        history.rows.every(
            row =>
                row.new_values.visibility === 'public'
        )
    );

    pass('Internal attachment history remains confidential');

    const audit = await pool.query(`
        SELECT metadata
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
          AND action = 'ticket_attachments_uploaded'
    `, [ticketA.id]);

    assert.equal(audit.rowCount, 3);

    pass('All three successful uploads audited');

    assert.equal(
        audit.rows.filter(
            row =>
                row.metadata.visibility === 'internal'
        ).length,
        1
    );

    pass('Internal upload retained in audit records');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `MESSAGE ATTACHMENT SECURITY: ${passed} PASSED`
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
            'Temporary organizations, records and files cleaned.'
        );

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}