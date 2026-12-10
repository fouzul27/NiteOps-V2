import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import {
    setTimeout as sleep
} from 'node:timers/promises';

import pool from '../src/config/database.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

import {
    createAttachmentRecoveryWorker
} from '../src/workers/attachment-recovery.worker.js';

// AUTOMATIC_RECOVERY_ISOLATION_V2

async function runIsolatedAcceptanceTest() {

let passed = 0;
let publicBaseline = null;

const syntheticFixtures = [];
let worker = null;
let fixtureCreated = false;

const summaries = [];
const workerErrors = [];

const storageKey = randomUUID();
const uploadId = randomUUID();

const buffer = Buffer.from(
    'NiteOps automatic recovery acceptance fixture'
);

const checksum = createHash('sha256')
    .update(buffer)
    .digest('hex');

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function getRecords() {

    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    return result.rows;
}

async function assertAbsent(key) {

    await assert.rejects(
        () => attachmentStorage.read(key),
        { code: 'STORAGE_FILE_NOT_FOUND' }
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
        SELECT n.nspname AS schema_name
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

    assert.equal((await getRecords()).length, 0);

    pass('Automatic worker pool resolves exclusively to isolated tables');

    publicBaseline = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(publicBaseline.rowCount, 71);

    pass('Original public recovery baseline captured');

    console.log('\\n===== SYNTHETIC RECOVERY WORKLOAD =====');

    for (let index = 0; index < 71; index++) {

        const fixture = {
            storageKey: randomUUID(),
            uploadId: randomUUID()
        };

        const collision = await pool.query(`
            SELECT storage_key
            FROM public.attachments
            WHERE storage_key = $1

            UNION ALL

            SELECT storage_key
            FROM public.attachment_upload_tracking
            WHERE storage_key = $1

            UNION ALL

            SELECT storage_key
            FROM attachment_upload_tracking
            WHERE storage_key = $1
        `, [fixture.storageKey]);

        assert.equal(collision.rowCount, 0);

        await assertAbsent(fixture.storageKey);

        const status = index < 3
            ? 'pending'
            : 'cleanup_pending';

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
                next_cleanup_at,
                cleanup_attempts
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8::varchar,
                clock_timestamp() - INTERVAL '2 hours',
                clock_timestamp() - INTERVAL '1 hour',
                CASE
                    WHEN $8::varchar = 'cleanup_pending'
                    THEN clock_timestamp() - INTERVAL '30 minutes'
                    ELSE NULL
                END,
                0
            )
        `, [
            fixture.storageKey,
            fixture.uploadId,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            buffer.length,
            checksum,
            status
        ]);

        syntheticFixtures.push(fixture);
    }

    assert.equal(syntheticFixtures.length, 71);

    pass('Seventy-one independent synthetic recovery records established');

    const baseline = await getRecords();

    assert.equal(baseline.length, 71);

    pass('All 71 synthetic recovery records verified');

    assert.equal(
        baseline.filter(row => row.status === 'pending').length,
        3
    );

    assert.equal(
        baseline.filter(
            row => row.status === 'cleanup_pending'
        ).length,
        68
    );

    pass('Synthetic recovery statuses verified');

    assert.ok(
        baseline.every(row =>
            row.recovery_token === null &&
            row.recovery_started_at === null &&
            row.recovery_lease_expires_at === null &&
            row.cleanup_successes === 0 &&
            row.consecutive_cleanup_failures === 0
        )
    );

    pass('Synthetic ownership and cleanup counters verified');

    const eligible = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachment_upload_tracking t
        WHERE (
            (
                t.status = 'pending'
                AND t.lease_expires_at <= clock_timestamp()
            )
            OR
            (
                t.status = 'cleanup_pending'
                AND t.lease_expires_at <= clock_timestamp()
                AND t.next_cleanup_at <= clock_timestamp()
            )
        )
        AND NOT EXISTS (
            SELECT 1
            FROM attachments a
            WHERE a.storage_key = t.storage_key
        )
    `);

    assert.equal(eligible.rows[0].count, 71);

    pass('All synthetic recovery records eligible');

    const attachments = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachments
    `);

    assert.equal(attachments.rows[0].count, 0);

    pass('No committed attachment metadata present');

    for (const row of baseline) {
        await assertAbsent(row.storage_key);
    }

    pass('All synthetic tracked physical files absent');

    console.log('\n===== PHYSICAL ACCEPTANCE FIXTURE =====');

    const collision = await pool.query(`
        SELECT storage_key
        FROM attachments
        WHERE storage_key = $1

        UNION ALL

        SELECT storage_key
        FROM attachment_upload_tracking
        WHERE storage_key = $1

        UNION ALL

        SELECT storage_key
        FROM public.attachments
        WHERE storage_key = $1

        UNION ALL

        SELECT storage_key
        FROM public.attachment_upload_tracking
        WHERE storage_key = $1
    `, [storageKey]);

    assert.equal(collision.rowCount, 0);

    await assertAbsent(storageKey);

    pass('Acceptance fixture storage key verified unused');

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
            clock_timestamp() - INTERVAL '10 minutes',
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

    pass('Expired physical attachment reservation created');

    await attachmentStorage.save(
        buffer,
        storageKey
    );

    assert.deepEqual(
        (await attachmentStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Actual abandoned physical attachment established');

    const before = await getRecords();

    assert.equal(before.length, 72);

    pass('Total automatic recovery workload verified');

    console.log('\n===== AUTOMATIC BACKGROUND RECOVERY =====');

    worker = createAttachmentRecoveryWorker({

        logger: {

            log(...args) {

                console.log(...args);

                if (args[0] === '[Attachment Recovery]') {

                    summaries.push(
                        JSON.parse(args[1])
                    );
                }
            },

            error(...args) {

                workerErrors.push(args);

                console.error(...args);
            }
        }
    });

    const startedAt = performance.now();

    assert.equal(worker.start(1000), true);

    pass('Actual automatic background worker started');

    assert.equal(worker.start(1000), false);

    pass('Duplicate automatic worker startup prevented');

    const deadline = Date.now() + 60000;

    let recovered = false;

    while (Date.now() < deadline) {

        if (workerErrors.length > 0) {

            throw new Error(
                'Unexpected recovery worker error'
            );
        }

        const records = await getRecords();

        assert.equal(records.length, 72);

        if (
            records.every(row =>
                row.status === 'cleanup_pending' &&
                row.cleanup_successes === 1 &&
                row.recovery_token === null
            ) &&
            summaries.reduce(
                (sum, item) =>
                    sum + item.rechecksScheduled,
                0
            ) === 72
        ) {

            recovered = true;

            break;
        }

        await sleep(100);
    }

    assert.equal(
        recovered,
        true,
        'Automatic recovery did not finish within 60 seconds'
    );

    pass('All 72 records automatically reconciled');

    await worker.stop();

    pass('Automatic recovery worker stopped gracefully');

    console.log(
        'Automatic recovery duration:',
        (performance.now() - startedAt).toFixed(2),
        'ms'
    );

    console.log('\n===== WORKER CYCLE VERIFICATION =====');

    console.table(summaries);

    assert.equal(summaries.length, 4);

    pass('Four automatic recovery cycles completed');

    assert.deepEqual(
        summaries.map(item => item.claimed),
        [20, 20, 20, 12]
    );

    pass('Expected bounded workload distribution verified');

    assert.ok(
        summaries.every(item =>
            item.claimed <= 20 &&
            item.processed === item.claimed
        )
    );

    pass('All claimed records processed within cycle limits');

    assert.equal(
        summaries.reduce(
            (sum, item) => sum + item.claimed,
            0
        ),
        72
    );

    pass('Exactly 72 recovery claims processed');

    assert.equal(
        summaries.reduce(
            (sum, item) => sum + item.rechecksScheduled,
            0
        ),
        72
    );

    pass('All 72 durable reconciliation schedules established');

    assert.ok(
        summaries.every(item =>
            item.retriesScheduled === 0 &&
            item.unexpectedFailures === 0 &&
            item.ownershipLost === 0 &&
            item.cooldownActivated === false
        )
    );

    pass('No retries, unexpected failures or ownership losses');

    assert.equal(workerErrors.length, 0);

    pass('No background worker errors reported');

    console.log('\n===== DATABASE RECONCILIATION =====');

    const final = await getRecords();

    const previous = new Map(
        before.map(row => [row.storage_key, row])
    );

    assert.equal(final.length, 72);

    pass('All durable recovery records retained');

    assert.ok(
        final.every(row =>
            previous.has(row.storage_key)
        )
    );

    pass('Synthetic recovery identities preserved');

    assert.ok(
        final.every(row =>
            row.status === 'cleanup_pending'
        )
    );

    pass('All interrupted reservations successfully reconciled');

    assert.ok(
        final.every(row =>
            row.recovery_token === null &&
            row.recovery_started_at === null &&
            row.recovery_lease_expires_at === null
        )
    );

    pass('All recovery ownership released');

    assert.ok(
        final.every(row =>
            row.cleanup_attempts ===
                previous.get(row.storage_key).cleanup_attempts + 1
        )
    );

    pass('Exactly one additional cleanup attempt per record');

    assert.ok(
        final.every(row =>
            row.cleanup_successes === 1
        )
    );

    pass('Exactly one successful reconciliation per record');

    assert.ok(
        final.every(row =>
            row.consecutive_cleanup_failures === 0 &&
            row.last_cleanup_failure_at === null
        )
    );

    pass('No false cleanup failure recorded');

    assert.ok(
        final.every(row =>
            row.first_cleanup_at !== null &&
            row.last_cleanup_at !== null &&
            row.last_cleanup_at >= row.first_cleanup_at
        )
    );

    pass('All reconciliation timestamps recorded');

    assert.ok(
        final.every(row =>
            row.next_cleanup_at > row.last_cleanup_at
        )
    );

    pass('Future reconciliation schedules verified');

    assert.ok(
        final.every(row =>
            row.upload_id ===
                previous.get(row.storage_key).upload_id &&
            row.organization_id ===
                previous.get(row.storage_key).organization_id &&
            row.ticket_id ===
                previous.get(row.storage_key).ticket_id &&
            row.uploaded_by ===
                previous.get(row.storage_key).uploaded_by &&
            row.checksum_sha256 ===
                previous.get(row.storage_key).checksum_sha256 &&
            row.size_bytes ===
                previous.get(row.storage_key).size_bytes
        )
    );

    pass('Recovery record identity and integrity fields unchanged');

    console.log('\n===== PHYSICAL STORAGE VERIFICATION =====');

    await assertAbsent(storageKey);

    pass('Actual abandoned physical attachment removed');

    for (const row of final) {
        await assertAbsent(row.storage_key);
    }

    pass('All 72 tracked physical files verified absent');

    const conflicts = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachment_upload_tracking t
        JOIN attachments a
          ON a.storage_key = t.storage_key
    `);

    assert.equal(conflicts.rows[0].count, 0);

    pass('No committed attachment conflicts');

    const due = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachment_upload_tracking
        WHERE status = 'cleanup_pending'
          AND lease_expires_at <= clock_timestamp()
          AND next_cleanup_at <= clock_timestamp()
    `);

    assert.equal(due.rows[0].count, 0);

    pass('No immediately due recovery backlog remains');

    const stopped = await worker.runCycle();

    assert.equal(stopped.skipped, true);
    assert.equal(stopped.reason, 'WORKER_STOPPING');

    pass('Stopped worker rejects additional cycles');

    const stable = await getRecords();

    await sleep(1200);

    assert.deepEqual(
        await getRecords(),
        stable
    );

    pass('Recovery records remain stable after worker shutdown');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('All database connections released');

    assert.equal(passed, 42);

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        if (worker) {
            await worker.stop();
        }

        if (fixtureCreated) {

            const fixture = await pool.query(`
                SELECT *
                FROM attachment_upload_tracking
                WHERE storage_key = $1
                  AND upload_id = $2
            `, [storageKey, uploadId]);

            assert.equal(fixture.rowCount, 1);

            assert.equal(
                fixture.rows[0].checksum_sha256,
                checksum
            );

            const committed = await pool.query(`
                SELECT storage_key
                FROM attachments
                WHERE storage_key = $1

                UNION ALL

                SELECT storage_key
                FROM public.attachments
                WHERE storage_key = $1

                UNION ALL

                SELECT storage_key
                FROM public.attachment_upload_tracking
                WHERE storage_key = $1
            `, [storageKey]);

            assert.equal(committed.rowCount, 0);

            await attachmentStorage.remove(storageKey);

            await assertAbsent(storageKey);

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

            console.log(
                'Isolated acceptance fixture safely removed.'
            );
        }

        if (!process.exitCode) {

            assert.equal(fixtureCreated, true);

            await assertAbsent(storageKey);

            pass('Actual physical acceptance fixture safely removed');

            assert.equal(syntheticFixtures.length, 71);

            for (const fixture of syntheticFixtures) {

                await assertAbsent(fixture.storageKey);

                const committed = await pool.query(`
                    SELECT storage_key
                    FROM public.attachments
                    WHERE storage_key = $1

                    UNION ALL

                    SELECT storage_key
                    FROM public.attachment_upload_tracking
                    WHERE storage_key = $1

                    UNION ALL

                    SELECT storage_key
                    FROM attachments
                    WHERE storage_key = $1
                `, [fixture.storageKey]);

                assert.equal(committed.rowCount, 0);

                const removed = await pool.query(`
                    DELETE FROM attachment_upload_tracking
                    WHERE storage_key = $1
                      AND upload_id = $2
                      AND checksum_sha256 = $3
                `, [
                    fixture.storageKey,
                    fixture.uploadId,
                    checksum
                ]);

                assert.equal(removed.rowCount, 1);
            }

            pass('All 71 synthetic recovery fixtures safely removed');

            assert.equal((await getRecords()).length, 0);

            pass('No isolated recovery records remain');

            const finalPublic = await pool.query(`
                SELECT *
                FROM public.attachment_upload_tracking
                ORDER BY storage_key
            `);

            assert.deepEqual(
                finalPublic.rows,
                publicBaseline.rows
            );

            pass('Original 71 public recovery records exactly preserved');

            const publicConflicts = await pool.query(`
                SELECT COUNT(*)::integer AS count
                FROM public.attachment_upload_tracking t
                JOIN public.attachments a
                  ON a.storage_key = t.storage_key
            `);

            assert.equal(publicConflicts.rows[0].count, 0);

            pass('No public committed attachment conflicts');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('All database connections released after cleanup');

            assert.equal(passed, 48);
        }

    } catch (error) {

        console.error('FIXTURE CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}


if (!process.exitCode) {

    assert.equal(passed, 48);

    console.log(
        `\nAUTOMATIC RECOVERY ACCEPTANCE V2: ${passed}/48 PASSED`
    );
}

}

async function launchIsolatedAcceptanceTest() {

    let schemaCreated = false;
    let baseline = null;
    let isolationChecks = 0;
    let completed = false;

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
            let timedOut = false;

            const runner = spawn(
                process.execPath,
                ['tests/attachment-recovery-acceptance.js'],
                {
                    cwd: process.cwd(),

                    env: {
                        ...process.env,
                        TEST_ACCEPTANCE_ISOLATED_RUN: '1',
                        TEST_RECOVERY_SCHEMA: schema,
                        PGOPTIONS:
                            `-c search_path=${schema},pg_catalog`
                    },

                    stdio: ['ignore', 'pipe', 'pipe']
                }
            );

            const timer = setTimeout(() => {

                timedOut = true;
                runner.kill('SIGKILL');

            }, 120000);

            runner.stdout.on('data', chunk => {

                output += chunk.toString();
                process.stdout.write(chunk);
            });

            runner.stderr.on('data', chunk => {

                process.stderr.write(chunk);
            });

            runner.once('error', error => {

                clearTimeout(timer);
                reject(error);
            });

            runner.once('close', code => {

                clearTimeout(timer);

                resolve({
                    code,
                    output,
                    timedOut
                });
            });
        });

        assert.equal(
            result.timedOut,
            false,
            'Automatic recovery regression exceeded deadline'
        );

        assert.equal(result.code, 0);

        assert.ok(
            result.output.includes(
                'AUTOMATIC RECOVERY ACCEPTANCE V2: 48/48 PASSED'
            )
        );

        check('Isolated automatic recovery acceptance completed');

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

        assert.deepEqual(final.rows, baseline.rows);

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

        try {

            if (schemaCreated) {

                console.error(
                    'Isolated schema retained for inspection:',
                    schema
                );
            }

            if (baseline !== null) {

                const preserved = await pool.query(
                    'SELECT * FROM public.attachment_upload_tracking ORDER BY storage_key'
                );

                assert.deepEqual(
                    preserved.rows,
                    baseline.rows
                );
            }

        } catch (error) {

            console.error(
                'FINAL BASELINE VERIFICATION FAILED:',
                error
            );

            process.exitCode = 1;

        } finally {

            await pool.end();
        }
    }

    if (completed && !process.exitCode) {

        console.log('\n====================================');

        console.log(
            'AUTOMATIC RECOVERY ISOLATION V2: 53/53 PASSED'
        );

        console.log('FAILED: 0');

        console.log('====================================');
    }
}

if (process.env.TEST_ACCEPTANCE_ISOLATED_RUN === '1') {

    await runIsolatedAcceptanceTest();

} else {

    await launchIsolatedAcceptanceTest();
}
