import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import pool from '../src/config/database.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

import {
    claimAttachmentRecovery,
    cleanupClaimedAttachment,
    verifyRecoveryOwnership
} from '../src/services/attachment-recovery.service.js';

// PHYSICAL_RECOVERY_ISOLATION_V2

async function runIsolatedPhysicalTest() {

let passed = 0;

const fixtures = [];

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function getFixture(fixture) {

    const result = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        WHERE storage_key = $1
          AND upload_id = $2
    `, [
        fixture.storageKey,
        fixture.uploadId
    ]);

    assert.equal(result.rowCount, 1);

    return result.rows[0];
}

async function createFixture(label) {

    const buffer = Buffer.from(
        `NiteOps physical recovery fixture: ${label}`
    );

    const fixture = {
        storageKey: randomUUID(),
        uploadId: randomUUID(),
        buffer,
        checksum: createHash('sha256')
            .update(buffer)
            .digest('hex')
    };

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
    `, [fixture.storageKey]);

    assert.equal(collision.rowCount, 0);

    await assert.rejects(
        () => attachmentStorage.read(
            fixture.storageKey
        ),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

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
        fixture.storageKey,
        fixture.uploadId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        buffer.length,
        fixture.checksum
    ]);

    fixtures.push(fixture);

    await attachmentStorage.save(
        buffer,
        fixture.storageKey
    );

    assert.deepEqual(
        (
            await attachmentStorage.read(
                fixture.storageKey
            )
        ).buffer,
        buffer
    );

    return fixture;
}

async function guardedClaim(allowedKeys, limit) {

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        const records =
            await claimAttachmentRecovery(
                { limit },
                db
            );

        assert.equal(records.length, limit);

        assert.ok(
            records.every(row =>
                allowedKeys.includes(row.storage_key)
            )
        );

        await db.query('COMMIT');

        return records;

    } catch (error) {

        await db.query('ROLLBACK');

        throw error;

    } finally {

        db.release();
    }
}

async function assertAbsent(key) {

    await assert.rejects(
        () => attachmentStorage.read(key),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );
}

