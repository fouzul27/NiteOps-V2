import assert from 'node:assert/strict';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';


let passed = 0;

let organizationId;

let teamId;

let administratorId;

let ticketId;


function pass(message) {

    passed++;

    console.log(`PASS ${passed}: ${message}`);
}


const checksum = createHash('sha256')
    .update('NiteOps')
    .digest('hex');


async function insertAttachment(db = pool) {

    const result = await db.query(`
        INSERT INTO attachments (
            organization_id,
            ticket_id,
            uploaded_by,
            original_filename,
            storage_key,
            mime_type,
            size_bytes,
            visibility,
            checksum_sha256
        )
        VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9
        )
        RETURNING id, storage_key
    `, [
        organizationId,
        ticketId,
        administratorId,
        'concurrency-test.txt',
        randomUUID(),
        'text/plain',
        7,
        'public',
        checksum
    ]);

    return result.rows[0];
}


async function getState(db = pool) {

    const result = await db.query(`
        SELECT
            t.attachment_count,
            t.version,
            t.updated_at,
            (
                SELECT COUNT(*)::int
                FROM attachments a
                WHERE a.ticket_id = t.id
                  AND a.organization_id = t.organization_id
            ) AS actual_count
        FROM tickets t
        WHERE t.id = $1
    `, [ticketId]);

    return result.rows[0];
}


