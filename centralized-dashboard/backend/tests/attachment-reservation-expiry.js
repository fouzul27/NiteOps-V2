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

    console.log('\n===== ACTIVE MULTI-FILE RESERVATION =====');

    let entered = gate();
    resume = gate();

    scanHook = async () => {
        entered.release();
        await resume.promise;
    };

    pending = uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('reserved-one'), file('reserved-two')]
    );

    pending.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pending.then(() => {
                throw new Error('Scanner gate not reached');
            })
        ]),
        'Scanner entry'
    );

    pass('Two-file upload paused inside scanner');

    const active = await tracking(ticket.id);

    assert.equal(active.length, 2);

    assert.ok(active.every(row =>
        row.status === 'pending' &&
        row.upload_id === active[0].upload_id
    ));

    pass('Two files consume two durable reservation slots');

    const uploadId = active[0].upload_id;

    await capacity(ticket.id, 18);

    pass('Pending reservation creates no committed metadata');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('No database connections held during paused scanning');

    const scansBefore = scanCalls;
    const savesBefore = saveCalls;

    await assert.rejects(
        () => uploadTicketAttachments(
            fixture.clientId,
            ticket.id,
            [file('blocked-by-active-reservation')]
        ),
        { code: 'ATTACHMENT_LIMIT_REACHED' }
    );

    pass('Active reservation prevents excess uploads');

    assert.equal(scanCalls, scansBefore);
    assert.equal(saveCalls, savesBefore);

    pass('Capacity rejection performs no scanner or storage I/O');

    assert.deepEqual(await tracking(ticket.id), active);

    pass('Rejected request creates no tracking records');

    assert.equal(await renewUploadLease(uploadId), 2);

    pass('Both active reservation leases can be renewed');

    console.log('\n===== EXPIRED RESERVATION =====');

    assert.equal(
        await expireReservation(uploadId, ticket.id),
        2
    );

    pass('Both reservation leases expired under controlled conditions');

    assert.equal(await renewUploadLease(uploadId), 0);

    pass('Expired reservation cannot renew its lease');

    scanHook = null;

    const replacement = await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('replacement-one')]
    );

    assert.equal(replacement.uploadedCount, 1);

    pass('Expired reservation no longer blocks capacity');

    await capacity(ticket.id, 19);

    pass('Replacement upload commits without capacity overflow');

    const writesBeforeResume = saveCalls;

    resume.release();

    await assert.rejects(
        () => bounded(pending, 'Expired scanner upload'),
        { code: 'ATTACHMENT_LIMIT_REACHED' }
    );

    pending = null;

    pass('Expired uploader cannot commit its original two-file batch');

    assert.equal(saveCalls, writesBeforeResume);

    pass('Expired scanner upload performs no physical writes');

    const expired = await tracking(ticket.id);

    assert.equal(expired.length, 2);

    assert.ok(expired.every(row =>
        row.status === 'cleanup_pending'
    ));

    pass('Expired upload remains durably tracked for cleanup');

    console.log('\n===== CLEANUP-PENDING CAPACITY =====');

    await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('cleanup-pending-replacement')]
    );

    await capacity(ticket.id, 20);

    pass('Cleanup-pending records do not consume capacity');

    console.log('\n===== CLEANING RESERVATION CAPACITY =====');

    const removed = await pool.query(`
        DELETE FROM attachments
        WHERE ticket_id = $1
          AND original_filename =
              'cleanup-pending-replacement.txt'
        RETURNING storage_key
    `, [ticket.id]);

    assert.equal(removed.rowCount, 1);

    await originalStorage.remove(
        removed.rows[0].storage_key
    );

    await capacity(ticket.id, 19);

    const cleaning = await pool.query(`
        UPDATE attachment_upload_tracking
        SET status = 'cleaning',
            recovery_token = gen_random_uuid(),
            recovery_started_at = clock_timestamp(),
            recovery_lease_expires_at =
                clock_timestamp() + INTERVAL '2 minutes',
            cleanup_attempts = cleanup_attempts + 1
        WHERE upload_id = $1
          AND ticket_id = $2
          AND status = 'cleanup_pending'
        RETURNING storage_key
    `, [uploadId, ticket.id]);

    assert.equal(cleaning.rowCount, 2);

    pass('Fixture reservations assigned simulated recovery ownership');

    await uploadTicketAttachments(
        fixture.adminId,
        ticket.id,
        [file('cleaning-replacement')]
    );

    await capacity(ticket.id, 20);

    pass('Cleaning records do not consume attachment capacity');

    console.log('\n===== EXPIRED UPLOADER OWNERSHIP =====');

    const secondTicket = await makeTicket(
        fixture,
        'Expired uploader ownership verification'
    );

    entered = gate();
    resume = gate();

    scanHook = async () => {
        entered.release();
        await resume.promise;
    };

    pending = uploadTicketAttachments(
        fixture.adminId,
        secondTicket.id,
        [file('expired-owner')]
    );

    pending.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pending.then(() => {
                throw new Error('Scanner gate not reached');
            })
        ]),
        'Ownership scanner entry'
    );

    const ownerRows = await tracking(secondTicket.id);

    assert.equal(ownerRows.length, 1);

    assert.equal(
        await expireReservation(
            ownerRows[0].upload_id,
            secondTicket.id
        ),
        1
    );

    const ownerWrites = saveCalls;

    scanHook = null;
    resume.release();

    await assert.rejects(
        () => bounded(pending, 'Expired owner completion'),
        { code: 'UPLOAD_RESERVATION_INVALID' }
    );

    pending = null;

    pass('Expired ownership rejected even when capacity is available');

    assert.equal(saveCalls, ownerWrites);

    await capacity(secondTicket.id, 0);

    pass('Expired ownership produces no physical writes or metadata');

    console.log('\n===== SLOW STORAGE CAPACITY =====');

    const thirdTicket = await makeTicket(
        fixture,
        'Slow storage capacity verification'
    );

    for (let offset = 0; offset < 19; offset += 5) {

        await uploadTicketAttachments(
            fixture.adminId,
            thirdTicket.id,
            Array.from(
                { length: Math.min(5, 19 - offset) },
                (_, index) => file(`storage-${offset + index}`)
            )
        );
    }

    await capacity(thirdTicket.id, 19);

    entered = gate();
    resume = gate();

    storageHook = async () => {
        entered.release();
        await resume.promise;
    };

    pending = uploadTicketAttachments(
        fixture.adminId,
        thirdTicket.id,
        [file('slow-storage')]
    );

    pending.catch(() => {});

    await bounded(
        Promise.race([
            entered.promise,
            pending.then(() => {
                throw new Error('Storage gate not reached');
            })
        ]),
        'Slow storage entry'
    );

    pass('Final available slot reserved during slow storage');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('Slow storage holds no database connection');

    const slowScans = scanCalls;
    const slowWrites = saveCalls;

    await assert.rejects(
        () => uploadTicketAttachments(
            fixture.clientId,
            thirdTicket.id,
            [file('slow-storage-blocked')]
        ),
        { code: 'ATTACHMENT_LIMIT_REACHED' }
    );

    assert.equal(scanCalls, slowScans);
    assert.equal(saveCalls, slowWrites);

    pass('Slow storage reservation blocks excess requests before I/O');

    storageHook = null;
    resume.release();

    const completed = await bounded(
        pending,
        'Slow storage completion'
    );

    pending = null;

    assert.equal(completed.uploadedCount, 1);

    await capacity(thirdTicket.id, 20);

    pass('Slow storage upload completes within capacity');

    assert.equal((await tracking(thirdTicket.id)).length, 0);

    pass('Successful slow upload reconciles its reservation');

    const unrelated = (await snapshot()).filter(
        row => row.organization_id !== fixture.id
    );

    assert.deepEqual(unrelated, baseline);

    pass('Original 71 recovery records remain unchanged');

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
    console.log(`RESERVATION EXPIRY ACCEPTANCE: ${passed} PASSED`);
    console.log('========================================');
}
