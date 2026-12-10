import pool from '../config/database.js';

import {
    validateStorageKey
} from './storage.service.js';

import { attachmentStorage } from './storage.service.js';

const DEFAULT_BATCH_SIZE = 10;
const MAX_BATCH_SIZE = 50;
const RECOVERY_LEASE_SECONDS = 120;

function recoveryError(code, message) {

    return Object.assign(
        new Error(message),
        { code }
    );
}

function validateToken(token) {

    if (
        typeof token !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)
    ) {

        throw recoveryError(
            'INVALID_RECOVERY_TOKEN',
            'Invalid recovery ownership token'
        );
    }

    return token;
}

export async function claimAttachmentRecovery(
    {
        limit = DEFAULT_BATCH_SIZE
    } = {},
    db = pool
) {

    if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > MAX_BATCH_SIZE
    ) {

        throw recoveryError(
            'INVALID_RECOVERY_BATCH_SIZE',
            'Invalid attachment recovery batch size'
        );
    }

    const result = await db.query(`
        WITH candidates AS MATERIALIZED (

            SELECT t.storage_key

            FROM attachment_upload_tracking t

            WHERE (

                (
                    t.status = 'pending'

                    AND t.lease_expires_at <=
                        clock_timestamp()
                )

                OR

                (
                    t.status = 'cleanup_pending'

                    AND t.lease_expires_at <=
                        clock_timestamp()

                    AND t.next_cleanup_at <=
                        clock_timestamp()
                )

                OR

                (
                    t.status = 'cleaning'

                    AND t.recovery_lease_expires_at <=
                        clock_timestamp()
                )
            )

            AND NOT EXISTS (

                SELECT 1

                FROM attachments a

                WHERE a.storage_key = t.storage_key
            )

            -- RECOVERY_DUE_ORDER_V1
            ORDER BY
                CASE t.status
                    WHEN 'pending'
                        THEN t.lease_expires_at
                    WHEN 'cleanup_pending'
                        THEN GREATEST(
                            t.lease_expires_at,
                            t.next_cleanup_at
                        )
                    WHEN 'cleaning'
                        THEN t.recovery_lease_expires_at
                END,
                t.created_at,
                t.storage_key

            LIMIT $1

            FOR UPDATE OF t SKIP LOCKED
        )

        UPDATE attachment_upload_tracking t

        SET status = 'cleaning',

            recovery_token = gen_random_uuid(),

            recovery_started_at = clock_timestamp(),

            recovery_lease_expires_at =
                clock_timestamp() +
                ($2::integer * INTERVAL '1 second'),

            cleanup_attempts =
                LEAST(
                    t.cleanup_attempts::bigint + 1,
                    2147483647
                )::integer

        FROM candidates c

        WHERE t.storage_key = c.storage_key

        RETURNING

            t.storage_key,

            t.upload_id,

            t.organization_id,

            t.ticket_id,

            t.uploaded_by,

            t.size_bytes,

            t.checksum_sha256,

            t.status,

            t.cleanup_attempts,

            t.last_error_code,

            t.recovery_token,

            t.recovery_started_at,

            t.recovery_lease_expires_at

    `, [
        limit,
        RECOVERY_LEASE_SECONDS
    ]);

    return result.rows;
}


export async function verifyRecoveryOwnership(
    storageKey,
    recoveryToken
) {

    validateStorageKey(storageKey);

    validateToken(recoveryToken);

    const result = await pool.query(`

        SELECT

            t.storage_key,

            t.recovery_token,

            t.recovery_lease_expires_at,

            t.cleanup_attempts

        FROM attachment_upload_tracking t

        WHERE t.storage_key = $1

          AND t.status = 'cleaning'

          AND t.recovery_token = $2

          AND t.recovery_lease_expires_at >
              clock_timestamp()

          AND NOT EXISTS (

              SELECT 1

              FROM attachments a

              WHERE a.storage_key = t.storage_key
          )

    `, [
        storageKey,
        recoveryToken
    ]);

    return result.rows[0] || null;
}