try {

    assert.equal(
        process.env.NODE_ENV,
        'development'
    );

    assert.equal(
        process.env.DB_NAME,
        'niteops_v2'
    );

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

    assert.equal(
        database.rows[0].name,
        'niteops_v2'
    );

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

    pass('Recovery pool resolves exclusively to isolated tables');

    const baseline = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    pass('Original 71 recovery records verified');

    console.log('\n===== ISOLATED FIXTURES =====');

    for (let index = 0; index < 4; index++) {

        await createFixture(`concurrent-${index}`);
    }

    assert.equal(fixtures.length, 4);

    pass('Four isolated physical attachments established');

    const keys = fixtures.map(
        fixture => fixture.storageKey
    );

    assert.equal(new Set(keys).size, 4);

    pass('All fixture storage keys unique');

    console.log('\n===== CONCURRENT COMMITTED CLAIMS =====');

    const claimResults = await Promise.allSettled([
        guardedClaim(keys, 2),
        guardedClaim(keys, 2)
    ]);

    for (const result of claimResults) {

        if (result.status === 'rejected') {
            throw result.reason;
        }
    }

    const claimsA = claimResults[0].value;
    const claimsB = claimResults[1].value;

    assert.equal(claimsA.length, 2);

    pass('Worker A commits two recovery claims');

    assert.equal(claimsB.length, 2);

    pass('Worker B commits two recovery claims');

    const claims = [
        ...claimsA,
        ...claimsB
    ];

    assert.equal(
        new Set(
            claims.map(row => row.storage_key)
        ).size,
        4
    );

    pass('Concurrent committed claims do not overlap');

    assert.equal(
        new Set(
            claims.map(row => row.recovery_token)
        ).size,
        4
    );

    pass('All committed recovery tokens unique');

    console.log('\n===== CONCURRENT PHYSICAL CLEANUP =====');

    const startedAt = performance.now();

    const cleanupResults = await Promise.allSettled(
        claims.map(row =>
            cleanupClaimedAttachment(
                row.storage_key,
                row.recovery_token
            )
        )
    );

    for (const result of cleanupResults) {

        if (result.status === 'rejected') {
            throw result.reason;
        }
    }

    console.log(
        'Concurrent cleanup duration:',
        (performance.now() - startedAt).toFixed(2),
        'ms'
    );

    const results = cleanupResults.map(
        result => result.value
    );

    assert.ok(
        results.every(
            result =>
                result.status === 'recheck_scheduled'
        )
    );

    pass('All four concurrent cleanups complete successfully');

    assert.ok(
        results.every(
            result => result.removed === true
        )
    );

    pass('All four physical deletions confirmed');

    for (const fixture of fixtures) {

        await assertAbsent(fixture.storageKey);
    }

    pass('All four physical attachments verified absent');

    for (const fixture of fixtures) {

        const row = await getFixture(fixture);

        assert.equal(row.status, 'cleanup_pending');
        assert.equal(row.recovery_token, null);
        assert.equal(row.recovery_lease_expires_at, null);
    }

    pass('All concurrent recovery ownership released');

    for (const fixture of fixtures) {

        const row = await getFixture(fixture);

        assert.equal(row.cleanup_attempts, 1);
        assert.equal(row.cleanup_successes, 1);
        assert.equal(row.consecutive_cleanup_failures, 0);
    }

    pass('Concurrent cleanup counters remain consistent');

    for (const fixture of fixtures) {

        const row = await getFixture(fixture);

        assert.ok(row.first_cleanup_at);
        assert.ok(row.last_cleanup_at);

        assert.ok(
            row.next_cleanup_at >
            row.last_cleanup_at
        );
    }

    pass('Durable reconciliation schedules retained');

    console.log('\n===== STALE WORKER PROTECTION =====');

    const staleResults = await Promise.all(
        claims.map(row =>
            cleanupClaimedAttachment(
                row.storage_key,
                row.recovery_token
            )
        )
    );

    assert.ok(
        staleResults.every(
            result =>
                result.status === 'ownership_lost'
        )
    );

    pass('All completed ownership tokens rejected');

    for (const fixture of fixtures) {

        const row = await getFixture(fixture);

        assert.equal(row.cleanup_attempts, 1);
        assert.equal(row.cleanup_successes, 1);
    }

    pass('Stale workers cannot modify cleanup counters');

    console.log('\n===== INTERRUPTED RECONCILIATION =====');

    const interrupted = await createFixture(
        'deleted-before-reconciliation'
    );

    pass('Interrupted reconciliation fixture established');

    const [initialClaim] = await guardedClaim(
        [interrupted.storageKey],
        1
    );

    pass('Interrupted cleanup ownership committed');

    const deletion = await attachmentStorage.remove(
        interrupted.storageKey
    );

    assert.equal(deletion.removed, true);

    pass('Physical deletion completed before reconciliation');

    await assertAbsent(interrupted.storageKey);

    pass('Interrupted attachment physically absent');

    const beforeExpiry = await getFixture(interrupted);

    assert.equal(beforeExpiry.status, 'cleaning');
    assert.equal(beforeExpiry.cleanup_attempts, 1);
    assert.equal(beforeExpiry.cleanup_successes, 0);

    assert.equal(
        beforeExpiry.recovery_token,
        initialClaim.recovery_token
    );

    pass('Unreconciled committed ownership remains durable');

    const expired = await pool.query(`
        UPDATE attachment_upload_tracking
        SET
            recovery_started_at =
                clock_timestamp() - INTERVAL '3 minutes',
            recovery_lease_expires_at =
                clock_timestamp() - INTERVAL '1 minute'
        WHERE storage_key = $1
          AND upload_id = $2
          AND recovery_token = $3
          AND status = 'cleaning'
    `, [
        interrupted.storageKey,
        interrupted.uploadId,
        initialClaim.recovery_token
    ]);

    assert.equal(expired.rowCount, 1);

    pass('Interrupted reconciliation lease expiration simulated');

    assert.equal(
        await verifyRecoveryOwnership(
            interrupted.storageKey,
            initialClaim.recovery_token
        ),
        null
    );

    pass('Expired reconciliation ownership rejected');

    const [replacement] = await guardedClaim(
        [interrupted.storageKey],
        1
    );

    assert.notEqual(
        replacement.recovery_token,
        initialClaim.recovery_token
    );

    pass('Replacement worker reclaims interrupted reconciliation');

    const stale = await cleanupClaimedAttachment(
        interrupted.storageKey,
        initialClaim.recovery_token
    );

    assert.equal(stale.status, 'ownership_lost');

    pass('Previous reconciliation worker rejected');

    const recovered = await cleanupClaimedAttachment(
        interrupted.storageKey,
        replacement.recovery_token
    );

    assert.equal(
        recovered.status,
        'recheck_scheduled'
    );

    pass('Replacement worker reconciles already absent file');

    assert.equal(recovered.removed, false);

    pass('Already absent file treated as idempotent success');

    await assertAbsent(interrupted.storageKey);

    pass('Physical absence remains verified');

    const finalState = await getFixture(interrupted);

    assert.equal(finalState.cleanup_attempts, 2);
    assert.equal(finalState.cleanup_successes, 1);

    pass('Interrupted reconciliation counters remain consistent');

    assert.equal(
        finalState.consecutive_cleanup_failures,
        0
    );

    assert.equal(
        finalState.last_cleanup_failure_at,
        null
    );

    pass('Already absent file does not produce false failure');

    assert.equal(finalState.status, 'cleanup_pending');
    assert.equal(finalState.recovery_token, null);
    assert.equal(finalState.recovery_lease_expires_at, null);

    pass('Replacement worker releases recovery ownership');

    assert.ok(finalState.first_cleanup_at);
    assert.ok(finalState.last_cleanup_at);

    assert.ok(
        finalState.next_cleanup_at >
        finalState.last_cleanup_at
    );

    pass('Interrupted reconciliation retains future recheck');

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

    pass('All database connections released');

    assert.equal(passed, 36);

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    for (const fixture of fixtures) {

        try {

            const row = await getFixture(fixture);

            assert.equal(
                row.checksum_sha256,
                fixture.checksum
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
            `, [fixture.storageKey]);

            assert.equal(committed.rowCount, 0);

            await attachmentStorage.remove(
                fixture.storageKey
            );

            await assertAbsent(fixture.storageKey);

            const deleted = await pool.query(`
                DELETE FROM attachment_upload_tracking
                WHERE storage_key = $1
                  AND upload_id = $2
                  AND checksum_sha256 = $3
            `, [
                fixture.storageKey,
                fixture.uploadId,
                fixture.checksum
            ]);

            assert.equal(deleted.rowCount, 1);

            console.log(
                'Isolated fixture safely removed:',
                fixture.storageKey
            );

        } catch (error) {

            console.error(
                'FIXTURE CLEANUP FAILED:',
                error
            );

            process.exitCode = 1;
        }
    }

    try {

        if (!process.exitCode) {

            assert.equal(fixtures.length, 5);

            for (const fixture of fixtures) {

                await assertAbsent(fixture.storageKey);
            }

            pass('All five physical fixture files verified absent');

            const remaining = await pool.query(
                'SELECT COUNT(*)::integer AS count FROM attachment_upload_tracking'
            );

            assert.equal(remaining.rows[0].count, 0);

            pass('All isolated recovery records safely removed');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('Database connections released after fixture cleanup');

            assert.equal(passed, 39);
        }

    } catch (error) {

        console.error('FINAL CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}

if (!process.exitCode) {

    console.log(
        `\nPHYSICAL RECOVERY CONCURRENCY V2: ${passed}/39 PASSED`
    );
}

}


async function launchIsolatedPhysicalTest() {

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
                ['tests/attachment-recovery-physical-concurrency.js'],
                {
                    cwd: process.cwd(),

                    env: {
                        ...process.env,
                        TEST_PHYSICAL_ISOLATED_RUN: '1',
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
            'Physical recovery regression exceeded deadline'
        );

        assert.equal(result.code, 0);

        assert.ok(
            result.output.includes(
                'PHYSICAL RECOVERY CONCURRENCY V2: 39/39 PASSED'
            )
        );

        check('Isolated physical concurrency regression completed');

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
            'PHYSICAL RECOVERY ISOLATION V2: 44/44 PASSED'
        );

        console.log('FAILED: 0');

        console.log('====================================');
    }
}

if (process.env.TEST_PHYSICAL_ISOLATED_RUN === '1') {

    await runIsolatedPhysicalTest();

} else {

    await launchIsolatedPhysicalTest();
}
