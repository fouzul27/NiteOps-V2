import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { mock } from 'node:test';

let scanCalls = 0;
let scannedFiles = 0;
let saveCalls = 0;
let recoveryBaseline = null;

const scannedNames = [];
const writtenKeys = [];

const storageModule = await import(
    '../src/services/storage.service.js'
);

const originalStorage = storageModule.attachmentStorage;

const storageMock = mock.module(
    '../src/services/storage.service.js',
    {
        namedExports: {
            ...storageModule,
            attachmentStorage: Object.freeze({
                ...originalStorage,

                async save(...args) {

                    saveCalls++;

                    const result =
                        await originalStorage.save(...args);

                    writtenKeys.push(result.storageKey);

                    return result;
                }
            })
        }
    }
);

const scannerMock = mock.module(
    '../src/services/malware-scanner.service.js',
    {
        namedExports: {
            async scanAttachmentBatch(files) {

                scanCalls++;
                scannedFiles += files.length;

                for (const file of files) {
                    scannedNames.push(file.originalFilename);
                }
            }
        }
    }
);

async function recoverySnapshot() {

    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    return result.rows;
}

const {
    createTicket,
    getTicketDetails,
    assignTicket,
    updateTicket
} = await import('../src/services/ticket.service.js');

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
                    id, organization_id,
                    name, username, email,
                    password_hash, role,
                    status, must_change_password
                )
                VALUES (
                    $1, $2, $3, $4, $5,
                    'TEST_ONLY_INVALID_HASH',
                    $6, 'active', FALSE
                )
            `, [
                user.id,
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


const {
    updateTicketStatus
} = await import('../src/services/ticket.service.js');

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

const {
    resolveTicket
} = await import('../src/services/ticket.service.js');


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




const {
    uploadTicketAttachments
} = await import('../src/services/ticket.service.js');

const {
    attachmentStorage,
    calculateFileChecksum
} = await import('../src/services/storage.service.js');

const attachmentTicketIds = new Set();

function makeFile(index) {

    return {
        originalname: `concurrent-${index}.txt`,
        mimetype: 'text/plain',
        buffer: Buffer.from(
            `NiteOps concurrent attachment ${index}`
        )
    };
}

async function getRecords(ticketId) {

    const result = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    return result.rows;
}

async function verifyCapacity(ticketId, expected) {

    const result = await pool.query(`
        SELECT attachment_count
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    assert.equal(
        result.rows[0].attachment_count,
        expected
    );

    assert.equal(
        (await getRecords(ticketId)).length,
        expected
    );
}

