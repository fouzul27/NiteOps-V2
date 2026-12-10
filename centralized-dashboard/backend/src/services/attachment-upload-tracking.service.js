import { randomUUID, createHash } from 'node:crypto';

import pool from '../config/database.js';

const LEASE_SECONDS = 300;

function trackingError(code, message) {

    return Object.assign(
        new Error(message),
        { code }
    );
}

export async function reserveUpload(
    db,
    {
        organizationId,
        ticketId,
        actorId,
        files
    }
) {

    const uploadId = randomUUID();

    const entries = [];

    for (const file of files) {

        const storageKey = randomUUID();

        const checksum = createHash('sha256')
            .update(file.buffer)
            .digest('hex');

        const sizeBytes = file.buffer.length;

        await db.query(`
            INSERT INTO attachment_upload_tracking (
                storage_key,
                upload_id,
                organization_id,
                ticket_id,
                uploaded_by,
                size_bytes,
                checksum_sha256,
                lease_expires_at
            )
            VALUES (
                $1, $2, $3, $4,
                $5, $6, $7,
                clock_timestamp() +
                    ($8::integer * INTERVAL '1 second')
            )
        `, [
            storageKey,
            uploadId,
            organizationId,
            ticketId,
            actorId,
            sizeBytes,
            checksum,
            LEASE_SECONDS
        ]);

        entries.push({
            storageKey,
            sizeBytes,
            checksum
        });
    }

    return {
        uploadId,
        organizationId,
        ticketId,
        actorId,
        entries
    };
}

export async function renewUploadLease(uploadId) {

    const result = await pool.query(`
        UPDATE attachment_upload_tracking
        SET lease_expires_at =
            clock_timestamp() +
                ($2::integer * INTERVAL '1 second')
        WHERE upload_id = $1
          AND status = 'pending'
          AND lease_expires_at > clock_timestamp()
        RETURNING storage_key
    `, [
        uploadId,
        LEASE_SECONDS
    ]);

    return result.rowCount;
}

export async function lockUploadTracking(
    db,
    reservation
) {

    const result = await db.query(`
        SELECT
            storage_key,
            organization_id,
            ticket_id,
            uploaded_by,
            size_bytes,
            checksum_sha256,
            status,
            lease_expires_at > clock_timestamp()
                AS lease_valid
        FROM attachment_upload_tracking
        WHERE upload_id = $1
        ORDER BY storage_key
        FOR UPDATE
    `, [reservation.uploadId]);

    if (
        result.rowCount !== reservation.entries.length
    ) {

        throw trackingError(
            'UPLOAD_RESERVATION_INVALID',
            'Upload reservation is incomplete'
        );
    }

    const expected = new Map(
        reservation.entries.map(
            entry => [entry.storageKey, entry]
        )
    );

    for (const row of result.rows) {

        const entry = expected.get(row.storage_key);

        if (
            !entry ||
            row.status !== 'pending' ||
            !row.lease_valid ||
            row.organization_id !==
                reservation.organizationId ||
            row.ticket_id !== reservation.ticketId ||
            row.uploaded_by !== reservation.actorId ||
            Number(row.size_bytes) !== entry.sizeBytes ||
            row.checksum_sha256 !== entry.checksum
        ) {

            throw trackingError(
                'UPLOAD_RESERVATION_INVALID',
                'Upload reservation is no longer valid'
            );
        }
    }
}

export async function completeUploadTracking(
    db,
    reservation
) {

    const result = await db.query(`
        DELETE FROM attachment_upload_tracking AS tracking
        WHERE tracking.upload_id = $1
          AND tracking.status = 'pending'
          AND EXISTS (
              SELECT 1
              FROM attachments AS attachment
              WHERE attachment.storage_key =
                  tracking.storage_key
                AND attachment.organization_id =
                  tracking.organization_id
                AND attachment.ticket_id =
                  tracking.ticket_id
                AND attachment.uploaded_by =
                  tracking.uploaded_by
                AND attachment.size_bytes =
                  tracking.size_bytes
                AND attachment.checksum_sha256 =
                  tracking.checksum_sha256
          )
    `, [reservation.uploadId]);

    if (
        result.rowCount !== reservation.entries.length
    ) {

        throw trackingError(
            'UPLOAD_RESERVATION_INVALID',
            'Upload metadata reconciliation failed'
        );
    }
}

export async function scheduleUploadCleanup(
    uploadId,
    errorCode = 'UPLOAD_FAILED'
) {

    const safeCode =
        typeof errorCode === 'string' &&
        /^[A-Za-z0-9_-]{1,100}$/.test(errorCode)
            ? errorCode
            : 'UPLOAD_FAILED';

    const result = await pool.query(`
        UPDATE attachment_upload_tracking
        SET status = 'cleanup_pending',
            next_cleanup_at = GREATEST(
                lease_expires_at,
                clock_timestamp()
            ),
            last_error_code = $2
        WHERE upload_id = $1
          AND status = 'pending'
        RETURNING storage_key
    `, [
        uploadId,
        safeCode
    ]);

    return result.rowCount;
}
