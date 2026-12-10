import assert from 'node:assert/strict';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import { spawn } from 'node:child_process';

import {
    setTimeout as sleep
} from 'node:timers/promises';

import pool from '../src/config/database.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

import {
    claimAttachmentRecovery,
    verifyRecoveryOwnership,
    cleanupClaimedAttachment
} from '../src/services/attachment-recovery.service.js';

// RECOVERY_CRASH_ISOLATION_V2

async function runIsolatedCrashTest() {

let passed = 0;
let child = null;
let childExit = null;
let fixtureCreated = false;

const storageKey = randomUUID();
const uploadId = randomUUID();

const buffer = Buffer.from(
    'NiteOps interrupted recovery worker fixture'
);

const checksum = createHash('sha256')
    .update(buffer)
    .digest('hex');

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function getFixture() {

    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        WHERE storage_key = $1
          AND upload_id = $2
    `, [storageKey, uploadId]);

    assert.equal(result.rowCount, 1);

    return result.rows[0];
}

async function claimFixture() {

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const records = await claimAttachmentRecovery(
            { limit: 1 },
            db
        );

        assert.equal(records.length, 1);

        assert.equal(
            records[0].storage_key,
            storageKey
        );

        await db.query('COMMIT');

        return records[0];

    } catch (error) {

        await db.query('ROLLBACK');

        throw error;

    } finally {

        db.release();
    }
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

    const schema = process.env.TEST_RECOVERY_SCHEMA;

    assert.match(
        schema,
        /^recovery_test_[0-9a-f]{32}$/
    );

    const resolution = await pool.query(`
        SELECT
            n.nspname AS schema_name,
            c.relname AS table_name
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n
            ON n.oid = c.relnamespace
        WHERE c.oid IN (
            to_regclass('attachment_upload_tracking'),
            to_regclass('attachments')
        )
    `);

    assert.equal(resolution.rowCount, 2);

    assert.ok(
        resolution.rows.every(
            row => row.schema_name === schema
        )
    );

    const isolated = await pool.query(
        'SELECT COUNT(*)::integer AS count FROM attachment_upload_tracking'
    );

    assert.equal(isolated.rows[0].count, 0);

    pass('Parent recovery pool resolves exclusively to isolated tables');

    const baseline = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    pass('Original 71 recovery records verified');

    const collision = await pool.query(`
        SELECT storage_key
        FROM public.attachments
        WHERE storage_key = $1

        UNION ALL

        SELECT storage_key
        FROM public.attachment_upload_tracking
        WHERE storage_key = $1
    `, [storageKey]);

    assert.equal(collision.rowCount, 0);

    await assert.rejects(
        () => attachmentStorage.read(storageKey),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

    pass('Isolated fixture storage key verified unused');

    await pool.query(`
        INSERT INTO attachment_upload_tracking (
            storage_key,
            upload_id,
            organization_id,
            ticket_id,
            uploaded_by,
            size_bytes,
            checksum_sha256,
            status,
            created_at,
            lease_expires_at,
            cleanup_attempts
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            'pending',

            clock_timestamp() - INTERVAL '2 hours',

            clock_timestamp() - INTERVAL '5 minutes',

            0
        )
    `, [
        storageKey,
        uploadId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        buffer.length,
        checksum
    ]);

    fixtureCreated = true;

    pass('Isolated expired upload reservation created');

    await attachmentStorage.save(
        buffer,
        storageKey
    );

    assert.deepEqual(
        (await attachmentStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Physical abandoned attachment established');

    console.log('\n===== CHILD WORKER COMMITTED CLAIM =====');

    const bootstrap = `
        import assert from 'node:assert/strict';

        import pool from './src/config/database.js';

        import {
            claimAttachmentRecovery
        } from './src/services/attachment-recovery.service.js';

        const db = await pool.connect();

        try {

            const resolution = await db.query(
                "SELECT current_schema() AS name"
            );

            assert.equal(
                resolution.rows[0].name,
                process.env.TEST_RECOVERY_SCHEMA
            );

            await db.query('BEGIN');

            const records =
                await claimAttachmentRecovery(
                    { limit: 1 },
                    db
                );

            assert.equal(records.length, 1);

            assert.equal(
                records[0].storage_key,
                process.env.TEST_RECOVERY_KEY
            );

            await db.query('COMMIT');

            process.send({
                type: 'CLAIM_COMMITTED',
                record: records[0]
            });

        } catch (error) {

            await db.query('ROLLBACK');

            throw error;

        } finally {

            db.release();
        }

        // Keep the worker alive without performing cleanup.
        setInterval(() => {}, 1000);
    `;

    child = spawn(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            bootstrap
        ],
        {
            cwd: process.cwd(),

            env: {
                ...process.env,
                TEST_RECOVERY_KEY: storageKey,
                PGOPTIONS:
                    `-c search_path=${schema},pg_catalog`
            },

            stdio: [
                'ignore',
                'pipe',
                'pipe',
                'ipc'
            ]
        }
    );

    let output = '';
    let committed = null;
    let spawnError = null;
    let exited = false;

    child.stdout.on('data', chunk => {
        output += chunk.toString();
    });

    child.stderr.on('data', chunk => {
        output += chunk.toString();
    });

    child.on('message', message => {

        if (message.type === 'CLAIM_COMMITTED') {
            committed = message.record;
        }
    });

    child.once('error', error => {
        spawnError = error;
    });

    childExit = new Promise(resolve => {

        child.once('close', (code, signal) => {

            exited = true;

            resolve({ code, signal });
        });
    });

    const deadline = Date.now() + 15000;

    while (!committed) {

        if (spawnError) throw spawnError;

        if (exited || Date.now() >= deadline) {

            throw new Error(
                'Child claim failed: ' + output
            );
        }

        await sleep(25);
    }

    assert.equal(
        committed.storage_key,
        storageKey
    );

    pass('Independent child worker claims isolated attachment');

    const beforeCrash = await getFixture();

    assert.equal(beforeCrash.status, 'cleaning');

    assert.equal(
        beforeCrash.recovery_token,
        committed.recovery_token
    );

    pass('Child ownership committed and visible externally');

    assert.equal(
        beforeCrash.cleanup_attempts,
        1
    );

    pass('Committed cleanup attempt recorded');

    assert.ok(
        await verifyRecoveryOwnership(
            storageKey,
            committed.recovery_token
        )
    );

    pass('Committed worker ownership is valid');

    console.log('\n===== ABRUPT WORKER TERMINATION =====');

    assert.equal(child.kill('SIGKILL'), true);

    const termination = await childExit;

    child = null;

    assert.ok(
        termination.signal !== null ||
        termination.code !== 0
    );

    pass('Child worker terminated abruptly');

    assert.deepEqual(
        await getFixture(),
        beforeCrash
    );

    pass('Committed recovery state survives worker termination');

    assert.deepEqual(
        (await attachmentStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Physical attachment survives interrupted cleanup');

    const observer = await pool.connect();

    try {

        await observer.query('BEGIN');

        const otherClaims =
            await claimAttachmentRecovery(
                { limit: 50 },
                observer
            );

        assert.ok(
            otherClaims.every(
                row => row.storage_key !== storageKey
            )
        );

        pass('Interrupted worker ownership protected until lease expiry');

    } finally {

        try {

            await observer.query('ROLLBACK');

        } finally {

            observer.release();
        }
    }

    console.log('\n===== EXPIRED OWNERSHIP RECOVERY =====');

    const expired = await pool.query(`
        UPDATE attachment_upload_tracking

        SET recovery_started_at =
                clock_timestamp() - INTERVAL '3 minutes',

            recovery_lease_expires_at =
                clock_timestamp() - INTERVAL '1 minute'

        WHERE storage_key = $1
          AND upload_id = $2
          AND recovery_token = $3
          AND status = 'cleaning'

        RETURNING storage_key
    `, [
        storageKey,
        uploadId,
        committed.recovery_token
    ]);

    assert.equal(expired.rowCount, 1);

    pass('Interrupted worker lease expiration simulated');

    assert.equal(
        await verifyRecoveryOwnership(
            storageKey,
            committed.recovery_token
        ),
        null
    );

    pass('Expired ownership rejected');

    const replacement = await claimFixture();

    assert.equal(
        replacement.storage_key,
        storageKey
    );

    pass('Replacement worker reclaims interrupted attachment');

    assert.notEqual(
        replacement.recovery_token,
        committed.recovery_token
    );

    pass('Replacement worker receives unique ownership token');

    assert.equal(
        replacement.cleanup_attempts,
        2
    );

    pass('Reclaimed cleanup attempt persisted');

    const stale = await cleanupClaimedAttachment(
        storageKey,
        committed.recovery_token
    );

    assert.equal(
        stale.status,
        'ownership_lost'
    );

    pass('Previous worker cannot perform physical cleanup');

    assert.deepEqual(
        (await attachmentStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Stale worker cannot remove physical attachment');

    console.log('\n===== REPLACEMENT WORKER CLEANUP =====');

    const recovered = await cleanupClaimedAttachment(
        storageKey,
        replacement.recovery_token
    );

    assert.equal(
        recovered.status,
        'recheck_scheduled'
    );

    pass('Replacement worker successfully completes cleanup');

    assert.equal(recovered.removed, true);

    pass('Physical attachment deletion confirmed');

    await assert.rejects(
        () => attachmentStorage.read(storageKey),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

    pass('Physical attachment absence verified');

    const finalState = await getFixture();

    assert.equal(
        finalState.status,
        'cleanup_pending'
    );

    assert.equal(finalState.recovery_token, null);

    assert.equal(
        finalState.recovery_lease_expires_at,
        null
    );

    pass('Recovery ownership released after cleanup');

    assert.equal(finalState.cleanup_attempts, 2);
    assert.equal(finalState.cleanup_successes, 1);

    pass('Crash recovery attempt and success counters consistent');

    assert.equal(
        finalState.consecutive_cleanup_failures,
        0
    );

    pass('No false storage failure recorded');

    assert.ok(finalState.first_cleanup_at);
    assert.ok(finalState.last_cleanup_at);

    assert.ok(
        finalState.next_cleanup_at >
        finalState.last_cleanup_at
    );

    pass('Durable reconciliation schedule retained');

    console.log('\n===== BASELINE PROTECTION =====');

    const preserved = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.deepEqual(
        preserved.rows,
        baseline.rows
    );

    pass('All original 71 recovery records exactly unchanged');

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

    pass('All parent database connections released');

    assert.equal(passed, 31);

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        if (child) {

            child.kill('SIGKILL');

            await childExit;
        }

        if (fixtureCreated) {

            const fixture = await getFixture();

            assert.equal(
                fixture.checksum_sha256,
                checksum
            );

            const committed = await pool.query(`
                SELECT storage_key
                FROM public.attachments
                WHERE storage_key = $1

                UNION ALL

                SELECT storage_key
                FROM attachments
                WHERE storage_key = $1
            `, [storageKey]);

            assert.equal(committed.rowCount, 0);

            await attachmentStorage.remove(storageKey);

            await assert.rejects(
                () => attachmentStorage.read(storageKey),
                { code: 'STORAGE_FILE_NOT_FOUND' }
            );

            const removed = await pool.query(`
                DELETE FROM attachment_upload_tracking
                WHERE storage_key = $1
                  AND upload_id = $2
                  AND checksum_sha256 = $3
            `, [
                storageKey,
                uploadId,
                checksum
            ]);

            assert.equal(removed.rowCount, 1);

            const remaining = await pool.query(
                'SELECT COUNT(*)::integer AS count FROM attachment_upload_tracking'
            );

            assert.equal(remaining.rows[0].count, 0);

            pass('Physical fixture and isolated recovery record safely removed');
        }

    } catch (error) {

        console.error('FIXTURE CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}

if (!process.exitCode) {

    assert.equal(passed, 32);

    console.log(
        `\nCOMMITTED CRASH RECOVERY V2: ${passed}/32 PASSED`
    );
}

}


// Shared-schema launcher.
// The production database configuration remains unchanged.

async function launchIsolatedCrashTest() {

    let schemaCreated = false;
    let baseline = null;
    let completed = false;
    let isolationChecks = 0;

    const schema = 'recovery_test_' +
        randomUUID().replaceAll('-', '');

    function check(message) {

        console.log(
            'ISOLATION PASS ' +
            (++isolationChecks) +
            ': ' + message
        );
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

        baseline = await pool.query(
            'SELECT * FROM public.attachment_upload_tracking ORDER BY storage_key'
        );

        assert.equal(baseline.rowCount, 71);

        const leftover = await pool.query(
            "SELECT nspname FROM pg_namespace WHERE nspname ~ '^recovery_test_[0-9a-f]{32}$'"
        );

        assert.equal(leftover.rowCount, 0);

        check('Original baseline captured and no leftover schemas detected');

        await pool.query(
            `CREATE SCHEMA "${schema}"`
        );

        schemaCreated = true;

        await pool.query(`
            CREATE TABLE "${schema}".attachment_upload_tracking (
                LIKE public.attachment_upload_tracking
                INCLUDING ALL
            )
        `);

        await pool.query(`
            CREATE TABLE "${schema}".attachments (
                storage_key VARCHAR PRIMARY KEY
            )
        `);

        check('Shared isolated recovery schema established');

        const result = await new Promise((resolve, reject) => {

            let output = '';

            const runner = spawn(
                process.execPath,
                ['tests/attachment-recovery-crash.js'],
                {
                    cwd: process.cwd(),

                    env: {
                        ...process.env,
                        TEST_CRASH_ISOLATED_RUN: '1',
                        TEST_RECOVERY_SCHEMA: schema,
                        PGOPTIONS:
                            `-c search_path=${schema},pg_catalog`
                    },

                    stdio: ['ignore', 'pipe', 'pipe']
                }
            );

            runner.stdout.on('data', chunk => {

                output += chunk.toString();
                process.stdout.write(chunk);
            });

            runner.stderr.on('data', chunk => {

                process.stderr.write(chunk);
            });

            runner.once('error', reject);

            runner.once('close', code => {

                resolve({ code, output });
            });
        });

        assert.equal(result.code, 0);

        assert.ok(
            result.output.includes(
                'COMMITTED CRASH RECOVERY V2: 32/32 PASSED'
            )
        );

        check('Isolated actual crash recovery completed');

        const remaining = await pool.query(
            `SELECT COUNT(*)::integer AS count
              FROM "${schema}".attachment_upload_tracking`
        );

        assert.equal(remaining.rows[0].count, 0);

        await pool.query(
            `DROP SCHEMA "${schema}" CASCADE`
        );

        schemaCreated = false;

        const removed = await pool.query(
            'SELECT nspname FROM pg_namespace WHERE nspname = $1',
            [schema]
        );

        assert.equal(removed.rowCount, 0);

        check('Isolated recovery schema fully removed');

        const final = await pool.query(
            'SELECT * FROM public.attachment_upload_tracking ORDER BY storage_key'
        );

        assert.deepEqual(
            final.rows,
            baseline.rows
        );

        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);

        check('Original 71 records preserved and connections released');

        assert.equal(isolationChecks, 5);

        completed = true;

    } catch (error) {

        console.error(
            'ISOLATION VERIFICATION FAILED:',
            error
        );

        process.exitCode = 1;

    } finally {

        if (schemaCreated) {

            // Preserve failed fixtures for investigation.
            // Never discard recovery tracking blindly.

            console.error(
                'Isolated schema retained for inspection:',
                schema
            );
        }

        await pool.end();
    }

    if (completed && !process.exitCode) {

        console.log('\n====================================');

        console.log(
            'ACTUAL CRASH RECOVERY V2: 37/37 PASSED'
        );

        console.log('FAILED: 0');

        console.log('====================================');
    }
}

if (process.env.TEST_CRASH_ISOLATED_RUN === '1') {

    await runIsolatedCrashTest();

} else {

    await launchIsolatedCrashTest();
}
