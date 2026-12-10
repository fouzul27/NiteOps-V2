import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

import {
    claimAttachmentRecovery
} from '../src/services/attachment-recovery.service.js';

let passed = 0;

// RECOVERY_CONCURRENCY_ISOLATION_V2

const schema = 'recovery_test_' +
    randomUUID().replaceAll('-', '');

let schemaCreated = false;
let originalBaseline = null;
let workerA;
let workerB;

let transactionA = false;
let transactionB = false;

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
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

    originalBaseline = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(originalBaseline.rowCount, 71);

    pass('Original 71 recovery records verified');

    const setup = await pool.connect();

    let setupError;

    try {

        await setup.query('BEGIN');

        await setup.query(
            `CREATE SCHEMA "${schema}"`
        );

        await setup.query(`
            CREATE TABLE "${schema}".attachment_upload_tracking (
                LIKE public.attachment_upload_tracking
                INCLUDING ALL
            )
        `);

        await setup.query(`
            CREATE TABLE "${schema}".attachments (
                storage_key VARCHAR PRIMARY KEY
            )
        `);

        await setup.query(`
            INSERT INTO "${schema}".attachment_upload_tracking (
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
            SELECT
                gen_random_uuid()::varchar,
                gen_random_uuid(),
                gen_random_uuid(),
                gen_random_uuid(),
                gen_random_uuid(),
                10,
                repeat('a', 64),
                'cleanup_pending',
                NOW() - INTERVAL '2 hours',
                NOW() - INTERVAL '1 hour',
                NOW() - INTERVAL '30 minutes',
                0
            FROM generate_series(1, 71)
        `);

        await setup.query('COMMIT');

        schemaCreated = true;

    } catch (error) {

        try {
            await setup.query('ROLLBACK');
        } catch (rollbackError) {
            setupError = rollbackError;
        }

        throw error;

    } finally {

        setup.release(setupError);
    }

    pass('Shared isolated recovery schema created');

    const baseline = await pool.query(`
        SELECT *
        FROM "${schema}".attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    assert.ok(
        baseline.rows.every(
            row =>
                row.cleanup_attempts === 0 &&
                row.cleanup_successes === 0 &&
                row.recovery_token === null
        )
    );

    pass('Seventy-one independent recovery fixtures established');

    const originalKeys = new Set(
        originalBaseline.rows.map(row => row.storage_key)
    );

    assert.ok(
        baseline.rows.every(
            row => !originalKeys.has(row.storage_key)
        )
    );

    pass('Fixture identities do not overlap original records');

    const original = new Map(
        baseline.rows.map(row => [
            row.storage_key,
            row
        ])
    );

    const eligible = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM "${schema}".attachment_upload_tracking t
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
            FROM "${schema}".attachments a
            WHERE a.storage_key = t.storage_key
        )
    `);

    assert.equal(eligible.rows[0].count, 71);

    pass('All isolated recovery fixtures eligible for claiming');

    workerA = await pool.connect();
    workerB = await pool.connect();

    const backendA = await workerA.query(
        'SELECT pg_backend_pid() AS pid'
    );

    const backendB = await workerB.query(
        'SELECT pg_backend_pid() AS pid'
    );

    assert.notEqual(
        backendA.rows[0].pid,
        backendB.rows[0].pid
    );

    pass('Independent PostgreSQL worker connections established');

    await workerA.query('BEGIN');
    transactionA = true;

    await workerB.query('BEGIN');
    transactionB = true;

    for (const worker of [workerA, workerB]) {

        await worker.query(
            `SET LOCAL search_path TO "${schema}", pg_catalog`
        );

        const resolution = await worker.query(`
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
    }

    pass('Both workers resolve exclusively to isolated tables');

    await workerA.query(
        "SET LOCAL lock_timeout = '3s'"
    );

    await workerB.query(
        "SET LOCAL lock_timeout = '3s'"
    );

    console.log('\n===== CONCURRENT RECOVERY CLAIMING =====');

    const startedAt = performance.now();

    const results = await Promise.allSettled([

        claimAttachmentRecovery(
            { limit: 20 },
            workerA
        ),

        claimAttachmentRecovery(
            { limit: 20 },
            workerB
        )
    ]);

    for (const result of results) {

        if (result.status === 'rejected') {
            throw result.reason;
        }
    }

    const claimedA = results[0].value;
    const claimedB = results[1].value;

    console.log(
        'Concurrent claim duration:',
        (performance.now() - startedAt).toFixed(2),
        'ms'
    );

    assert.equal(claimedA.length, 20);

    pass('Worker A claims twenty recovery records');

    assert.equal(claimedB.length, 20);

    pass('Worker B claims twenty recovery records');

    const combined = [
        ...claimedA,
        ...claimedB
    ];

    assert.equal(
        new Set(
            combined.map(row => row.storage_key)
        ).size,
        40
    );

    pass('No duplicate recovery records claimed');

    assert.equal(
        new Set(
            combined.map(row => row.recovery_token)
        ).size,
        40
    );

    pass('All recovery ownership tokens unique');

    assert.ok(
        combined.every(row =>
            row.status === 'cleaning'
        )
    );

    pass('All claimed records enter cleaning state');

    assert.ok(
        combined.every(row =>
            row.recovery_lease_expires_at >
            row.recovery_started_at
        )
    );

    pass('Every claimed record receives a valid recovery lease');

    assert.ok(
        combined.every(row =>
            row.cleanup_attempts ===
            original.get(row.storage_key).cleanup_attempts + 1
        )
    );

    pass('Cleanup attempt counters increment correctly');

    const remaining = await claimAttachmentRecovery(
        { limit: 50 },
        workerA
    );

    assert.equal(remaining.length, 31);

    pass('Remaining thirty-one records claimed without blocking');

    const all = [
        ...combined,
        ...remaining
    ];

    assert.equal(
        new Set(
            all.map(row => row.storage_key)
        ).size,
        71
    );

    pass('All seventy-one records have exclusive ownership');

    const exhausted = await claimAttachmentRecovery(
        { limit: 50 },
        workerB
    );

    assert.equal(exhausted.length, 0);

    pass('No additional records available while ownership is active');

    console.log('\n===== ACTIVE OWNERSHIP PROTECTION =====');

    const selected = claimedA[0];

    const active = await workerA.query(`
        SELECT
            recovery_token,
            recovery_lease_expires_at > clock_timestamp()
                AS active
        FROM attachment_upload_tracking
        WHERE storage_key = $1
    `, [selected.storage_key]);

    assert.equal(
        active.rows[0].recovery_token,
        selected.recovery_token
    );

    assert.equal(active.rows[0].active, true);

    pass('Original worker ownership remains active');

    const premature = await claimAttachmentRecovery(
        { limit: 1 },
        workerA
    );

    assert.equal(premature.length, 0);

    pass('Active recovery ownership cannot be reclaimed');

    console.log('\n===== SIMULATED WORKER CRASH =====');

    const expired = await workerA.query(`
        UPDATE attachment_upload_tracking
        SET
            recovery_started_at =
                clock_timestamp() - INTERVAL '3 minutes',

            recovery_lease_expires_at =
                clock_timestamp() - INTERVAL '1 minute'

        WHERE storage_key = $1
          AND recovery_token = $2
          AND status = 'cleaning'

        RETURNING storage_key
    `, [
        selected.storage_key,
        selected.recovery_token
    ]);

    assert.equal(expired.rowCount, 1);

    pass('Interrupted worker lease expiration simulated');

    const reclaimed = await claimAttachmentRecovery(
        { limit: 1 },
        workerA
    );

    assert.equal(reclaimed.length, 1);

    pass('Expired recovery ownership successfully reclaimed');

    assert.equal(
        reclaimed[0].storage_key,
        selected.storage_key
    );

    pass('Correct interrupted recovery record reclaimed');

    assert.notEqual(
        reclaimed[0].recovery_token,
        selected.recovery_token
    );

    pass('Reclaimed record receives a new ownership token');

    assert.equal(
        reclaimed[0].cleanup_attempts,
        selected.cleanup_attempts + 1
    );

    pass('Reclamation increments cleanup attempt counter');

    const stale = await workerA.query(`
        SELECT storage_key
        FROM attachment_upload_tracking
        WHERE storage_key = $1
          AND recovery_token = $2
          AND status = 'cleaning'
          AND recovery_lease_expires_at > clock_timestamp()
    `, [
        selected.storage_key,
        selected.recovery_token
    ]);

    assert.equal(stale.rowCount, 0);

    pass('Previous recovery ownership token no longer valid');

    const current = await workerA.query(`
        SELECT storage_key
        FROM attachment_upload_tracking
        WHERE storage_key = $1
          AND recovery_token = $2
          AND status = 'cleaning'
          AND recovery_lease_expires_at > clock_timestamp()
    `, [
        selected.storage_key,
        reclaimed[0].recovery_token
    ]);

    assert.equal(current.rowCount, 1);

    pass('Replacement ownership token is valid');

    console.log('\n===== TRANSACTION ROLLBACK =====');

    await workerA.query('ROLLBACK');
    transactionA = false;

    await workerB.query('ROLLBACK');
    transactionB = false;

    pass('Both recovery worker transactions rolled back');

    workerA.release();
    workerA = null;

    workerB.release();
    workerB = null;

    pass('Both worker connections released');

    const isolatedFinal = await pool.query(`
        SELECT *
        FROM "${schema}".attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.deepEqual(
        isolatedFinal.rows,
        baseline.rows
    );

    pass('All isolated fixture changes rolled back exactly');

    await pool.query(
        `DROP SCHEMA "${schema}" CASCADE`
    );

    schemaCreated = false;

    const removed = await pool.query(
        'SELECT nspname FROM pg_namespace WHERE nspname = $1',
        [schema]
    );

    assert.equal(removed.rowCount, 0);

    pass('Isolated test schema fully removed');

    const final = await pool.query(`
        SELECT *
        FROM public.attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.deepEqual(
        final.rows,
        originalBaseline.rows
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

    assert.equal(passed, 34);

    console.log(
        `\nRECOVERY CONCURRENCY V2: ${passed}/34 PASSED`
    );

    console.log('No permanent recovery claims created.');
    console.log('No physical attachment files deleted.');
    console.log('All original recovery records preserved.');

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    for (const [client, transaction] of [
        [workerA, transactionA],
        [workerB, transactionB]
    ]) {

        if (!client) continue;

        let releaseError;

        try {

            if (transaction) {
                await client.query('ROLLBACK');
            }

        } catch (error) {

            releaseError = error;

            console.error(
                'Transaction rollback failed:',
                error.code || error.name
            );

            process.exitCode = 1;

        } finally {

            client.release(releaseError);
        }
    }

    try {

        if (schemaCreated) {

            await pool.query(
                `DROP SCHEMA "${schema}" CASCADE`
            );

            schemaCreated = false;
        }

        if (originalBaseline !== null) {

            const preserved = await pool.query(`
                SELECT *
                FROM public.attachment_upload_tracking
                ORDER BY storage_key
            `);

            assert.deepEqual(
                preserved.rows,
                originalBaseline.rows
            );
        }

    } catch (error) {

        console.error(
            'Final isolation verification failed:',
            error
        );

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}
