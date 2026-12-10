import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';

import pool from '../src/config/database.js';

const suffix = randomUUID();
const fixtures = [];
const savedKeys = new Set();

let superAdminId;
let passed = 0;
let storageHook = null;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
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
                    savedKeys.add(key);

                    if (storageHook) {
                        return storageHook(buffer, key);
                    }

                    return originalStorage.save(buffer, key);
                },

                async remove(key) {
                    assert.equal(
                        pool.totalCount,
                        pool.idleCount,
                        'Database connection held during cleanup'
                    );

                    return originalStorage.remove(key);
                }
            })
        }
    }
);

const scannerMock = mock.module(
    '../src/services/malware-scanner.service.js',
    {
        namedExports: {
            async scanAttachmentBatch() {}
        }
    }
);

const {
    createTicket,
    uploadTicketAttachments
} = await import('../src/services/ticket.service.js');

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




function file(content = 'NiteOps lock verification') {
    return {
        originalname: 'lock-test.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from(content)
    };
}

function gate() {
    let release;

    const promise = new Promise(resolve => {
        release = resolve;
    });

    return { promise, release };
}

async function bounded(promise, label, ms = 8000) {
    let timer;

    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(label + ' timed out')),
                    ms
                );
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

async function records(ticketId) {
    const result = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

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

let entered;
let resume;
let pendingUpload;
let environmentVerified = false;
let recoveryBaseline = null;

// LOCK_PERFORMANCE_CLEANUP_V2
async function recoverySnapshot() {

    const result = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    return result.rows;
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

    const identity = await pool.query(
        'SELECT current_database() AS name'
    );

    assert.equal(
        identity.rows[0].name,
        'niteops_v2'
    );

    recoveryBaseline = await recoverySnapshot();

    assert.equal(recoveryBaseline.length, 71);

    assert.ok(
        recoveryBaseline.every(row =>
            row.status === 'cleanup_pending' &&
            row.cleanup_attempts === 1 &&
            row.cleanup_successes === 1 &&
            row.consecutive_cleanup_failures === 0 &&
            row.recovery_token === null
        )
    );

    environmentVerified = true;

    pass('Local development environment verified');

    pass('Original 71 recovery records captured');

    const admin = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);
    superAdminId = admin.rows[0].id;

    const fixture = await createFixture('LOCK');

    const ticket = await makeTicket(
        fixture,
        'Attachment lock performance verification'
    );

    pass('Isolated test organization and ticket created');

    await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('Existing attachment baseline')]
    );

    const baseline = await records(ticket.id);

    assert.equal(baseline.length, 1);

    pass('Existing attachment established');

    console.log('\n===== SLOW STORAGE VERIFICATION =====');

    entered = gate();
    resume = gate();

    storageHook = async (buffer, key) => {
        entered.release();

        await resume.promise;

        return originalStorage.save(buffer, key);
    };

    pendingUpload = uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('Delayed storage upload')]
    );

    pendingUpload.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pendingUpload.then(() => {
                throw new Error('Storage gate was not reached');
            })
        ]),
        'Storage entry'
    );

    pass('Upload paused inside physical storage');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('No database connections held during storage');

    const reserved = await tracking(ticket.id);

    assert.equal(reserved.length, 1);
    assert.equal(reserved[0].status, 'pending');

    assert.ok(
        new Date(reserved[0].lease_expires_at).getTime() >
        Date.now()
    );

    pass('Durable reservation exists before storage completion');

    assert.deepEqual(
        await records(ticket.id),
        baseline
    );

    pass('Unfinished upload has no attachment metadata');

    console.log('\n===== DATABASE LOCK VERIFICATION =====');

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const locked = await db.query(`
            SELECT id
            FROM tickets
            WHERE id = $1
            FOR UPDATE NOWAIT
        `, [ticket.id]);

        assert.equal(locked.rowCount, 1);

        pass('Ticket write lock available during storage');

        const license = await db.query(`
            SELECT id
            FROM organization_licenses
            WHERE id = $1
            FOR UPDATE NOWAIT
        `, [fixture.licenseId]);

        assert.equal(license.rowCount, 1);

        pass('License write lock available during storage');

        await db.query('ROLLBACK');

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }

    console.log('\n===== CONCURRENT DATABASE REQUESTS =====');

    const started = performance.now();

    const queries = await bounded(
        Promise.all(
            Array.from(
                { length: 50 },
                () => pool.query('SELECT 1 AS value')
            )
        ),
        'Concurrent database requests'
    );

    const elapsed = performance.now() - started;

    assert.equal(queries.length, 50);

    assert.ok(
        queries.every(
            result => result.rows[0].value === 1
        )
    );

    pass('50 database requests complete during paused storage');

    console.log(
        `50 database requests: ${elapsed.toFixed(2)} ms`
    );

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('Database pool remains available');

    resume.release();

    const completed = await bounded(
        pendingUpload,
        'Delayed upload completion'
    );

    pendingUpload = null;
    storageHook = null;

    assert.equal(completed.uploadedCount, 1);

    pass('Delayed upload completes successfully');

    assert.equal((await records(ticket.id)).length, 2);
    assert.equal((await tracking(ticket.id)).length, 0);

    pass('Successful upload reconciles tracking metadata');

    console.log('\n===== AUTHORIZATION DURING STORAGE =====');

    entered = gate();
    resume = gate();

    storageHook = async (buffer, key) => {
        entered.release();

        await resume.promise;

        return originalStorage.save(buffer, key);
    };

    pendingUpload = uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('License expiry verification')]
    );

    pendingUpload.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pendingUpload.then(() => {
                throw new Error('Storage gate was not reached');
            })
        ]),
        'Authorization storage entry'
    );

    await bounded(
        pool.query(`
            UPDATE organization_licenses
            SET expires_at =
                clock_timestamp() - INTERVAL '1 hour'
            WHERE id = $1
        `, [fixture.licenseId]),
        'License expiry update'
    );

    pass('License can expire during physical storage');

    resume.release();

    await assert.rejects(
        () => bounded(
            pendingUpload,
            'Expired upload completion'
        ),
        { code: 'LICENSE_EXPIRED' }
    );

    pendingUpload = null;
    storageHook = null;

    pass('Final authorization rejects expired license');

    assert.equal((await records(ticket.id)).length, 2);

    pass('Rejected upload creates no attachment metadata');

    const rejected = await tracking(ticket.id);

    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].status, 'cleanup_pending');
    assert.equal(rejected[0].last_error_code, 'LICENSE_EXPIRED');

    pass('Rejected upload retains durable recovery record');

    await assert.rejects(
        () => originalStorage.read(rejected[0].storage_key),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

    pass('Rejected upload physical file removed');

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at =
            clock_timestamp() + INTERVAL '365 days'
        WHERE id = $1
    `, [fixture.licenseId]);

    console.log('\n===== AMBIGUOUS STORAGE FAILURE =====');

    let ambiguousKey;

    storageHook = async (buffer, key) => {
        ambiguousKey = key;

        await originalStorage.save(buffer, key);

        throw Object.assign(
            new Error('Simulated lost storage acknowledgement'),
            { code: 'ETIMEDOUT' }
        );
    };

    await assert.rejects(
        () => uploadTicketAttachments(
            fixture.adminId,
            ticket.id,
            [file('Ambiguous storage write')]
        ),
        { code: 'ETIMEDOUT' }
    );

    storageHook = null;

    pass('Ambiguous storage failure propagated');

    const recovery = await tracking(ticket.id);

    const ambiguous = recovery.find(
        row => row.storage_key === ambiguousKey
    );

    assert.ok(ambiguous);
    assert.equal(ambiguous.status, 'cleanup_pending');
    assert.equal(ambiguous.last_error_code, 'ETIMEDOUT');

    pass('Ambiguous write retains exact reserved storage key');

    const orphan = await originalStorage.read(
        ambiguousKey
    );

    assert.deepEqual(
        orphan.buffer,
        file('Ambiguous storage write').buffer
    );

    pass('Unacknowledged physical write remains recoverable');

    assert.equal((await records(ticket.id)).length, 2);

    pass('Ambiguous write creates no committed metadata');

    console.log('\n===== EXISTING ATTACHMENT INTEGRITY =====');

    const existing = await originalStorage.read(
        baseline[0].storage_key,
        {
            sizeBytes: baseline[0].size_bytes,
            checksum: baseline[0].checksum_sha256
        }
    );

    assert.deepEqual(
        existing.buffer,
        file('Existing attachment baseline').buffer
    );

    pass('Existing attachment content remains intact');

    const retry = await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('Successful recovery upload')]
    );

    assert.equal(retry.uploadedCount, 1);

    pass('Valid retry succeeds after storage failure');

    const final = await pool.query(`
        SELECT attachment_count
        FROM tickets
        WHERE id = $1
    `, [ticket.id]);

    assert.equal(final.rows[0].attachment_count, 3);
    assert.equal((await records(ticket.id)).length, 3);

    pass('Final attachment counter remains consistent');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('All database connections released');

    assert.equal(passed, 27);

    console.log(
        'Main lock performance checks completed'
    );

} catch (error) {
    console.error('TEST FAILED:', error);
    process.exitCode = 1;

} finally {
    resume?.release();

    if (pendingUpload) {
        await pendingUpload.catch(() => {});
    }

    storageHook = null;

    scannerMock.restore();
    storageMock.restore();

    try {
        if (environmentVerified) {
            const baselineKeys = new Set(
                recoveryBaseline.map(
                    row => row.storage_key
                )
            );

            for (const fixture of [...fixtures].reverse()) {

                const identity = await pool.query(`
                    SELECT id
                    FROM public.organizations
                    WHERE id = $1
                      AND name = $2
                `, [fixture.id, fixture.name]);

                assert.equal(identity.rowCount, 1);

                const journal = await pool.query(`
                    SELECT *
                    FROM public.attachment_upload_tracking
                    WHERE organization_id = $1
                    ORDER BY storage_key
                `, [fixture.id]);

                const metadata = await pool.query(`
                    SELECT storage_key
                    FROM public.attachments
                    WHERE organization_id = $1
                `, [fixture.id]);

                const keys = new Set([
                    ...journal.rows.map(
                        row => row.storage_key
                    ),
                    ...metadata.rows.map(
                        row => row.storage_key
                    )
                ]);

                for (const key of keys) {

                    assert.ok(
                        !baselineKeys.has(key),
                        'Fixture overlaps original recovery baseline'
                    );

                    assert.ok(
                        savedKeys.has(key) ||
                        journal.rows.some(
                            row => row.storage_key === key
                        ),
                        'Unrecognized fixture storage key'
                    );

                    const foreign = await pool.query(`
                        SELECT storage_key
                        FROM public.attachments
                        WHERE storage_key = $1
                          AND organization_id <> $2
                    `, [key, fixture.id]);

                    assert.equal(foreign.rowCount, 0);
                }

                for (const row of journal.rows) {

                    assert.equal(
                        row.status,
                        'cleanup_pending'
                    );

                    assert.equal(
                        row.recovery_token,
                        null
                    );
                }

                await cleanup(fixture);

                for (const key of keys) {

                    const committed = await pool.query(`
                        SELECT storage_key
                        FROM public.attachments
                        WHERE storage_key = $1
                    `, [key]);

                    assert.equal(committed.rowCount, 0);

                    await originalStorage.remove(key);

                    await assert.rejects(
                        () => originalStorage.read(key),
                        { code: 'STORAGE_FILE_NOT_FOUND' }
                    );
                }

                for (const row of journal.rows) {

                    const deleted = await pool.query(`
                        DELETE FROM public.attachment_upload_tracking
                        WHERE storage_key = $1
                          AND upload_id = $2
                          AND organization_id = $3
                          AND checksum_sha256 = $4
                          AND status = 'cleanup_pending'
                          AND recovery_token IS NULL
                          AND NOT EXISTS (
                              SELECT 1
                              FROM public.attachments
                              WHERE storage_key = $1
                          )
                    `, [
                        row.storage_key,
                        row.upload_id,
                        fixture.id,
                        row.checksum_sha256
                    ]);

                    assert.equal(deleted.rowCount, 1);
                }

                const remaining = await pool.query(`
                    SELECT storage_key
                    FROM public.attachment_upload_tracking
                    WHERE organization_id = $1
                `, [fixture.id]);

                assert.equal(remaining.rowCount, 0);
            }

            for (const key of savedKeys) {

                assert.ok(!baselineKeys.has(key));

                await assert.rejects(
                    () => originalStorage.read(key),
                    { code: 'STORAGE_FILE_NOT_FOUND' }
                );
            }

            pass('Temporary fixtures, recovery records and physical files cleaned');

            assert.deepEqual(
                await recoverySnapshot(),
                recoveryBaseline
            );

            pass('Original 71 recovery records exactly preserved');

            const conflicts = await pool.query(`
                SELECT COUNT(*)::integer AS count
                FROM public.attachment_upload_tracking t
                JOIN public.attachments a
                  ON a.storage_key = t.storage_key
            `);

            assert.equal(conflicts.rows[0].count, 0);

            pass('No committed attachment conflicts');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('All database connections released after cleanup');

            if (!process.exitCode) {

                assert.equal(passed, 31);

                console.log(
                    '\n===================================='
                );

                console.log(
                    'LOCK PERFORMANCE V2: 31/31 PASSED'
                );

                console.log('FAILED: 0');

                console.log(
                    '===================================='
                );
            }
        }

    } catch (error) {
        console.error('CLEANUP FAILED:', error);
        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}
