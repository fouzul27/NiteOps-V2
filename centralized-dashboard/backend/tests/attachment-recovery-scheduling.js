import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

import {
    claimAttachmentRecovery
} from '../src/services/attachment-recovery.service.js';

let passed = 0;
let failed = 0;
let db;
let baseline;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

const fixtures = new Map();

async function snapshot() {

    const result = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    return result.rows;
}

async function fixture(name, options = {}) {

    const key = randomUUID();

    const {
        status = 'pending',
        age = 3600,
        lease = -600,
        due = -600,
        recoveryExpiry = -300,
        successes = 0
    } = options;

    await db.query(`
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
            cleanup_attempts,
            cleanup_successes,
            first_cleanup_at,
            last_cleanup_at,
            recovery_token,
            recovery_started_at,
            recovery_lease_expires_at
        )
        VALUES (
            $1, $2, $3, $4, $5,
            10, $6, $7::varchar,
            NOW() - ($8::integer * INTERVAL '1 second'),
            NOW() + ($9::integer * INTERVAL '1 second'),
            NOW() + ($10::integer * INTERVAL '1 second'),

            $12::integer +
                CASE WHEN $7::varchar = 'cleaning' THEN 1 ELSE 0 END,

            $12::integer,

            CASE WHEN $12::integer > 0
                THEN NOW() - INTERVAL '30 minutes'
            END,

            CASE WHEN $12::integer > 0
                THEN NOW() - INTERVAL '30 minutes'
            END,

            CASE WHEN $7::varchar = 'cleaning'
                THEN gen_random_uuid()
            END,

            CASE WHEN $7::varchar = 'cleaning'
                THEN NOW() +
                    (($11::integer - 120) * INTERVAL '1 second')
            END,

            CASE WHEN $7::varchar = 'cleaning'
                THEN NOW() +
                    ($11::integer * INTERVAL '1 second')
            END
        )
    `, [
        key,
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        'a'.repeat(64),
        status,
        age,
        lease,
        due,
        recoveryExpiry,
        successes
    ]);

    fixtures.set(name, key);

    return key;
}

async function claimExpected(name) {

    const result = await claimAttachmentRecovery(
        { limit: 1 },
        db
    );

    assert.equal(result.length, 1);

    assert.equal(
        result[0].storage_key,
        fixtures.get(name)
    );

    assert.equal(result[0].status, 'cleaning');
    assert.ok(result[0].recovery_token);

    pass(`Correctly claimed: ${name}`);

    return result[0];
}