export async function renewRecoveryLease(
    storageKey,
    recoveryToken
) {

    validateStorageKey(storageKey);

    validateToken(recoveryToken);

    const result = await pool.query(`

        UPDATE attachment_upload_tracking t

        SET recovery_lease_expires_at =
            clock_timestamp() +
            ($3::integer * INTERVAL '1 second')

        WHERE t.storage_key = $1

          AND t.status = 'cleaning'

          AND t.recovery_token = $2

          AND t.recovery_lease_expires_at >
              clock_timestamp()

          AND NOT EXISTS (

              SELECT 1

              FROM attachments a

              WHERE a.storage_key = t.storage_key
          )

        RETURNING

            t.storage_key,

            t.recovery_token,

            t.recovery_lease_expires_at

    `, [
        storageKey,
        recoveryToken,
        RECOVERY_LEASE_SECONDS
    ]);

    return result.rows[0] || null;
}


const INITIAL_RECHECK_SECONDS = 600;
const SECOND_RECHECK_SECONDS = 86400;
const PERIODIC_RECHECK_SECONDS = 604800;

export async function cleanupClaimedAttachment(
    storageKey,
    recoveryToken
) {

    validateStorageKey(storageKey);
    validateToken(recoveryToken);

    // Renew ownership immediately before external storage I/O.

    const ownership = await renewRecoveryLease(
        storageKey,
        recoveryToken
    );

    if (!ownership) {

        return {
            status: 'ownership_lost',
            storageKey
        };
    }

    // No database transaction is held during physical deletion.
    // Storage errors propagate while the durable claim remains.

    let removal;

    try {

        removal = await attachmentStorage.remove(
            storageKey
        );

        if (
            !removal ||
            typeof removal.removed !== 'boolean'
        ) {

            throw recoveryError(
                'INVALID_STORAGE_RESPONSE',
                'Storage cleanup response could not be verified'
            );
        }

    } catch (error) {

        return scheduleRecoveryRetry(
            storageKey,
            recoveryToken,
            error
        );
    }

    // Retain the tracking record for a delayed cleanup recheck.
    // Only the current, unexpired owner may change its state.

    const result = await pool.query(`

        UPDATE attachment_upload_tracking t

        SET status = 'cleanup_pending',

            recovery_token = NULL,

            recovery_started_at = NULL,

            recovery_lease_expires_at = NULL,

            consecutive_cleanup_failures = 0,

            last_cleanup_failure_at = NULL,

            last_error_code = NULL,

            first_cleanup_at = COALESCE(
                t.first_cleanup_at,
                clock_timestamp()
            ),

            last_cleanup_at = clock_timestamp(),

            cleanup_successes = LEAST(
                t.cleanup_successes::bigint + 1,
                2147483647
            )::integer,

            next_cleanup_at = GREATEST(
                t.lease_expires_at,
                clock_timestamp() +
                    (
                        CASE
                            WHEN t.cleanup_successes = 0
                                THEN $3::integer
                            WHEN t.cleanup_successes = 1
                                THEN $4::integer
                            ELSE $5::integer
                        END
                        * INTERVAL '1 second'
                    )
            )

        WHERE t.storage_key = $1

          AND t.status = 'cleaning'

          AND t.recovery_token = $2

          AND t.recovery_lease_expires_at >
              clock_timestamp()

          AND NOT EXISTS (

              SELECT 1

              FROM attachments a

              WHERE a.storage_key = t.storage_key
          )

        RETURNING
            storage_key,
            next_cleanup_at,
            first_cleanup_at,
            last_cleanup_at,
            cleanup_successes

    `, [
        storageKey,
        recoveryToken,
        INITIAL_RECHECK_SECONDS,
        SECOND_RECHECK_SECONDS,
        PERIODIC_RECHECK_SECONDS
    ]);

    if (result.rowCount !== 1) {

        return {
            status: 'ownership_lost',
            storageKey
        };
    }

    return {
        status: 'recheck_scheduled',
        storageKey,
        removed: removal.removed,
        nextCleanupAt: result.rows[0].next_cleanup_at,
        firstCleanupAt: result.rows[0].first_cleanup_at,
        lastCleanupAt: result.rows[0].last_cleanup_at,
        cleanupSuccesses: result.rows[0].cleanup_successes
    };
}


