import pool from '../config/database.js';

import {
    rollbackTransaction
} from '../utils/database-transaction.js';

import {
    scanLicenseNotifications
} from '../services/license-notification.service.js';

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;
const WORKER_LOCK_ID = 20261205;

let timer = null;
let running = null;
let started = false;

export async function runLicenseNotificationCycle() {
    if (running) {
        return {
            skipped: true,
            reason: 'LOCAL_WORKER_BUSY'
        };
    }

    running = executeCycle();

    try {
        return await running;
    } finally {
        running = null;
    }
}

async function executeCycle() {
    const db = await pool.connect();
    let releaseError;

    try {
        await db.query('BEGIN');

        const lock = await db.query(
            'SELECT pg_try_advisory_xact_lock($1::bigint) AS acquired',
            [WORKER_LOCK_ID]
        );

        if (!lock.rows[0].acquired) {
            await db.query('ROLLBACK');

            return {
                skipped: true,
                reason: 'DISTRIBUTED_WORKER_BUSY'
            };
        }

        const summary = await scanLicenseNotifications(db);

        await db.query('COMMIT');

        return {
            skipped: false,
            summary
        };

    } catch (error) {

        const rollback =
            await rollbackTransaction(db, error);

        releaseError = rollback.releaseError;

        throw rollback.error;

    } finally {
        db.release(releaseError);
    }
}

export function startLicenseNotificationWorker(
    intervalMs = DEFAULT_INTERVAL_MS
) {
    if (started) {
        return false;
    }

    if (
        !Number.isSafeInteger(intervalMs) ||
        intervalMs < 1000 ||
        intervalMs > 2147483647
    ) {
        throw new Error('Invalid worker interval');
    }

    started = true;

    async function tick() {
        if (!started) return;

        try {
            const result =
                await runLicenseNotificationCycle();

            console.log(
                '[License Worker]',
                JSON.stringify(result)
            );

        } catch (error) {
            console.error(
                '[License Worker] Scan failed:',
                error.code || error.name
            );

        } finally {
            if (started) {
                timer = setTimeout(tick, intervalMs);
                timer.unref();
            }
        }
    }

    void tick();

    console.log(
        '[License Worker] Started. Interval:',
        intervalMs,
        'ms'
    );

    return true;
}

export async function stopLicenseNotificationWorker() {
    started = false;

    if (timer) {
        clearTimeout(timer);
        timer = null;
    }

    if (running) {
        try {
            await running;
        } catch {
            // Failed cycle already handled.
        }
    }

    console.log('[License Worker] Stopped');
}
