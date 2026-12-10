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



import {
    readFile,
    writeFile,
    rename
} from 'node:fs/promises';

import {
    resolve as reliabilityResolve
} from 'node:path';

let recoveryPath = null;
let originalPath = null;
let originalBytes = null;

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

    pass('Temporary organizations created');

    const ticket = await makeTicket(
        a,
        'Attachment download reliability test'
    );

    attachmentTicketIds.add(ticket.id);

    const uploaded = await upload(
        a.clientId,
        ticket.id,
        1
    );

    const attachmentId = uploaded.attachments[0].id;

    const metadata = await pool.query(`
        SELECT *
        FROM attachments
        WHERE id = $1
          AND ticket_id = $2
    `, [attachmentId, ticket.id]);

    assert.equal(metadata.rowCount, 1);

    const record = metadata.rows[0];

    assert.match(
        record.storage_key,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    originalPath = reliabilityResolve(
        'uploads/attachments',
        record.storage_key
    );

    originalBytes = await readFile(originalPath);

    assert.deepEqual(
        originalBytes,
        makeFile(1).buffer
    );

    pass('Temporary attachment and original bytes verified');

    const baseline = await downloadTicketAttachment(
        a.clientId,
        ticket.id,
        attachmentId
    );

    assert.deepEqual(
        baseline.buffer,
        originalBytes
    );

    pass('Baseline download successful');

    const before = await pool.query(`
        SELECT *
        FROM tickets
        WHERE id = $1
    `, [ticket.id]);


    console.log('\n===== MISSING PHYSICAL FILE =====');

    const backupPath =
        originalPath + '.reliability-backup';

    await rename(
        originalPath,
        backupPath
    );

    recoveryPath = backupPath;

    await reject(
        'Missing file safely rejected',
        () => downloadTicketAttachment(
            a.clientId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await reject(
        'Foreign user cannot discover missing file',
        () => downloadTicketAttachment(
            b.clientId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    await reject(
        'Foreign administrator cannot discover missing file',
        () => downloadTicketAttachment(
            b.adminId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_NOT_FOUND'
    );

    await rename(
        recoveryPath,
        originalPath
    );

    recoveryPath = null;

    const restored = await downloadTicketAttachment(
        a.clientId,
        ticket.id,
        attachmentId
    );

    assert.deepEqual(
        restored.buffer,
        originalBytes
    );

    pass('Download succeeds after missing file restored');


    console.log('\n===== CHECKSUM CORRUPTION =====');

    const corrupted = Buffer.from(originalBytes);

    corrupted[0] ^= 0xff;

    assert.equal(
        corrupted.length,
        originalBytes.length
    );

    await writeFile(
        originalPath,
        corrupted
    );

    await reject(
        'Same-size corrupted content rejected',
        () => downloadTicketAttachment(
            a.clientId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await reject(
        'Administrator cannot download corrupted content',
        () => downloadTicketAttachment(
            a.adminId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await reject(
        'Super Admin cannot bypass integrity verification',
        () => downloadTicketAttachment(
            superAdminId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await writeFile(
        originalPath,
        originalBytes
    );

    pass('Original file content restored');


    console.log('\n===== FILE SIZE CORRUPTION =====');

    await writeFile(
        originalPath,
        originalBytes.subarray(
            0,
            originalBytes.length - 1
        )
    );

    await reject(
        'Truncated file rejected',
        () => downloadTicketAttachment(
            a.clientId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await writeFile(
        originalPath,
        Buffer.concat([
            originalBytes,
            Buffer.from('extra bytes')
        ])
    );

    await reject(
        'Unexpected additional bytes rejected',
        () => downloadTicketAttachment(
            a.adminId,
            ticket.id,
            attachmentId
        ),
        'ATTACHMENT_UNAVAILABLE'
    );

    await writeFile(
        originalPath,
        originalBytes
    );

    pass('Original file size restored');


    console.log('\n===== CONCURRENT DOWNLOADS =====');

    const started = performance.now();

    const downloads = await Promise.all(
        Array.from(
            { length: 50 },
            (_, index) => downloadTicketAttachment(
                index % 2 === 0
                    ? a.clientId
                    : a.adminId,
                ticket.id,
                attachmentId
            )
        )
    );

    const elapsed = performance.now() - started;

    assert.equal(downloads.length, 50);

    pass('50 concurrent download requests completed');

    for (const result of downloads) {

        assert.deepEqual(
            result.buffer,
            originalBytes
        );

        assert.equal(
            result.attachment.id,
            attachmentId
        );
    }

    pass('All concurrent downloads return correct file bytes');

    console.log(
        `50 local downloads completed in ${elapsed.toFixed(2)} ms`
    );


    console.log('\n===== DATABASE CONSISTENCY =====');

    const after = await pool.query(`
        SELECT *
        FROM tickets
        WHERE id = $1
    `, [ticket.id]);

    assert.deepEqual(
        after.rows,
        before.rows
    );

    pass('Ticket state unchanged after all download attempts');

    const finalMetadata = await pool.query(`
        SELECT *
        FROM attachments
        WHERE id = $1
    `, [attachmentId]);

    assert.deepEqual(
        finalMetadata.rows,
        metadata.rows
    );

    pass('Attachment metadata remains unchanged');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `DOWNLOAD RELIABILITY: ${passed} PASSED`
    );

    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        if (recoveryPath && originalPath) {

            await rename(
                recoveryPath,
                originalPath
            );
        }

        if (originalPath && originalBytes) {

            await writeFile(
                originalPath,
                originalBytes
            );
        }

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
            'Temporary fixtures and files cleaned.'
        );

    } catch (cleanupError) {

        console.error(
            'CLEANUP FAILED:',
            cleanupError
        );

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}