const RETRY_BASE_SECONDS = 30;
const RETRY_MAX_SECONDS = 1800;

export function calculateRecoveryRetryDelay(
    failures,
    jitter = Math.random()
) {

    if (
        !Number.isSafeInteger(failures) ||
        failures < 1 ||
        !Number.isFinite(jitter) ||
        jitter < 0 ||
        jitter > 1
    ) {

        throw recoveryError(
            'INVALID_RETRY_INPUT',
            'Invalid recovery retry calculation input'
        );
    }

    const base = Math.min(
        RETRY_MAX_SECONDS,
        RETRY_BASE_SECONDS *
            (2 ** Math.min(failures - 1, 6))
    );

    return Math.min(
        RETRY_MAX_SECONDS,
        Math.ceil(base * (1 + jitter * 0.2))
    );
}


function normalizeRecoveryError(error) {

    const code = error?.code;

    if (
        typeof code === 'string' &&
        /^[A-Z0-9_]{1,50}$/.test(code)
    ) {
        return code;
    }

    return 'STORAGE_CLEANUP_FAILED';
}


export async function scheduleRecoveryRetry(
    storageKey,
    recoveryToken,
    error
) {

    validateStorageKey(storageKey);
    validateToken(recoveryToken);

    const ownership = await pool.query(`

        SELECT consecutive_cleanup_failures

        FROM attachment_upload_tracking t

        WHERE t.storage_key = $1

          AND t.status = 'cleaning'

          AND t.recovery_token = $2

          AND t.recovery_lease_expires_at >
              clock_timestamp()

          AND NOT EXISTS (

              SELECT 1

              FROM attachments a

              WHERE a.storage_key = t.storage_key
          )

    `, [
        storageKey,
        recoveryToken
    ]);

    if (ownership.rowCount !== 1) {

        return {
            status: 'ownership_lost',
            storageKey
        };
    }

    const previousFailures =
        ownership.rows[0].consecutive_cleanup_failures;

    const failures = Math.min(
        previousFailures + 1,
        2147483647
    );

    const retrySeconds =
        calculateRecoveryRetryDelay(failures);

    const errorCode =
        normalizeRecoveryError(error);

    const result = await pool.query(`

        UPDATE attachment_upload_tracking t

        SET status = 'cleanup_pending',

            recovery_token = NULL,

            recovery_started_at = NULL,

            recovery_lease_expires_at = NULL,

            consecutive_cleanup_failures = LEAST(
                $3::integer,
                t.cleanup_attempts - t.cleanup_successes
            ),

            last_cleanup_failure_at = clock_timestamp(),

            last_error_code = $4,

            next_cleanup_at = GREATEST(
                t.lease_expires_at,
                clock_timestamp() +
                    ($5::integer * INTERVAL '1 second')
            )

        WHERE t.storage_key = $1

          AND t.status = 'cleaning'

          AND t.recovery_token = $2

          AND t.recovery_lease_expires_at >
              clock_timestamp()

          AND t.consecutive_cleanup_failures = $6

          AND t.cleanup_attempts > t.cleanup_successes

          AND NOT EXISTS (

              SELECT 1

              FROM attachments a

              WHERE a.storage_key = t.storage_key
          )

        RETURNING
            storage_key,
            consecutive_cleanup_failures,
            last_error_code,
            next_cleanup_at

    `, [
        storageKey,
        recoveryToken,
        failures,
        errorCode,
        retrySeconds,
        previousFailures
    ]);

    if (result.rowCount !== 1) {

        return {
            status: 'ownership_lost',
            storageKey
        };
    }

    return {
        status: 'retry_scheduled',
        storageKey,
        consecutiveFailures:
            result.rows[0].consecutive_cleanup_failures,
        errorCode:
            result.rows[0].last_error_code,
        retrySeconds,
        nextCleanupAt:
            result.rows[0].next_cleanup_at
    };
}