try {

    console.log('\n===== DATABASE SAFETY =====');

    const identity = await pool.query(`
        SELECT current_database() AS name
    `);

    assert.equal(
        identity.rows[0].name,
        'niteops_v2'
    );

    pass('Expected development database confirmed');

    baseline = await snapshot();

    assert.equal(baseline.length, 71);

    pass('Original 71 recovery records captured');

    db = await pool.connect();

    await db.query('BEGIN');

    await db.query(`
        CREATE TEMP TABLE attachment_upload_tracking
        (
            LIKE public.attachment_upload_tracking
            INCLUDING ALL
        )
        ON COMMIT DROP
    `);

    await db.query(`
        CREATE TEMP TABLE attachments (
            storage_key VARCHAR PRIMARY KEY
        )
        ON COMMIT DROP
    `);

    pass('Recovery fixtures isolated in temporary tables');

    console.log('\n===== ELIGIBILITY FIXTURES =====');

    await fixture('expired upload', {
        age: 7200,
        lease: -1800
    });

    await fixture('overdue cleanup', {
        status: 'cleanup_pending',
        age: 10800,
        lease: -3600,
        due: -1200
    });

    await fixture('interrupted recovery', {
        status: 'cleaning',
        age: 7200,
        lease: -3600,
        recoveryExpiry: -900
    });

    await fixture('recent failed upload', {
        age: 1800,
        lease: -600
    });

    await fixture('old periodic recheck', {
        status: 'cleanup_pending',
        age: 864000,
        lease: -800000,
        due: -60,
        successes: 3
    });

    await fixture('active upload', {
        lease: 300
    });

    await fixture('future cleanup', {
        status: 'cleanup_pending',
        lease: -1200,
        due: 600
    });

    await fixture('active recovery', {
        status: 'cleaning',
        lease: -1200,
        recoveryExpiry: 60
    });

    await fixture('cleanup with active upload lease', {
        status: 'cleanup_pending',
        lease: 300,
        due: -600
    });

    const conflictKey = await fixture(
        'metadata conflict',
        {
            age: 7200,
            lease: -3600
        }
    );

    await db.query(`
        INSERT INTO attachments (storage_key)
        VALUES ($1)
    `, [conflictKey]);

    pass('Eligible and protected recovery fixtures created');

    console.log('\n===== RECOVERY SCHEDULING ORDER =====');

    await claimExpected('expired upload');

    await claimExpected('overdue cleanup');

    await claimExpected('interrupted recovery');

    await claimExpected('recent failed upload');

    await claimExpected('old periodic recheck');

    const remaining = await claimAttachmentRecovery(
        { limit: 50 },
        db
    );

    assert.equal(remaining.length, 0);

    pass('No protected or already claimed records selected');

    console.log('\n===== PROTECTED RECORD VALIDATION =====');

    async function state(name) {

        const result = await db.query(`
            SELECT *
            FROM attachment_upload_tracking
            WHERE storage_key = $1
        `, [fixtures.get(name)]);

        return result.rows[0];
    }

    assert.equal(
        (await state('active upload')).status,
        'pending'
    );

    pass('Active upload reservation protected');

    assert.equal(
        (await state('future cleanup')).status,
        'cleanup_pending'
    );

    pass('Future cleanup schedule protected');

    const activeRecovery = await state('active recovery');

    assert.equal(activeRecovery.status, 'cleaning');
    assert.equal(activeRecovery.cleanup_attempts, 1);

    pass('Active recovery ownership protected');

    assert.equal(
        (await state('cleanup with active upload lease')).status,
        'cleanup_pending'
    );

    pass('Unexpired upload lease protected');

    assert.equal(
        (await state('metadata conflict')).status,
        'pending'
    );

    pass('Attachment metadata conflict protected');

    const periodic = await state('old periodic recheck');

    assert.equal(periodic.cleanup_successes, 3);
    assert.equal(periodic.cleanup_attempts, 4);

    pass('Previous cleanup counters preserved');

    console.log('\n===== DETERMINISTIC TIE BREAKING =====');

    const first = await fixture('older equal-due record', {
        age: 7200,
        lease: -300
    });

    const second = await fixture('newer equal-due record', {
        age: 3600,
        lease: -300
    });

    assert.equal(
        (await claimAttachmentRecovery(
            { limit: 1 }, db
        ))[0].storage_key,
        first
    );

    pass('Equal eligibility uses creation time');

    assert.equal(
        (await claimAttachmentRecovery(
            { limit: 1 }, db
        ))[0].storage_key,
        second
    );

    pass('Remaining equal-due record claimed correctly');

    const tieA = await fixture('equal-time A', {
        age: 3600,
        lease: -300
    });

    const tieB = await fixture('equal-time B', {
        age: 3600,
        lease: -300
    });

    const expected = [tieA, tieB].sort();

    for (const key of expected) {

        const result = await claimAttachmentRecovery(
            { limit: 1 },
            db
        );

        assert.equal(result[0].storage_key, key);
    }

    pass('Storage key provides deterministic final tie breaker');

    console.log('\n===== BATCH LIMIT VALIDATION =====');

    await fixture('batch A');
    await fixture('batch B');
    await fixture('batch C');

    const batch = await claimAttachmentRecovery(
        { limit: 2 },
        db
    );

    assert.equal(batch.length, 2);

    pass('Recovery batch limit respected');

    assert.equal(
        new Set(batch.map(row => row.storage_key)).size,
        2
    );

    pass('Batch contains unique recovery records');

    assert.equal(
        new Set(batch.map(row => row.recovery_token)).size,
        2
    );

    pass('Every claim receives unique ownership');

    const finalBatch = await claimAttachmentRecovery(
        { limit: 2 },
        db
    );

    assert.equal(finalBatch.length, 1);

    pass('Remaining eligible record claimed correctly');

    assert.equal(
        (await claimAttachmentRecovery(
            { limit: 50 }, db
        )).length,
        0
    );

    pass('Claimed records cannot be immediately reclaimed');

    for (const limit of [0, 51, -1, 1.5]) {

        await assert.rejects(
            () => claimAttachmentRecovery({ limit }, db),
            { code: 'INVALID_RECOVERY_BATCH_SIZE' }
        );
    }

    pass('Invalid recovery batch limits rejected');

} catch (error) {

    failed++;
    console.error('FAIL:', error);

} finally {

    try {

        if (db) {

            await db.query('ROLLBACK');

            db.release();
            db = null;

            pass('Temporary recovery fixtures rolled back');
        }

        if (baseline) {

            assert.deepEqual(
                await snapshot(),
                baseline
            );

            pass('Original 71 recovery records unchanged');
        }

        assert.equal(pool.waitingCount, 0);
        assert.equal(pool.totalCount, pool.idleCount);

        pass('Database connections fully released');

    } catch (error) {

        failed++;
        console.error('CLEANUP FAIL:', error);

    } finally {

        db?.release(true);

        await pool.end();
    }

    console.log('\n========================================');
    console.log(`RECOVERY SCHEDULING: ${passed} PASSED`);
    console.log(`FAILED: ${failed}`);
    console.log('========================================');

    if (failed > 0) {
        process.exitCode = 1;
    }
}
