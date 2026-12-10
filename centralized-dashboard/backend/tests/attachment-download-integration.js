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
    uploadTicketAttachments,
    listTicketAttachments
} from '../src/services/ticket.service.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

import { randomUUID as listingUUID }
    from 'node:crypto';

const attachmentTicketIds = new Set();

function makeFile(index) {

    return {
        originalname: `listing-${index}.txt`,
        mimetype: 'text/plain',
        buffer: Buffer.from(
            `NiteOps listing test ${index}`
        )
    };
}

async function upload(
    actorId,
    ticketId,
    index,
    visibility = 'public'
) {

    return uploadTicketAttachments(
        actorId,
        ticketId,
        [makeFile(index)],
        { visibility }
    );
}



import {
    downloadTicketAttachment
} from '../src/services/ticket.service.js';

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

    pass('Two isolated organizations created');

    const ticketA = await prepareAssigned(
        a,
        'Attachment download test A'
    );

    attachmentTicketIds.add(ticketA.id);

    const ticketB = await makeTicket(
        b,
        'Attachment download test B'
    );

    attachmentTicketIds.add(ticketB.id);

    const otherTicket = await makeTicket(
        a,
        'Separate attachment download ticket'
    );

    attachmentTicketIds.add(otherTicket.id);

    pass('Independent test tickets created');

    const publicUpload = await upload(
        a.clientId,
        ticketA.id,
        1
    );

    const internalUpload = await upload(
        a.adminId,
        ticketA.id,
        2,
        'internal'
    );

    const foreignUpload = await upload(
        b.clientId,
        ticketB.id,
        3
    );

    const publicId = publicUpload.attachments[0].id;

    const internalId = internalUpload.attachments[0].id;

    const foreignId = foreignUpload.attachments[0].id;

    pass('Public, internal and foreign attachments created');


    console.log('\n===== AUTHORIZED DOWNLOADS =====');

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId],
        ['Super Admin', superAdminId]
    ]) {

        const result = await downloadTicketAttachment(
            actorId,
            ticketA.id,
            publicId
        );

        assert.ok(Buffer.isBuffer(result.buffer));

        pass(`${role} receives binary file content`);

        assert.deepEqual(
            result.buffer,
            makeFile(1).buffer
        );

        pass(`${role} receives exact original file bytes`);

        assert.equal(
            result.attachment.id,
            publicId
        );

        assert.equal(
            result.attachment.ticket_id,
            ticketA.id
        );

        pass(`${role} receives correct attachment identity`);

        assert.equal(
            result.attachment.original_filename,
            makeFile(1).originalname
        );

        assert.equal(
            result.attachment.mime_type,
            'text/plain'
        );

        assert.equal(
            result.attachment.size_bytes,
            makeFile(1).buffer.length
        );

        pass(`${role} receives correct file metadata`);

        assert.equal(
            result.attachment.visibility,
            'public'
        );

        pass(`${role} receives correct visibility`);

        const serialized = JSON.stringify(
            result.attachment
        );

        for (const forbidden of [
            'storage_key',
            'checksum_sha256',
            'physical_path',
            'password_hash'
        ]) {

            assert.ok(
                !serialized.includes(forbidden)
            );
        }

        pass(`${role} receives no private storage metadata`);
    }


    console.log('\n===== INTERNAL ATTACHMENT SECURITY =====');

    for (const [role, actorId] of [
        ['Administrator', a.adminId],
        ['Super Admin', superAdminId]
    ]) {

        const result = await downloadTicketAttachment(
            actorId,
            ticketA.id,
            internalId
        );

        assert.deepEqual(
            result.buffer,
            makeFile(2).buffer
        );

        assert.equal(
            result.attachment.visibility,
            'internal'
        );

        pass(`${role} can download internal attachment`);
    }

    await reject(
        'Client internal attachment download blocked',
        () => downloadTicketAttachment(
            a.clientId,
            ticketA.id,
            internalId
        ),
        'ATTACHMENT_NOT_FOUND'
    );


    console.log('\n===== TENANT ISOLATION =====');

    for (const [role, actorId] of [
        ['Foreign Client', b.clientId],
        ['Foreign Administrator', b.adminId]
    ]) {

        await reject(
            `${role} public attachment access blocked`,
            () => downloadTicketAttachment(
                actorId,
                ticketA.id,
                publicId
            ),
            'ATTACHMENT_NOT_FOUND'
        );

        await reject(
            `${role} internal attachment access blocked`,
            () => downloadTicketAttachment(
                actorId,
                ticketA.id,
                internalId
            ),
            'ATTACHMENT_NOT_FOUND'
        );
    }

    await reject(
        'Reverse cross-organization download blocked',
        () => downloadTicketAttachment(
            a.adminId,
            ticketB.id,
            foreignId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    const platformForeign =
        await downloadTicketAttachment(
            superAdminId,
            ticketB.id,
            foreignId
        );

    assert.deepEqual(
        platformForeign.buffer,
        makeFile(3).buffer
    );

    pass('Super Admin cross-organization oversight preserved');


    console.log('\n===== ATTACHMENT IDENTIFIER SECURITY =====');

    await reject(
        'Attachment belonging to another ticket blocked',
        () => downloadTicketAttachment(
            a.adminId,
            otherTicket.id,
            publicId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    await reject(
        'Nonexistent attachment blocked',
        () => downloadTicketAttachment(
            a.clientId,
            ticketA.id,
            listingUUID()
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    await reject(
        'Nonexistent ticket blocked',
        () => downloadTicketAttachment(
            a.adminId,
            listingUUID(),
            publicId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    await reject(
        'Foreign attachment with local ticket ID blocked',
        () => downloadTicketAttachment(
            a.adminId,
            ticketA.id,
            foreignId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    for (const identifiers of [
        ['invalid', ticketA.id, publicId],
        [a.clientId, 'invalid', publicId],
        [a.clientId, ticketA.id, 'invalid']
    ]) {

        await assert.rejects(
            () => downloadTicketAttachment(
                ...identifiers
            ),
            error => error.name === 'ZodError'
        );

        pass('Malformed identifier rejected');
    }


    console.log('\n===== SAME ORGANIZATION OWNERSHIP =====');

    const staffTicketResult = await createTicket(
        a.adminId,
        {
            subject: 'Staff owned download test',
            description: 'Attachment ownership security test.',
            priority: 'medium',
            impact: 'medium'
        }
    );

    const staffTicketAssigned = await assignTicket(
        a.adminId,
        staffTicketResult.ticket.id,
        {
            assigneeId: a.adminId,
            version: staffTicketResult.ticket.version
        }
    );

    const staffTicket = staffTicketAssigned.ticket;

    attachmentTicketIds.add(staffTicket.id);

    const staffUpload = await upload(
        a.adminId,
        staffTicket.id,
        4
    );

    await reject(
        'Client cannot download another owners attachment',
        () => downloadTicketAttachment(
            a.clientId,
            staffTicket.id,
            staffUpload.attachments[0].id
        ),
        'ATTACHMENT_NOT_FOUND'
    );


    console.log('\n===== READ-ONLY LICENSE ACCESS =====');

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

        const expired = await downloadTicketAttachment(
            actorId,
            ticketA.id,
            publicId
        );

        assert.deepEqual(
            expired.buffer,
            makeFile(1).buffer
        );

        pass(`${role} retains expired-license download access`);

        assert.equal(
            expired.access.licenseStatus,
            'expired'
        );

        assert.equal(
            expired.access.readOnly,
            true
        );

        pass(`${role} expired-license access marked read-only`);
    }

    await reject(
        'Expired client still cannot download internal file',
        () => downloadTicketAttachment(
            a.clientId,
            ticketA.id,
            internalId
        ),
        'ATTACHMENT_NOT_FOUND'
    );


    console.log('\n===== SUSPENDED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await assert.rejects(
            () => downloadTicketAttachment(
                actorId,
                ticketA.id,
                publicId
            ),
            error =>
                typeof error.code === 'string' &&
                !(error instanceof ReferenceError) &&
                !(error instanceof TypeError) &&
                !['ATTACHMENT_NOT_FOUND',
                  'ATTACHMENT_UNAVAILABLE'].includes(error.code)
        );

        pass(`${role} suspended license download blocked`);
    }

    const oversight = await downloadTicketAttachment(
        superAdminId,
        ticketA.id,
        publicId
    );

    assert.deepEqual(
        oversight.buffer,
        makeFile(1).buffer
    );

    pass('Super Admin suspended organization oversight preserved');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);


    console.log('\n===== DOWNLOAD READ-ONLY CONSISTENCY =====');

    const before = await pool.query(`
        SELECT *
        FROM tickets
        WHERE id = $1
    `, [ticketA.id]);

    const beforeAttachments = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketA.id]);

    for (let index = 0; index < 5; index++) {

        const repeated = await downloadTicketAttachment(
            a.clientId,
            ticketA.id,
            publicId
        );

        assert.deepEqual(
            repeated.buffer,
            makeFile(1).buffer
        );
    }

    pass('Repeated downloads return identical file content');

    const after = await pool.query(`
        SELECT *
        FROM tickets
        WHERE id = $1
    `, [ticketA.id]);

    const afterAttachments = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketA.id]);

    assert.deepEqual(
        after.rows,
        before.rows
    );

    pass('Downloads do not modify ticket state');

    assert.deepEqual(
        afterAttachments.rows,
        beforeAttachments.rows
    );

    pass('Downloads do not modify attachment metadata');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `ATTACHMENT DOWNLOAD SECURITY: ${passed} PASSED`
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