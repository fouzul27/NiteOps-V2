import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';

import pool from '../src/config/database.js';

const suffix = randomUUID();
const fixtures = [];
const savedKeys = new Set();

let superAdminId;
let passed = 0;
let scanCalls = 0;
let saveCalls = 0;
let scanHook = null;
let storageHook = null;
let baseline = null;
let pending = null;
let resume = null;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

function gate() {
    let release;
    const promise = new Promise(resolve => {
        release = resolve;
    });
    return { promise, release };
}

async function bounded(promise, label) {
    let timer;

    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(label + ' timed out')),
                    15000
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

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

                async save(buffer, key) {

                    saveCalls++;

                    if (storageHook) {
                        await storageHook(buffer, key);
                    }

                    const result =
                        await originalStorage.save(buffer, key);

                    savedKeys.add(result.storageKey);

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

                if (scanHook) {
                    await scanHook(files);
                }
            }
        }
    }
);

const {
    createTicket,
    uploadTicketAttachments
} = await import('../src/services/ticket.service.js');

const {
    renewUploadLease
} = await import(
    '../src/services/attachment-upload-tracking.service.js'
);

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



function file(label) {
    return {
        originalname: `${label}.txt`,
        mimetype: 'text/plain',
        buffer: Buffer.from(`Reservation test ${label}`)
    };
}

async function snapshot() {
    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    return result.rows;
}

async function tracking(ticketId) {
    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        WHERE ticket_id = $1
        ORDER BY storage_key
    `, [ticketId]);

    return result.rows;
}

async function capacity(ticketId, expected) {
    const result = await pool.query(`
        SELECT
            attachment_count,
            (
                SELECT COUNT(*)::integer
                FROM attachments
                WHERE ticket_id = $1
            ) AS actual_count
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    assert.equal(result.rowCount, 1);
    assert.equal(result.rows[0].attachment_count, expected);
    assert.equal(result.rows[0].actual_count, expected);
}

async function expireReservation(uploadId, ticketId) {

    const result = await pool.query(`
        UPDATE attachment_upload_tracking
        SET created_at =
                clock_timestamp() - INTERVAL '10 minutes',
            lease_expires_at =
                clock_timestamp() - INTERVAL '1 minute'
        WHERE upload_id = $1
          AND ticket_id = $2
          AND status = 'pending'
        RETURNING storage_key
    `, [uploadId, ticketId]);

    return result.rowCount;
}