try {

    if (
        process.env.NODE_ENV !== 'development' ||
        process.env.DB_NAME !== 'niteops_v2' ||
        !['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    ) {

        throw new Error(
            'Local development database required'
        );
    }

    assert.equal(
        process.env.ATTACHMENT_STORAGE_DRIVER || 'local',
        'local'
    );

    const database = await pool.query(
        'SELECT current_database() AS name'
    );

    assert.equal(database.rows[0].name, 'niteops_v2');

    recoveryBaseline = await recoverySnapshot();

    assert.equal(recoveryBaseline.length, 71);

    assert.ok(
        recoveryBaseline.every(row =>
            row.status === 'cleanup_pending' &&
            row.cleanup_successes === 1 &&
            row.consecutive_cleanup_failures === 0 &&
            row.recovery_token === null
        )
    );

    pass('Original 71 reconciled recovery records verified');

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

    const ticket = await makeTicket(
        a,
        'Concurrent attachment upload test'
    );

    attachmentTicketIds.add(ticket.id);

    const before = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    pass('Temporary ticket created');

    await verifyCapacity(ticket.id, 0);

    pass('Initial attachment capacity verified');


    console.log('\n===== 50 CONCURRENT UPLOADS =====');

    const files = Array.from(
        { length: 50 },
        (_, index) => makeFile(index)
    );

    const started = performance.now();

    const results = await Promise.allSettled(

        files.map((file, index) =>

            uploadTicketAttachments(
                index % 2 === 0
                    ? a.clientId
                    : a.adminId,
                ticket.id,
                [file]
            )
        )
    );

    const elapsed = performance.now() - started;

    const successful = results.filter(
        item => item.status === 'fulfilled'
    );

    const rejected = results.filter(
        item => item.status === 'rejected'
    );

    console.log(
        `Successful uploads: ${successful.length}`
    );

    console.log(
        `Rejected uploads: ${rejected.length}`
    );

    console.log(
        `Elapsed time: ${elapsed.toFixed(2)} ms`
    );

    assert.equal(successful.length, 20);

    pass('Exactly 20 uploads accepted');

    assert.equal(rejected.length, 30);

    pass('Exactly 30 excess uploads rejected');

    assert.ok(
        rejected.every(
            item =>
                item.reason.code ===
                'ATTACHMENT_LIMIT_REACHED'
        )
    );

    pass('All excess uploads rejected by capacity policy');

    assert.equal(scanCalls, 20);

    pass('Only 20 accepted requests reached the scanner');

    assert.equal(scannedFiles, 20);

    pass('Exactly 20 files scanned');

    assert.equal(saveCalls, 20);

    pass('Exactly 20 physical storage writes performed');

    assert.equal(writtenKeys.length, 20);

    pass('All physical storage writes completed successfully');

    assert.deepEqual(
        await recoverySnapshot(),
        recoveryBaseline
    );

    pass('Capacity rejections created no recovery records');

    console.log('Scanner invocations:', scanCalls);
    console.log('Physical storage writes:', saveCalls);
    console.log('Avoided scanner invocations:', 50 - scanCalls);
    console.log('Avoided storage writes:', 50 - saveCalls);

    await verifyCapacity(ticket.id, 20);

    pass('Final database capacity equals 20');

    const records = await getRecords(ticket.id);

    assert.equal(
        new Set(records.map(row => row.id)).size,
        20
    );

    pass('All attachment identifiers unique');

    assert.equal(
        new Set(
            records.map(row => row.storage_key)
        ).size,
        20
    );

    pass('All private storage keys unique');

    const returnedIds = successful.flatMap(
        item => item.value.attachments.map(
            attachment => attachment.id
        )
    );

    assert.deepEqual(
        returnedIds.sort(),
        records.map(row => row.id).sort()
    );

    pass('Successful responses match database records');

    assert.deepEqual(
        [...writtenKeys].sort(),
        records.map(row => row.storage_key).sort()
    );

    pass('Physical writes match committed attachment identities');

    assert.deepEqual(
        [...scannedNames].sort(),
        records.map(row => row.original_filename).sort()
    );

    pass('Only successfully committed files reached the scanner');


    console.log('\n===== FILE INTEGRITY =====');

    for (const record of records) {

        const original = files.find(
            file =>
                file.originalname ===
                record.original_filename
        );

        assert.ok(original);

        assert.equal(
            record.checksum_sha256,
            calculateFileChecksum(original.buffer)
        );

        const recovered = await attachmentStorage.read(
            record.storage_key,
            {
                sizeBytes: record.size_bytes,
                checksum: record.checksum_sha256
            }
        );

        assert.deepEqual(
            recovered.buffer,
            original.buffer
        );
    }

    pass('All 20 file checksums verified');

    pass('All 20 stored files match original content');


    console.log('\n===== HISTORY AND AUDIT =====');

    const history = await pool.query(`
        SELECT new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_attachments_uploaded'
    `, [ticket.id]);

    assert.equal(history.rowCount, 20);

    pass('Exactly 20 upload history events recorded');

    const audit = await pool.query(`
        SELECT metadata
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
          AND action = 'ticket_attachments_uploaded'
    `, [ticket.id]);

    assert.equal(audit.rowCount, 20);

    pass('Exactly 20 successful upload audits recorded');

    assert.deepEqual(
        audit.rows.flatMap(
            row => row.metadata.attachmentIds
        ).sort(),
        records.map(row => row.id).sort()
    );

    pass('Audit attachment identifiers consistent');


    console.log('\n===== CAPACITY REUSE =====');

    const removeIds = records.slice(0, 5).map(
        row => row.id
    );

    const removed = await pool.query(`
        DELETE FROM attachments
        WHERE ticket_id = $1
          AND id = ANY($2::uuid[])
        RETURNING storage_key
    `, [ticket.id, removeIds]);

    assert.equal(removed.rowCount, 5);

    for (const row of removed.rows) {

        await attachmentStorage.remove(
            row.storage_key
        );
    }

    await verifyCapacity(ticket.id, 15);

    pass('Five removed attachments release capacity');

    const scansBeforeRefill = scanCalls;
    const savesBeforeRefill = saveCalls;
    const namesBeforeRefill = scannedNames.length;
    const keysBeforeRefill = writtenKeys.length;

    const refillStarted = performance.now();

    const refill = await Promise.allSettled(

        Array.from(
            { length: 10 },
            (_, index) => uploadTicketAttachments(
                a.adminId,
                ticket.id,
                [makeFile(index + 100)]
            )
        )
    );

    const refillElapsed =
        performance.now() - refillStarted;

    assert.equal(
        refill.filter(
            item => item.status === 'fulfilled'
        ).length,
        5
    );

    pass('Exactly five replacement uploads accepted');

    const refillRejected = refill.filter(
        item => item.status === 'rejected'
    );

    assert.equal(refillRejected.length, 5);

    assert.ok(
        refillRejected.every(
            item =>
                item.reason.code ===
                'ATTACHMENT_LIMIT_REACHED'
        )
    );

    pass('Five excess replacement uploads rejected');

    assert.equal(scanCalls - scansBeforeRefill, 5);

    pass('Only five accepted replacement uploads scanned');

    assert.equal(saveCalls - savesBeforeRefill, 5);

    pass('Only five replacement files physically written');

    assert.equal(scanCalls, 25);
    assert.equal(scannedFiles, 25);
    assert.equal(saveCalls, 25);

    pass('Exactly 25 scans and writes across 60 requests');

    const replacementRecords = (await getRecords(ticket.id))
        .filter(row => writtenKeys.slice(keysBeforeRefill)
            .includes(row.storage_key));

    assert.equal(replacementRecords.length, 5);

    assert.deepEqual(
        scannedNames.slice(namesBeforeRefill).sort(),
        replacementRecords.map(
            row => row.original_filename
        ).sort()
    );

    pass('Replacement scan identities match committed files');

    assert.deepEqual(
        await recoverySnapshot(),
        recoveryBaseline
    );

    pass('Original recovery baseline unchanged after refill');

    console.log('Total scanner invocations:', scanCalls);
    console.log('Total physical storage writes:', saveCalls);
    console.log('Total avoided scanner invocations:', 60 - scanCalls);
    console.log('Total avoided storage writes:', 60 - saveCalls);

    await verifyCapacity(ticket.id, 20);

    pass('Final capacity remains exactly 20');

    console.log(
        `Refill elapsed: ${refillElapsed.toFixed(2)} ms`
    );


    console.log('\n===== TICKET CONSISTENCY =====');

    const after = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    assert.deepEqual(
        after.ticket,
        before.ticket
    );

    pass('Ticket version, status, timestamps and SLA unchanged');

    assert.equal(
        after.activity.attachmentCount,
        20
    );

    pass('Ticket details report correct attachment count');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `EARLY ATTACHMENT CAPACITY ACCEPTANCE: ${passed} PASSED`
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

        for (const key of writtenKeys) {

            const committed = await pool.query(`
                SELECT storage_key
                FROM attachments
                WHERE storage_key = $1
            `, [key]);

            assert.equal(committed.rowCount, 0);

            await originalStorage.remove(key);

            await assert.rejects(
                () => originalStorage.read(key),
                { code: 'STORAGE_FILE_NOT_FOUND' }
            );
        }

        if (recoveryBaseline !== null) {

            assert.deepEqual(
                await recoverySnapshot(),
                recoveryBaseline
            );

            pass('Recovery baseline preserved after fixture cleanup');
        }

        pass('All instrumented physical files verified absent');

        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);

        pass('Database connections released after cleanup');

        console.log(
            'Temporary organization, records and files cleaned.'
        );

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        scannerMock.restore();
        storageMock.restore();

        await pool.end();
    }
}
