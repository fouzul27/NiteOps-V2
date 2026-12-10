import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mock } from 'node:test';

import pool from '../src/config/database.js';

import * as storageModule from '../src/services/storage.service.js';

const originalStorage = storageModule.attachmentStorage;

const storageKey = randomUUID();
const uploadId = randomUUID();

let token = randomUUID();
let fixtureCreated = false;
let storageMock;
// RECOVERY_RETRY_CLEANUP_V2

let passed = 0;
let baseline = null;
let removeCalls = 0;
let failureCode = 'EIO';
let failRemoval = true;

const buffer = Buffer.from(
    'NiteOps recovery retry integration verification'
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

async function reclaimFixture() {

    const nextToken = randomUUID();

    const result = await pool.query(`
        UPDATE attachment_upload_tracking

        SET status = 'cleaning',

            recovery_token = $3,

            recovery_started_at = clock_timestamp(),

            recovery_lease_expires_at =
                clock_timestamp() +
                INTERVAL '120 seconds',

            cleanup_attempts = cleanup_attempts + 1

        WHERE storage_key = $1
          AND upload_id = $2
          AND status = 'cleanup_pending'
          AND recovery_token IS NULL
          AND lease_expires_at <= clock_timestamp()

          AND NOT EXISTS (
              SELECT 1
              FROM attachments
              WHERE storage_key = $1
          )

        RETURNING storage_key
    `, [
        storageKey,
        uploadId,
        nextToken
    ]);

    assert.equal(result.rowCount, 1);

    token = nextToken;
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

    baseline = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    pass('Original 71 recovery records verified');

    const collision = await pool.query(`
        SELECT storage_key
        FROM attachments
        WHERE storage_key = $1

        UNION ALL

        SELECT storage_key
        FROM attachment_upload_tracking
        WHERE storage_key = $1
    `, [storageKey]);

    assert.equal(collision.rowCount, 0);

    await assert.rejects(
        () => originalStorage.read(storageKey),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

    pass('Temporary storage key verified unused');

    const mockedStorage = {

        ...originalStorage,

        async remove(key) {

            assert.equal(key, storageKey);

            removeCalls++;

            assert.equal(pool.waitingCount, 0);
            assert.equal(
                pool.totalCount,
                pool.idleCount
            );

            if (failRemoval) {

                throw Object.assign(
                    new Error('Simulated storage outage'),
                    { code: failureCode }
                );
            }

            return originalStorage.remove(key);
        }
    };

    storageMock = mock.module(
        '../src/services/storage.service.js',
        {
            namedExports: {
                ...storageModule,
                attachmentStorage: mockedStorage
            }
        }
    );

    const {
        cleanupClaimedAttachment,
        scheduleRecoveryRetry
    } = await import(
        '../src/services/attachment-recovery.service.js'
    );

    pass('Storage failure injection connected');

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
            cleanup_attempts,
            recovery_token,
            recovery_started_at,
            recovery_lease_expires_at
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            'cleaning',
            clock_timestamp() - INTERVAL '10 minutes',
            clock_timestamp() - INTERVAL '5 minutes',
            1,
            $8,
            clock_timestamp(),
            clock_timestamp() + INTERVAL '120 seconds'
        )
    `, [
        storageKey,
        uploadId,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        buffer.length,
        checksum,
        token
    ]);

    fixtureCreated = true;

    pass('Isolated recovery fixture created');

    await originalStorage.save(buffer, storageKey);

    assert.deepEqual(
        (await originalStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Recoverable physical file established');

    console.log('\n===== FIRST STORAGE FAILURE =====');

    const firstToken = token;

    const first = await cleanupClaimedAttachment(
        storageKey,
        token
    );

    assert.equal(first.status, 'retry_scheduled');

    pass('Storage failure schedules automatic retry');

    assert.equal(removeCalls, 1);

    pass('Exactly one storage deletion attempted');

    assert.equal(first.consecutiveFailures, 1);

    pass('First consecutive failure recorded');

    assert.equal(first.errorCode, 'EIO');

    pass('Storage error code preserved');

    assert.ok(
        first.retrySeconds >= 30 &&
        first.retrySeconds <= 36
    );

    pass('First retry delay includes bounded jitter');

    const firstState = await getFixture();

    assert.equal(firstState.status, 'cleanup_pending');
    assert.equal(firstState.recovery_token, null);
    assert.equal(firstState.recovery_started_at, null);
    assert.equal(
        firstState.recovery_lease_expires_at,
        null
    );

    pass('Failed cleanup releases recovery ownership');

    assert.ok(firstState.last_cleanup_failure_at);

    assert.equal(firstState.cleanup_successes, 0);

    pass('Failure recorded without false cleanup success');

    const schedule = await pool.query(`
        SELECT EXTRACT(
            EPOCH FROM (
                next_cleanup_at -
                last_cleanup_failure_at
            )
        )::double precision AS delay
        FROM attachment_upload_tracking
        WHERE storage_key = $1
    `, [storageKey]);

    assert.ok(
        Math.abs(
            schedule.rows[0].delay -
            first.retrySeconds
        ) < 2
    );

    pass('Retry schedule persisted correctly');

    assert.deepEqual(
        (await originalStorage.read(storageKey)).buffer,
        buffer
    );

    pass('Failed cleanup preserves physical file');

    console.log('\n===== STALE OWNERSHIP PROTECTION =====');

    const stale = await cleanupClaimedAttachment(
        storageKey,
        firstToken
    );

    assert.equal(stale.status, 'ownership_lost');
    assert.equal(removeCalls, 1);

    pass('Stale worker cannot attempt storage deletion');

    const staleRetry = await scheduleRecoveryRetry(
        storageKey,
        firstToken,
        { code: 'EIO' }
    );

    assert.equal(
        staleRetry.status,
        'ownership_lost'
    );

    pass('Stale worker cannot reschedule retry');

    assert.deepEqual(
        await getFixture(),
        firstState
    );

    pass('Stale worker cannot modify retry state');

    console.log('\n===== REPEATED STORAGE FAILURES =====');

    const expected = [
        60,
        120,
        240,
        480,
        960,
        1800
    ];

    for (let index = 0; index < expected.length; index++) {

        await reclaimFixture();

        const result = await cleanupClaimedAttachment(
            storageKey,
            token
        );

        const failures = index + 2;
        const base = expected[index];

        assert.equal(
            result.status,
            'retry_scheduled'
        );

        assert.equal(
            result.consecutiveFailures,
            failures
        );

        assert.ok(
            result.retrySeconds >= base &&
            result.retrySeconds <=
                Math.min(1800, Math.ceil(base * 1.2))
        );

        const state = await getFixture();

        assert.equal(
            state.consecutive_cleanup_failures,
            failures
        );

        assert.equal(state.cleanup_successes, 0);
        assert.equal(state.recovery_token, null);

        pass(
            `Failure ${failures}: ${result.retrySeconds}s retry persisted`
        );
    }

    assert.equal(removeCalls, 7);

    pass('Repeated failures perform one deletion per claim');

    console.log('\n===== ERROR NORMALIZATION =====');

    await reclaimFixture();

    failureCode = 'invalid sensitive error value';

    const normalized = await cleanupClaimedAttachment(
        storageKey,
        token
    );

    assert.equal(
        normalized.errorCode,
        'STORAGE_CLEANUP_FAILED'
    );

    assert.equal(
        normalized.consecutiveFailures,
        8
    );

    assert.equal(normalized.retrySeconds, 1800);

    pass('Unsafe error code normalized');

    assert.equal(
        (await getFixture()).last_error_code,
        'STORAGE_CLEANUP_FAILED'
    );

    pass('Only normalized error code persisted');

    console.log('\n===== STORAGE RECOVERY =====');

    await reclaimFixture();

    failRemoval = false;

    const recovered = await cleanupClaimedAttachment(
        storageKey,
        token
    );

    assert.equal(
        recovered.status,
        'recheck_scheduled'
    );

    assert.equal(recovered.removed, true);

    pass('Cleanup succeeds after storage recovery');

    await assert.rejects(
        () => originalStorage.read(storageKey),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );

    pass('Recovered physical file absence verified');

    const finalState = await getFixture();

    assert.equal(
        finalState.consecutive_cleanup_failures,
        0
    );

    pass('Consecutive failure counter reset');

    assert.equal(
        finalState.last_cleanup_failure_at,
        null
    );

    assert.equal(finalState.last_error_code, null);

    pass('Previous failure information cleared');

    assert.equal(finalState.cleanup_successes, 1);
    assert.equal(finalState.cleanup_attempts, 9);
    assert.equal(removeCalls, 9);

    pass('Recovery success and attempt counters consistent');

    assert.ok(finalState.first_cleanup_at);
    assert.ok(finalState.last_cleanup_at);

    pass('Successful reconciliation timestamps recorded');

    assert.equal(finalState.status, 'cleanup_pending');
    assert.equal(finalState.recovery_token, null);

    pass('Durable reconciliation record retained');

    console.log('\n===== BASELINE PROTECTION =====');

    const preserved = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        WHERE storage_key <> $1
        ORDER BY storage_key
    `, [storageKey]);

    assert.deepEqual(
        preserved.rows,
        baseline.rows
    );

    pass('All original 71 recovery records unchanged');

    const conflicts = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachment_upload_tracking t
        JOIN attachments a
          ON a.storage_key = t.storage_key
    `);

    assert.equal(conflicts.rows[0].count, 0);

    pass('No committed attachment conflicts');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('All database connections released');

    assert.equal(passed, 37);

} catch (error) {

    console.error('VERIFICATION FAILED:', error);
    process.exitCode = 1;

} finally {

    try {

        storageMock?.restore();

        if (fixtureCreated) {

            const fixture = await getFixture();

            assert.equal(
                fixture.checksum_sha256,
                checksum
            );

            const committed = await pool.query(`
                SELECT storage_key
                FROM attachments
                WHERE storage_key = $1
            `, [storageKey]);

            assert.equal(committed.rowCount, 0);

            await originalStorage.remove(storageKey);

            await assert.rejects(
                () => originalStorage.read(storageKey),
                { code: 'STORAGE_FILE_NOT_FOUND' }
            );

            pass('Physical retry fixture verified absent before journal removal');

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

            const remaining = await pool.query(`
                SELECT storage_key
                FROM public.attachment_upload_tracking
                WHERE storage_key = $1

                UNION ALL

                SELECT storage_key
                FROM public.attachments
                WHERE storage_key = $1
            `, [storageKey]);

            assert.equal(remaining.rowCount, 0);

            pass('Temporary recovery record safely removed');

            console.log(
                'Isolated retry fixture safely removed.'
            );
        }

        if (baseline !== null) {

            const final = await pool.query(`
                SELECT *
                FROM public.attachment_upload_tracking
                ORDER BY storage_key
            `);

            assert.deepEqual(
                final.rows,
                baseline.rows
            );

            pass('Original 71 recovery records exactly preserved after cleanup');
        }

        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);

        pass('All database connections released after final cleanup');

    } catch (error) {

        console.error('FIXTURE CLEANUP FAILED:', error);
        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}


if (!process.exitCode) {

    assert.equal(passed, 41);

    console.log('\n====================================');

    console.log(
        `RECOVERY RETRY V2: ${passed}/41 PASSED`
    );

    console.log('FAILED: 0');

    console.log('====================================');
}
