import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

import pool from '../src/config/database.js';

import {
    createAttachmentRecoveryWorker
} from '../src/workers/attachment-recovery.worker.js';

let passed = 0;

const workers = [];
const logs = [];

const logger = {
    log(...args) {
        logs.push(args);
    },
    error(...args) {
        logs.push(args);
    }
};

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

function createWorker(options) {

    const worker = createAttachmentRecoveryWorker({
        logger,
        readiness: async () => true,
        claim: async () => [],
        cleanup: async () => ({
            status: 'recheck_scheduled'
        }),
        ...options
    });

    workers.push(worker);

    return worker;
}

function deferred() {

    let resolve;

    const promise = new Promise(done => {
        resolve = done;
    });

    return { promise, resolve };
}

async function waitUntil(predicate, timeout = 5000) {

    const deadline = Date.now() + timeout;

    while (!predicate()) {

        if (Date.now() >= deadline) {
            throw new Error('Worker verification timed out');
        }

        await sleep(10);
    }
}

function records(count) {

    return Array.from(
        { length: count },
        (_, index) => ({
            storage_key: `fixture-${index}`,
            recovery_token: `token-${index}`
        })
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

    const baseline = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    pass('Original recovery baseline verified');

    console.log('\n===== AUTOMATIC TIMER SCHEDULING =====');

    let timerCycles = 0;

    const timerWorker = createWorker({

        claim: async () => {

            timerCycles++;

            return [];
        }
    });

    for (const interval of [
        0,
        999,
        -1,
        1.5,
        '1000',
        Infinity,
        2147483648
    ]) {

        assert.throws(
            () => timerWorker.start(interval),
            { code: 'INVALID_WORKER_INTERVAL' }
        );

        pass(`Invalid worker interval rejected: ${interval}`);
    }

    assert.equal(timerWorker.start(1000), true);

    pass('Automatic worker starts successfully');

    assert.equal(timerWorker.start(1000), false);

    pass('Duplicate worker startup prevented');

    await waitUntil(() => timerCycles >= 1);

    pass('Initial automatic cycle executed');

    await waitUntil(() => timerCycles >= 2);

    pass('Subsequent timer cycle executed');

    await timerWorker.stop();

    const stoppedCycles = timerCycles;

    await sleep(1200);

    assert.equal(timerCycles, stoppedCycles);

    pass('Worker timer cancelled after shutdown');

    assert.equal(
        (await timerWorker.runCycle()).reason,
        'WORKER_STOPPING'
    );

    pass('Stopped worker rejects manual cycles');

    assert.equal(timerWorker.start(1000), true);

    await waitUntil(
        () => timerCycles > stoppedCycles
    );

    pass('Worker can restart after graceful shutdown');

    await timerWorker.stop();

    console.log('\n===== ACTIVE OPERATION SHUTDOWN =====');

    const gate = deferred();

    let active = 0;
    let completed = 0;
    let claimCalls = 0;

    const drainingWorker = createWorker({

        claim: async () => {

            claimCalls++;

            return records(2);
        },

        cleanup: async () => {

            active++;

            try {

                await gate.promise;

                completed++;

                return {
                    status: 'recheck_scheduled'
                };

            } finally {

                active--;
            }
        }
    });

    const activeCycle = drainingWorker.runCycle();

    try {

        await waitUntil(() => active === 2);

        pass('Two active cleanup operations established');

        assert.equal(
            (await drainingWorker.runCycle()).reason,
            'LOCAL_WORKER_BUSY'
        );

        pass('Overlapping active cycle rejected');

        let shutdownCompleted = false;

        const stopping = drainingWorker.stop();

        stopping.then(() => {
            shutdownCompleted = true;
        });

        assert.equal(
            drainingWorker.stop(),
            stopping
        );

        pass('Repeated shutdown shares one completion promise');

        assert.equal(
            drainingWorker.start(1000),
            false
        );

        pass('Restart prevented during active shutdown');

        await sleep(30);

        assert.equal(shutdownCompleted, false);

        pass('Shutdown waits for active cleanup operations');

        assert.equal(
            (await drainingWorker.runCycle()).reason,
            'WORKER_STOPPING'
        );

        pass('New recovery cycles rejected during shutdown');

        gate.resolve();

        const drained = await activeCycle;

        await stopping;

        assert.equal(drained.processed, 2);
        assert.equal(completed, 2);
        assert.equal(active, 0);

        pass('All active cleanup operations drained');

        assert.equal(claimCalls, 1);

        pass('Shutdown prevents additional recovery claims');

    } finally {

        gate.resolve();

        await drainingWorker.stop();
    }

    console.log('\n===== STORAGE FAILURE ISOLATION =====');

    let clock = 1000000;
    let failureClaims = 0;
    let fail = true;
    let cleanupCalls = 0;

    const failureWorker = createWorker({

        now: () => clock,

        claim: async () => {

            failureClaims++;

            return failureClaims === 1
                ? records(2)
                : [];
        },

        cleanup: async key => {

            cleanupCalls++;

            if (
                fail &&
                key === 'fixture-0'
            ) {

                return {
                    status: 'retry_scheduled'
                };
            }

            return {
                status: 'recheck_scheduled'
            };
        }
    });

    const failure = await failureWorker.runCycle();

    assert.equal(failure.retriesScheduled, 1);

    pass('Storage retry result recognized');

    assert.equal(failure.rechecksScheduled, 1);

    pass('Other claimed cleanup completes during failure');

    assert.equal(failure.processed, 2);
    assert.equal(cleanupCalls, 2);

    pass('Every claimed operation settles');

    assert.equal(failureClaims, 1);

    pass('Storage failure prevents further claiming');

    assert.equal(failure.cooldownActivated, true);

    pass('Storage cleanup failure activates cooldown');

    assert.equal(
        (await failureWorker.runCycle()).reason,
        'STORAGE_COOLDOWN'
    );

    pass('Immediate retry cycle blocked');

    clock += 119999;

    assert.equal(
        (await failureWorker.runCycle()).reason,
        'STORAGE_COOLDOWN'
    );

    pass('Cooldown remains enforced before expiry');

    clock++;
    fail = false;

    const resumed = await failureWorker.runCycle();

    assert.equal(resumed.skipped, false);
    assert.equal(failureClaims, 2);

    pass('Recovery claiming resumes after cooldown');

    console.log('\n===== UNEXPECTED FAILURE HANDLING =====');

    let unexpectedClaims = 0;
    let siblingCompleted = false;

    const unexpectedWorker = createWorker({

        claim: async () => {

            unexpectedClaims++;

            return records(2);
        },

        cleanup: async key => {

            if (key === 'fixture-0') {

                throw Object.assign(
                    new Error('Private storage error details'),
                    { code: 'ETIMEDOUT' }
                );
            }

            await sleep(20);

            siblingCompleted = true;

            return {
                status: 'recheck_scheduled'
            };
        }
    });

    const unexpected = await unexpectedWorker.runCycle();

    assert.equal(unexpected.unexpectedFailures, 1);

    pass('Unexpected cleanup rejection captured');

    assert.equal(siblingCompleted, true);
    assert.equal(unexpected.rechecksScheduled, 1);

    pass('Sibling cleanup completes despite rejection');

    assert.equal(unexpected.processed, 2);

    pass('Rejected and successful operations both accounted for');

    assert.equal(unexpectedClaims, 1);
    assert.equal(unexpected.cooldownActivated, true);

    pass('Unexpected failure stops additional claiming');

    assert.ok(
        logs.some(entry =>
            entry.includes('ETIMEDOUT')
        )
    );

    assert.ok(
        !JSON.stringify(logs).includes(
            'Private storage error details'
        )
    );

    pass('Error logging excludes sensitive exception details');

    console.log('\n===== DATABASE CLAIM FAILURE =====');

    let claimAttempts = 0;

    const databaseFailureWorker = createWorker({

        claim: async () => {

            claimAttempts++;

            throw Object.assign(
                new Error('Simulated database outage'),
                { code: '08006' }
            );
        }
    });

    await assert.rejects(
        () => databaseFailureWorker.runCycle(),
        { code: '08006' }
    );

    pass('Database claiming failure propagated safely');

    assert.equal(
        (await databaseFailureWorker.runCycle()).reason,
        'STORAGE_COOLDOWN'
    );

    assert.equal(claimAttempts, 1);

    pass('Repeated database failure workload suppressed');

    console.log('\n===== OWNERSHIP LOSS HANDLING =====');

    let ownershipClaims = 0;

    const ownershipWorker = createWorker({

        claim: async () => {

            ownershipClaims++;

            return ownershipClaims === 1
                ? records(2)
                : [];
        },

        cleanup: async () => ({
            status: 'ownership_lost'
        })
    });

    const ownership = await ownershipWorker.runCycle();

    assert.equal(ownership.ownershipLost, 2);

    pass('Lost recovery ownership accounted for');

    assert.equal(ownership.cooldownActivated, false);

    pass('Ownership loss does not trigger storage cooldown');

    assert.equal(ownershipClaims, 2);

    pass('Worker continues scanning after ownership loss');

    console.log('\n===== BASELINE PROTECTION =====');

    await Promise.all(
        workers.map(worker => worker.stop())
    );

    pass('All isolated workers stopped');

    const final = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.deepEqual(final.rows, baseline.rows);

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

    assert.equal(passed, 46);

    console.log(
        `\nRECOVERY WORKER LIFECYCLE: ${passed}/46 PASSED`
    );

    console.log('No physical files deleted.');
    console.log('No original recovery records claimed.');

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    await Promise.allSettled(
        workers.map(worker => worker.stop())
    );

    await pool.end();
}
