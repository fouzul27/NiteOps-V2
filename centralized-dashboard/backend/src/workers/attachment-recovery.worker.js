import {
    claimAttachmentRecovery,
    cleanupClaimedAttachment
} from '../services/attachment-recovery.service.js';

import {
    checkStorageReadiness
} from '../services/storage-readiness.service.js';

const DEFAULT_INTERVAL_MS = 60000;
const MAX_RECORDS_PER_CYCLE = 20;
const CLEANUP_CONCURRENCY = 2;
const OUTAGE_COOLDOWN_MS = 120000;

function safeErrorCode(error) {

    const code = error?.code || error?.name;

    return (
        typeof code === 'string' &&
        /^[A-Za-z0-9_]{1,50}$/.test(code)
    )
        ? code
        : 'RECOVERY_WORKER_FAILED';
}

export function createAttachmentRecoveryWorker({

    claim = claimAttachmentRecovery,

    cleanup = cleanupClaimedAttachment,

    readiness = checkStorageReadiness,

    now = Date.now,

    logger = console

} = {}) {

    let timer = null;
    let running = null;
    let stopping = null;
    let started = false;
    let stopRequested = false;
    let cooldownUntil = 0;

    async function executeCycle() {

        const summary = {

            skipped: false,

            claimed: 0,

            processed: 0,

            rechecksScheduled: 0,

            retriesScheduled: 0,

            ownershipLost: 0,

            unexpectedFailures: 0,

            cooldownActivated: false
        };

        function activateCooldown() {

            cooldownUntil = Math.max(
                cooldownUntil,
                now() + OUTAGE_COOLDOWN_MS
            );

            summary.cooldownActivated = true;
        }

        if (stopRequested) {

            return {
                ...summary,
                skipped: true,
                reason: 'WORKER_STOPPING'
            };
        }

        if (now() < cooldownUntil) {

            return {
                ...summary,
                skipped: true,
                reason: 'STORAGE_COOLDOWN'
            };
        }

        try {

            const ready = await readiness();

            if (!ready) {

                activateCooldown();

                return {
                    ...summary,
                    skipped: true,
                    reason: 'STORAGE_UNAVAILABLE'
                };
            }

            while (
                !stopRequested &&
                summary.claimed < MAX_RECORDS_PER_CYCLE
            ) {

                const limit = Math.min(
                    CLEANUP_CONCURRENCY,
                    MAX_RECORDS_PER_CYCLE -
                        summary.claimed
                );

                // Claim only immediately usable capacity.

                const records = await claim({ limit });

                if (!records.length) break;

                summary.claimed += records.length;

                // Drain every claimed record before returning.
                // Never abandon an active promise on failure.

                const results = await Promise.allSettled(

                    records.map(record =>

                        Promise.resolve().then(() =>

                            cleanup(
                                record.storage_key,
                                record.recovery_token
                            )
                        )
                    )
                );

                for (const result of results) {

                    summary.processed++;

                    if (result.status === 'rejected') {

                        summary.unexpectedFailures++;

                        activateCooldown();

                        logger.error(
                            '[Attachment Recovery] Cleanup failed:',
                            safeErrorCode(result.reason)
                        );

                        continue;
                    }

                    switch (result.value?.status) {

                        case 'recheck_scheduled':

                            summary.rechecksScheduled++;

                            break;

                        case 'retry_scheduled':

                            summary.retriesScheduled++;

                            activateCooldown();

                            break;

                        case 'ownership_lost':

                            summary.ownershipLost++;

                            break;

                        default:

                            summary.unexpectedFailures++;

                            activateCooldown();

                            logger.error(
                                '[Attachment Recovery] Unexpected cleanup result'
                            );
                    }
                }

                if (summary.cooldownActivated) break;
            }

            return summary;

        } catch (error) {

            activateCooldown();

            throw error;
        }
    }

    async function runCycle() {

        if (stopRequested || stopping) {

            return {
                skipped: true,
                reason: 'WORKER_STOPPING'
            };
        }

        if (running) {

            return {
                skipped: true,
                reason: 'LOCAL_WORKER_BUSY'
            };
        }

        running = Promise.resolve()
            .then(executeCycle);

        try {

            return await running;

        } finally {

            running = null;
        }
    }

    function start(intervalMs = DEFAULT_INTERVAL_MS) {

        if (started || stopping || running) return false;

        if (
            !Number.isSafeInteger(intervalMs) ||
            intervalMs < 1000 ||
            intervalMs > 2147483647
        ) {

            throw Object.assign(
                new Error('Invalid recovery worker interval'),
                { code: 'INVALID_WORKER_INTERVAL' }
            );
        }

        started = true;
        stopRequested = false;

        async function tick() {

            timer = null;

            if (!started || stopRequested) return;

            try {

                const result = await runCycle();

                if (
                    result.claimed > 0 ||
                    result.cooldownActivated
                ) {

                    logger.log(
                        '[Attachment Recovery]',
                        JSON.stringify(result)
                    );
                }

            } catch (error) {

                logger.error(
                    '[Attachment Recovery] Cycle failed:',
                    safeErrorCode(error)
                );

            } finally {

                if (started && !stopRequested) {

                    timer = setTimeout(
                        tick,
                        intervalMs
                    );

                    timer.unref();
                }
            }
        }

        void tick();

        logger.log(
            '[Attachment Recovery] Worker started'
        );

        return true;
    }

    function stop() {

        if (stopping) return stopping;

        started = false;
        stopRequested = true;

        if (timer) {

            clearTimeout(timer);

            timer = null;
        }

        const activeCycle = running;

        stopping = Promise.resolve()
            .then(async () => {

                if (activeCycle) {

                    try {

                        await activeCycle;

                    } catch {

                        // Durable claims remain recoverable.
                    }
                }

                logger.log(
                    '[Attachment Recovery] Worker stopped'
                );

            })
            .finally(() => {

                stopping = null;
            });

        return stopping;
    }

    return Object.freeze({

        runCycle,

        start,

        stop
    });
}

const worker = createAttachmentRecoveryWorker();

export const runAttachmentRecoveryCycle =
    worker.runCycle;

export const startAttachmentRecoveryWorker =
    worker.start;

export const stopAttachmentRecoveryWorker =
    worker.stop;