async function runConcurrentUploads(total) {

    const started = performance.now();

    const results = await Promise.allSettled(

        Array.from(
            { length: total },
            () => insertAttachment()
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    console.log({
        attempted: total,
        successful: successful.length,
        rejected: rejected.length,
        durationMs: (
            performance.now() - started
        ).toFixed(2)
    });

    return {
        successful,
        rejected
    };
}


async function cleanupOrganizationFixture(orgId) {
    if (!orgId) {
        return;
    }

    const cleanupDb = await pool.connect();
    try {
        await cleanupDb.query('BEGIN');
        await cleanupDb.query(
            'DELETE FROM users WHERE organization_id = $1',
            [orgId]
        );
        await cleanupDb.query(
            'DELETE FROM support_teams WHERE organization_id = $1',
            [orgId]
        );
        await cleanupDb.query(
            'DELETE FROM organizations WHERE id = $1',
            [orgId]
        );
        await cleanupDb.query('COMMIT');
    } catch (cleanupError) {
        await cleanupDb.query('ROLLBACK').catch(() => {});
        throw cleanupError;
    } finally {
        cleanupDb.release();
    }
}


try {

    assertTestDatabaseEnvironment();


    console.log('\n===== TEST FIXTURE =====');

    const suffix = randomUUID().slice(0, 8);
    organizationId = randomUUID();
    teamId = randomUUID();
    administratorId = randomUUID();

    const setupDb = await pool.connect();
    try {
        await setupDb.query('BEGIN');

        await setupDb.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            organizationId,
            `ATT-CONC-${suffix}`,
            `Attachment Concurrency Test ${suffix}`,
            `att-conc-${suffix}@example.invalid`
        ]);

        await setupDb.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, $3, 'active')
        `, [
            teamId,
            organizationId,
            `Attachment Concurrency Team ${suffix}`
        ]);

        await setupDb.query(`
            INSERT INTO users (
                id, organization_id, team_id,
                name, username, email,
                password_hash, role,
                status, must_change_password
            )
            VALUES (
                $1, $2, $3,
                'Attachment Concurrency Admin', $4, $5,
                'TEST_ONLY_INVALID_HASH',
                'administrator', 'active', FALSE
            )
        `, [
            administratorId,
            organizationId,
            teamId,
            `att-conc-admin-${suffix}`,
            `att-conc-admin-${suffix}@example.invalid`
        ]);

        await setupDb.query('COMMIT');
    } catch (setupError) {
        await setupDb.query('ROLLBACK').catch(() => {});
        throw setupError;
    } finally {
        setupDb.release();
    }

    pass('Isolated test organization and support team prepared');


    const ticket = await pool.query(`
        INSERT INTO tickets (
            organization_id,
            team_id,
            created_by,
            assigned_to,
            assigned_by,
            assigned_at,
            status,
            subject,
            description
        )
        VALUES ($1, $2, $3, $3, $3, NOW(), 'assigned', $4, $5)
        RETURNING id
    `, [
        organizationId,
        teamId,
        administratorId,
        'Attachment concurrency test',
        'Temporary concurrent attachment capacity test'
    ]);

    ticketId = ticket.rows[0].id;

    const initial = await getState();

    assert.equal(initial.attachment_count, 0);

    pass('Initial attachment counter is zero');

    assert.equal(initial.actual_count, 0);

    pass('Initial attachment records are zero');


    console.log('\n===== 50 CONCURRENT UPLOADS =====');

    const first = await runConcurrentUploads(50);

    assert.equal(first.successful.length, 20);

    pass('Exactly 20 concurrent inserts succeeded');

    assert.equal(first.rejected.length, 30);

    pass('Exactly 30 excess inserts rejected');

    assert.ok(
        first.rejected.every(
            result =>
                result.reason.code === '23514' &&
                result.reason.message.includes(
                    'Ticket attachment capacity exceeded'
                )
        )
    );

    pass('All rejected inserts blocked by capacity constraint');


    assert.equal(
        new Set(
            first.successful.map(
                result => result.value.id
            )
        ).size,
        20
    );

    pass('All successful attachment IDs unique');


    assert.equal(
        new Set(
            first.successful.map(
                result => result.value.storage_key
            )
        ).size,
        20
    );

    pass('All successful storage keys unique');


    const full = await getState();

    assert.equal(full.attachment_count, 20);

    pass('Counter never exceeds capacity');

    assert.equal(full.actual_count, 20);

    pass('Actual attachment count matches capacity');

    assert.equal(full.version, initial.version);

    pass('Concurrent inserts preserve ticket version');

    assert.deepEqual(
        full.updated_at,
        initial.updated_at
    );

    pass('Concurrent inserts preserve ticket timestamp');


    console.log('\n===== CAPACITY RECOVERY =====');

    const removed = await pool.query(`
        DELETE FROM attachments
        WHERE ticket_id = $1
          AND id IN (
              SELECT id
              FROM attachments
              WHERE ticket_id = $1
              ORDER BY id
              LIMIT 5
          )
        RETURNING id
    `, [ticketId]);

    assert.equal(removed.rowCount, 5);

    pass('Five attachments removed');

    const reduced = await getState();

    assert.equal(reduced.attachment_count, 15);

    pass('Five capacity slots released');

    assert.equal(reduced.actual_count, 15);

    pass('Counter matches remaining records');


    const second = await runConcurrentUploads(25);

    assert.equal(second.successful.length, 5);

    pass('Exactly five available slots reused');

    assert.equal(second.rejected.length, 20);

    pass('Twenty excess replacement inserts rejected');

    assert.ok(
        second.rejected.every(
            result =>
                result.reason.code === '23514' &&
                result.reason.message.includes(
                    'Ticket attachment capacity exceeded'
                )
        )
    );

    pass('Replacement failures caused by capacity enforcement');


    const refilled = await getState();

    assert.equal(refilled.attachment_count, 20);

    pass('Refilled counter equals maximum capacity');

    assert.equal(refilled.actual_count, 20);

    pass('Refilled records match counter');


    console.log('\n===== TRANSACTION ROLLBACK =====');

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await db.query(`
            DELETE FROM attachments
            WHERE ticket_id = $1
        `, [ticketId]);

        const empty = await getState(db);

        assert.equal(empty.attachment_count, 0);

        pass('Transactional deletion releases capacity');

        assert.equal(empty.actual_count, 0);

        pass('Transactional attachment records removed');


        for (let i = 0; i < 10; i++) {

            await insertAttachment(db);
        }

        const temporary = await getState(db);

        assert.equal(
            temporary.attachment_count,
            10
        );

        pass('Transactional inserts reserve capacity');

        assert.equal(
            temporary.actual_count,
            10
        );

        pass('Transactional records match counter');

    } finally {

        try {

            await db.query('ROLLBACK');

        } finally {

            db.release();
        }
    }


    const restored = await getState();

    assert.equal(restored.attachment_count, 20);

    pass('Rollback restores original counter');

    assert.equal(restored.actual_count, 20);

    pass('Rollback restores original records');


    console.log('\n===== CONCURRENT REMOVAL =====');

    const attachments = await pool.query(`
        SELECT id
        FROM attachments
        WHERE ticket_id = $1
    `, [ticketId]);

    const deletions = await Promise.all(

        attachments.rows.map(
            attachment => pool.query(`
                DELETE FROM attachments
                WHERE id = $1
                  AND ticket_id = $2
                RETURNING id
            `, [
                attachment.id,
                ticketId
            ])
        )
    );

    assert.equal(
        deletions.reduce(
            (total, result) =>
                total + result.rowCount,
            0
        ),
        20
    );

    pass('All 20 concurrent removals completed');


    const final = await getState();

    assert.equal(final.attachment_count, 0);

    pass('Concurrent removals release all capacity');

    assert.equal(final.actual_count, 0);

    pass('No residual attachment records');

    assert.equal(final.version, initial.version);

    pass('Ticket version remains unchanged');

    assert.deepEqual(
        final.updated_at,
        initial.updated_at
    );

    pass('Ticket timestamp remains unchanged');


    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');


    console.log('\n====================================');

    console.log(
        `ATTACHMENT CONCURRENCY: ${passed} PASSED`
    );

    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error.message);

    console.error(error.stack);

    process.exitCode = 1;

} finally {

    try {

        await assertTestCleanupAllowed(pool);

        if (ticketId) {

            await pool.query(`
                DELETE FROM attachments
                WHERE ticket_id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId
            ]);

            await pool.query(`
                DELETE FROM tickets
                WHERE id = $1
                  AND organization_id = $2
            `, [
                ticketId,
                organizationId
            ]);

            const remaining = await pool.query(`
                SELECT COUNT(*)::int AS total
                FROM tickets
                WHERE id = $1
            `, [ticketId]);

            assert.equal(
                remaining.rows[0].total,
                0
            );
        }

        await cleanupOrganizationFixture(organizationId);

        console.log('Temporary test fixture cleaned.');

    } catch (error) {

        console.error(
            'CLEANUP FAILED:',
            error.message
        );

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}