try {

    assert.equal(process.env.NODE_ENV, 'development');
    assert.equal(process.env.DB_NAME, 'niteops_v2');

    assert.ok(
        ['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    );

    assert.equal(
        process.env.ATTACHMENT_STORAGE_DRIVER || 'local',
        'local'
    );

    const database = await pool.query(
        'SELECT current_database() AS name'
    );

    assert.equal(database.rows[0].name, 'niteops_v2');

    pass('Local development environment verified');

    baseline = await snapshot();

    assert.equal(baseline.length, 71);

    assert.ok(baseline.every(row =>
        row.status === 'cleanup_pending' &&
        row.cleanup_successes === 1 &&
        row.consecutive_cleanup_failures === 0 &&
        row.recovery_token === null
    ));

    pass('Original recovery baseline verified');

    const admin = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);
    superAdminId = admin.rows[0].id;

    pass('Active Super Admin verified');

    const fixture = await createFixture('LEASE');

    const ticket = await makeTicket(
        fixture,
        'Reservation expiry acceptance'
    );

    pass('Isolated organization and ticket created');

    console.log('\n===== ESTABLISH CAPACITY BASELINE =====');

    for (let offset = 0; offset < 18; offset += 5) {

        const files = Array.from(
            { length: Math.min(5, 18 - offset) },
            (_, index) => file(`baseline-${offset + index}`)
        );

        await uploadTicketAttachments(
            fixture.adminId,
            ticket.id,
            files
        );
    }

    await capacity(ticket.id, 18);

    pass('18 committed attachments established');

    assert.equal((await tracking(ticket.id)).length, 0);

    pass('Successful uploads leave no reservation records');


    console.log('\n===== FAILURE ACCEPTANCE BASELINE =====');

    const committedBefore = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY storage_key
    `, [ticket.id]);

    assert.equal(committedBefore.rowCount, 18);

    const initialKeys = new Set(
        committedBefore.rows.map(row => row.storage_key)
    );

    pass('Existing attachment identities captured');

    async function verifyFailure(
        code,
        count,
        configure,
        expectedWrites = 0
    ) {

        const before = await tracking(ticket.id);

        const beforeKeys = new Set(
            before.map(row => row.storage_key)
        );

        const previousScans = scanCalls;
        const previousWrites = saveCalls;

        const files = Array.from(
            { length: count },
            (_, index) => file(`${code}-${index}`)
        );

        configure();

        try {

            await assert.rejects(
                () => uploadTicketAttachments(
                    fixture.adminId,
                    ticket.id,
                    files
                ),
                { code }
            );

        } finally {

            scanHook = null;
            storageHook = null;
        }

        pass(`${code}: expected failure propagated`);

        assert.equal(scanCalls - previousScans, 1);

        assert.equal(
            saveCalls - previousWrites,
            expectedWrites
        );

        pass(`${code}: scanner and storage operations verified`);

        await capacity(ticket.id, 18);

        pass(`${code}: no attachment metadata committed`);

        const failed = (await tracking(ticket.id))
            .filter(row => !beforeKeys.has(row.storage_key));

        assert.equal(failed.length, count);

        assert.equal(
            new Set(failed.map(row => row.upload_id)).size,
            1
        );

        assert.ok(failed.every(row =>
            row.status === 'cleanup_pending' &&
            row.last_error_code === code
        ));

        pass(`${code}: all failed reservations scheduled for cleanup`);

        for (const row of failed) {

            await assert.rejects(
                () => originalStorage.read(row.storage_key),
                { code: 'STORAGE_FILE_NOT_FOUND' }
            );
        }

        pass(`${code}: no failed physical files remain`);

        const retry = await uploadTicketAttachments(
            fixture.clientId,
            ticket.id,
            [file(`${code}-retry-one`), file(`${code}-retry-two`)]
        );

        assert.equal(retry.uploadedCount, 2);

        await capacity(ticket.id, 20);

        pass(`${code}: both released slots immediately reusable`);

        const removed = await pool.query(`
            DELETE FROM attachments
            WHERE ticket_id = $1
              AND id = ANY($2::uuid[])
            RETURNING storage_key
        `, [
            ticket.id,
            retry.attachments.map(item => item.id)
        ]);

        assert.equal(removed.rowCount, 2);

        for (const row of removed.rows) {

            assert.ok(!initialKeys.has(row.storage_key));

            await originalStorage.remove(row.storage_key);
        }

        await capacity(ticket.id, 18);

        pass(`${code}: retry fixtures removed without affecting baseline`);

        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);

        pass(`${code}: database connections released`);
    }

    function failure(code) {

        return Object.assign(
            new Error(`Controlled failure: ${code}`),
            { code }
        );
    }

    console.log('\n===== MALWARE DETECTION =====');

    await verifyFailure(
        'MALWARE_DETECTED',
        1,
        () => {

            scanHook = async () => {
                throw failure('MALWARE_DETECTED');
            };
        }
    );

    console.log('\n===== MULTI-FILE SCANNER FAILURE =====');

    await verifyFailure(
        'MALWARE_DETECTED',
        2,
        () => {

            scanHook = async files => {

                assert.equal(files.length, 2);

                throw failure('MALWARE_DETECTED');
            };
        }
    );

    console.log('\n===== SCANNER UNAVAILABLE =====');

    await verifyFailure(
        'SCANNER_UNAVAILABLE',
        2,
        () => {

            scanHook = async () => {
                throw failure('SCANNER_UNAVAILABLE');
            };
        }
    );

    console.log('\n===== SCANNER BUSY =====');

    await verifyFailure(
        'SCANNER_BUSY',
        2,
        () => {

            scanHook = async () => {
                throw failure('SCANNER_BUSY');
            };
        }
    );

    console.log('\n===== LICENSE EXPIRY DURING SCANNING =====');

    const licenseBefore = await pool.query(`
        SELECT expires_at
        FROM organization_licenses
        WHERE id = $1
    `, [fixture.licenseId]);

    const licenseTrackingBefore = await tracking(ticket.id);

    const licenseWritesBefore = saveCalls;

    scanHook = async () => {

        await pool.query(`
            UPDATE organization_licenses
            SET expires_at =
                clock_timestamp() - INTERVAL '1 hour'
            WHERE id = $1
        `, [fixture.licenseId]);
    };

    try {

        await assert.rejects(
            () => uploadTicketAttachments(
                fixture.adminId,
                ticket.id,
                [file('expired-license-one'),
                 file('expired-license-two')]
            ),
            { code: 'LICENSE_EXPIRED' }
        );

        pass('License expiry during scanning rejects entire batch');

        assert.equal(saveCalls, licenseWritesBefore);

        pass('Post-scan authorization prevents physical writes');

        await capacity(ticket.id, 18);

        pass('Expired license produces no attachment metadata');

        const previousKeys = new Set(
            licenseTrackingBefore.map(row => row.storage_key)
        );

        const licenseFailed = (await tracking(ticket.id))
            .filter(row => !previousKeys.has(row.storage_key));

        assert.equal(licenseFailed.length, 2);

        assert.ok(licenseFailed.every(row =>
            row.status === 'cleanup_pending' &&
            row.last_error_code === 'LICENSE_EXPIRED'
        ));

        pass('Expired license releases both reserved slots');

    } finally {

        scanHook = null;

        await pool.query(`
            UPDATE organization_licenses
            SET expires_at = $2
            WHERE id = $1
        `, [
            fixture.licenseId,
            licenseBefore.rows[0].expires_at
        ]);
    }

    const licenseRetry = await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('license-retry-one'), file('license-retry-two')]
    );

    assert.equal(licenseRetry.uploadedCount, 2);

    await capacity(ticket.id, 20);

    pass('Both slots reusable after license restoration');

    const licenseRemoved = await pool.query(`
        DELETE FROM attachments
        WHERE ticket_id = $1
          AND id = ANY($2::uuid[])
        RETURNING storage_key
    `, [
        ticket.id,
        licenseRetry.attachments.map(item => item.id)
    ]);

    assert.equal(licenseRemoved.rowCount, 2);

    for (const row of licenseRemoved.rows) {
        await originalStorage.remove(row.storage_key);
    }

    await capacity(ticket.id, 18);

    console.log('\n===== PARTIAL STORAGE FAILURE =====');

    let writeAttempt = 0;

    await verifyFailure(
        'EIO',
        2,
        () => {

            storageHook = async () => {

                writeAttempt++;

                if (writeAttempt === 2) {
                    throw failure('EIO');
                }
            };
        },
        2
    );

    assert.equal(writeAttempt, 2);

    pass('Second storage write failure rolls back entire batch');

    console.log('\n===== LEASE EXPIRY DURING STORAGE =====');

    const expiryTrackingBefore = await tracking(ticket.id);

    const expiryKeys = new Set(
        expiryTrackingBefore.map(row => row.storage_key)
    );

    const entered = gate();

    resume = gate();

    storageHook = async () => {

        entered.release();

        await resume.promise;
    };

    pending = uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('expired-storage-one'),
         file('expired-storage-two')]
    );

    pending.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pending.then(() => {
                throw new Error('Storage gate not reached');
            })
        ]),
        'Storage expiry entry'
    );

    pass('Upload paused during first physical write');

    const active = (await tracking(ticket.id))
        .filter(row => !expiryKeys.has(row.storage_key));

    assert.equal(active.length, 2);

    assert.ok(active.every(row =>
        row.status === 'pending'
    ));

    pass('Both storage reservations active before expiry');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('Paused storage holds no database connections');

    assert.equal(
        await expireReservation(
            active[0].upload_id,
            ticket.id
        ),
        2
    );

    assert.equal(
        await renewUploadLease(active[0].upload_id),
        0
    );

    pass('Expired storage reservation cannot renew ownership');

    storageHook = null;

    const replacement = await uploadTicketAttachments(
        fixture.clientId,
        ticket.id,
        [file('storage-replacement-one'),
         file('storage-replacement-two')]
    );

    assert.equal(replacement.uploadedCount, 2);

    await capacity(ticket.id, 20);

    pass('Expired storage capacity reused by replacement upload');

    const writesBeforeResume = saveCalls;

    resume.release();

    await assert.rejects(
        () => bounded(pending, 'Expired storage completion'),
        { code: 'UPLOAD_RESERVATION_INVALID' }
    );

    pending = null;

    pass('Expired uploader cannot commit attachment metadata');

    assert.equal(saveCalls, writesBeforeResume);

    pass('Expired uploader cannot start another storage write');

    const expired = (await tracking(ticket.id))
        .filter(row => row.upload_id === active[0].upload_id);

    assert.equal(expired.length, 2);

    assert.ok(expired.every(row =>
        row.status === 'cleanup_pending' &&
        row.last_error_code === 'UPLOAD_RESERVATION_INVALID'
    ));

    pass('Expired storage batch remains durably recoverable');

    for (const row of expired) {

        await assert.rejects(
            () => originalStorage.read(row.storage_key),
            { code: 'STORAGE_FILE_NOT_FOUND' }
        );
    }

    pass('Late physical write removed after ownership rejection');

    await capacity(ticket.id, 20);

    pass('Final capacity remains exactly 20');

    console.log('\n===== ORIGINAL ATTACHMENT INTEGRITY =====');

    const committedAfter = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY storage_key
    `, [ticket.id]);

    const originalAfter = committedAfter.rows.filter(
        row => initialKeys.has(row.storage_key)
    );

    assert.deepEqual(
        originalAfter,
        committedBefore.rows
    );

    pass('All 18 original attachment records unchanged');

    for (const row of originalAfter) {

        const stored = await originalStorage.read(
            row.storage_key,
            {
                sizeBytes: row.size_bytes,
                checksum: row.checksum_sha256
            }
        );

        assert.equal(stored.checksum, row.checksum_sha256);

        assert.equal(
            stored.sizeBytes,
            Number(row.size_bytes)
        );
    }

    pass('All original physical attachment checksums verified');

    const unrelated = (await snapshot()).filter(
        row => row.organization_id !== fixture.id
    );

    assert.deepEqual(unrelated, baseline);

    pass('Original 71 recovery records unchanged');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('All database connections released');

} catch (error) {

    console.error('TEST FAILED:', error);
    process.exitCode = 1;

} finally {

    resume?.release();

    if (pending) {
        await pending.catch(() => {});
    }

    scanHook = null;
    storageHook = null;

    try {

        for (const fixture of [...fixtures].reverse()) {

            const identity = await pool.query(`
                SELECT id
                FROM organizations
                WHERE id = $1 AND name = $2
            `, [fixture.id, fixture.name]);

            assert.equal(identity.rowCount, 1);

            const keys = await pool.query(`
                SELECT storage_key
                FROM attachments
                WHERE organization_id = $1

                UNION

                SELECT storage_key
                FROM attachment_upload_tracking
                WHERE organization_id = $1
            `, [fixture.id]);

            for (const row of keys.rows) {
                savedKeys.add(row.storage_key);
            }

            await cleanup(fixture);

            for (const row of keys.rows) {

                const committed = await pool.query(`
                    SELECT storage_key
                    FROM attachments
                    WHERE storage_key = $1
                `, [row.storage_key]);

                assert.equal(committed.rowCount, 0);

                await originalStorage.remove(row.storage_key);
            }

            await pool.query(`
                DELETE FROM attachment_upload_tracking
                WHERE organization_id = $1
            `, [fixture.id]);
        }

        for (const key of savedKeys) {

            await assert.rejects(
                () => originalStorage.read(key),
                { code: 'STORAGE_FILE_NOT_FOUND' }
            );
        }

        if (fixtures.length > 0) {

            pass('All fixture physical files verified absent');

            assert.deepEqual(await snapshot(), baseline);

            pass('Original recovery baseline preserved after cleanup');

            for (const fixture of fixtures) {

                const remaining = await pool.query(`
                    SELECT id
                    FROM organizations
                    WHERE id = $1
                `, [fixture.id]);

                assert.equal(remaining.rowCount, 0);
            }

            pass('All temporary organizations removed');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('Database pool released after cleanup');
        }

    } catch (error) {

        console.error('CLEANUP FAILED:', error);
        process.exitCode = 1;

    } finally {

        scannerMock.restore();
        storageMock.restore();

        await pool.end();
    }

    console.log('\n========================================');
    console.log(`ATTACHMENT FAILURE CAPACITY ACCEPTANCE: ${passed} PASSED`);
    console.log('========================================');
}
