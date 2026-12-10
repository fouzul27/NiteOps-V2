import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import pool from '../src/config/database.js';
import { assertTestDatabaseEnvironment } from './helpers/test-db.js';

let passed = 0;
let db;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

async function reject(label, operation, code) {

    await db.query('SAVEPOINT attachment_test');

    try {
        await assert.rejects(
            operation,
            error => error.code === code
        );
    } finally {
        await db.query(
            'ROLLBACK TO SAVEPOINT attachment_test'
        );

        await db.query(
            'RELEASE SAVEPOINT attachment_test'
        );
    }

    pass(label);
}

try {

    assertTestDatabaseEnvironment();

    db = await pool.connect();

    await db.query('BEGIN');

    const organizationId = randomUUID();
    const teamId = randomUUID();
    const administratorId = randomUUID();
    const suffix = randomUUID().slice(0, 8);

    await db.query(`
        INSERT INTO organizations (
            id, code, name, email, status
        )
        VALUES ($1, $2, $3, $4, 'active')
    `, [
        organizationId,
        `ATT-DB-${suffix}`,
        `Attachment DB Test Org ${suffix}`,
        `att-db-${suffix}@example.invalid`
    ]);

    await db.query(`
        INSERT INTO support_teams (
            id, organization_id, name, status
        )
        VALUES ($1, $2, $3, 'active')
    `, [
        teamId,
        organizationId,
        `Attachment DB Team ${suffix}`
    ]);

    await db.query(`
        INSERT INTO users (
            id, organization_id, team_id,
            name, username, email,
            password_hash, role,
            status, must_change_password
        )
        VALUES (
            $1, $2, $3,
            'Attachment DB Test Admin', $4, $5,
            'TEST_ONLY_INVALID_HASH',
            'administrator', 'active', FALSE
        )
    `, [
        administratorId,
        organizationId,
        teamId,
        `att-db-admin-${suffix}`,
        `att-db-admin-${suffix}@example.invalid`
    ]);

    pass('Isolated test organization and support team prepared');

    const ticketResult = await db.query(`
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
        RETURNING id, attachment_count, version, updated_at
    `, [
        organizationId,
        teamId,
        administratorId,
        'Attachment database security test',
        'Temporary attachment security test ticket'
    ]);

    const ticket = ticketResult.rows[0];

    assert.equal(ticket.attachment_count, 0);

    pass('New ticket starts with zero attachments');

    const checksum = createHash('sha256')
        .update('NiteOps')
        .digest('hex');

    async function insertAttachment(overrides = {}) {

        const data = {
            organizationId,
            ticketId: ticket.id,
            uploadedBy: administratorId,
            filename: 'report.txt',
            storageKey: randomUUID(),
            mimeType: 'text/plain',
            sizeBytes: 7,
            visibility: 'public',
            checksum,
            ...overrides
        };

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
            RETURNING *
        `, [
            data.organizationId,
            data.ticketId,
            data.uploadedBy,
            data.filename,
            data.storageKey,
            data.mimeType,
            data.sizeBytes,
            data.visibility,
            data.checksum
        ]);

        return result.rows[0];
    }

    async function getCounter() {

        const result = await db.query(`
            SELECT attachment_count
            FROM tickets
            WHERE id = $1
        `, [ticket.id]);

        return result.rows[0].attachment_count;
    }

    const first = await insertAttachment();

    assert.equal(first.checksum_sha256, checksum);

    pass('Valid attachment accepted');

    assert.equal(await getCounter(), 1);

    pass('Attachment counter incremented');

    await reject(
        'Missing checksum rejected',
        () => insertAttachment({ checksum: null }),
        '23502'
    );

    await reject(
        'Invalid checksum rejected',
        () => insertAttachment({ checksum: 'invalid' }),
        '23514'
    );

    await reject(
        'Uppercase checksum rejected',
        () => insertAttachment({
            checksum: 'A'.repeat(64)
        }),
        '23514'
    );

    await reject(
        'Non-hexadecimal checksum rejected',
        () => insertAttachment({
            checksum: 'z'.repeat(64)
        }),
        '23514'
    );

    await reject(
        'Zero-byte attachment rejected',
        () => insertAttachment({ sizeBytes: 0 }),
        '23514'
    );

    await reject(
        'Negative file size rejected',
        () => insertAttachment({ sizeBytes: -1 }),
        '23514'
    );

    await reject(
        'Oversized attachment rejected',
        () => insertAttachment({
            sizeBytes: 10485761
        }),
        '23514'
    );

    await reject(
        'Unsafe storage key rejected',
        () => insertAttachment({
            storageKey: '../secret.txt'
        }),
        '23514'
    );

    await reject(
        'Duplicate storage key rejected',
        () => insertAttachment({
            storageKey: first.storage_key
        }),
        '23505'
    );

    await reject(
        'Empty filename rejected',
        () => insertAttachment({ filename: '' }),
        '23514'
    );

    await reject(
        'Whitespace filename rejected',
        () => insertAttachment({ filename: '   ' }),
        '23514'
    );

    assert.equal(await getCounter(), 1);

    pass('Rejected inserts do not consume capacity');

    const internal = await insertAttachment({
        visibility: 'internal'
    });

    pass('Administrator internal attachment accepted');

    await reject(
        'Internal attachment cannot become public',
        () => db.query(`
            UPDATE attachments
            SET visibility = 'public'
            WHERE id = $1
        `, [internal.id]),
        '23514'
    );

    await reject(
        'Storage key cannot be replaced',
        () => db.query(`
            UPDATE attachments
            SET storage_key = $1
            WHERE id = $2
        `, [randomUUID(), first.id]),
        '23514'
    );

    await reject(
        'Original filename cannot be modified',
        () => db.query(`
            UPDATE attachments
            SET original_filename = 'changed.txt'
            WHERE id = $1
        `, [first.id]),
        '23514'
    );

    await reject(
        'Checksum cannot be modified',
        () => db.query(`
            UPDATE attachments
            SET checksum_sha256 = $1
            WHERE id = $2
        `, ['b'.repeat(64), first.id]),
        '23514'
    );

    await reject(
        'Attachment size cannot be modified',
        () => db.query(`
            UPDATE attachments
            SET size_bytes = size_bytes + 1
            WHERE id = $1
        `, [first.id]),
        '23514'
    );

    const maximum = await insertAttachment({
        sizeBytes: 10485760
    });

    assert.equal(
        Number(maximum.size_bytes),
        10485760
    );

    pass('Exact maximum file size accepted');

    while (await getCounter() < 20) {
        await insertAttachment();
    }

    assert.equal(await getCounter(), 20);

    pass('Exactly 20 attachments accepted');

    await reject(
        'Twenty-first attachment rejected',
        () => insertAttachment(),
        '23514'
    );

    assert.equal(await getCounter(), 20);

    pass('Rejected overflow preserves capacity');

    await db.query(`
        DELETE FROM attachments
        WHERE id = $1
    `, [first.id]);

    assert.equal(await getCounter(), 19);

    pass('Removal releases attachment capacity');

    await insertAttachment();

    assert.equal(await getCounter(), 20);

    pass('Released capacity can be reused');

    const actual = await db.query(`
        SELECT COUNT(*)::int AS total
        FROM attachments
        WHERE ticket_id = $1
    `, [ticket.id]);

    assert.equal(actual.rows[0].total, 20);

    pass('Physical database count matches counter');

    const unchanged = await db.query(`
        SELECT version, updated_at
        FROM tickets
        WHERE id = $1
    `, [ticket.id]);

    assert.equal(
        unchanged.rows[0].version,
        ticket.version
    );

    pass('Attachment counter does not change ticket version');

    assert.deepEqual(
        unchanged.rows[0].updated_at,
        ticket.updated_at
    );

    pass('Attachment counter preserves ticket timestamp');

    await db.query('SAVEPOINT rollback_test');

    await db.query(`
        DELETE FROM attachments
        WHERE ticket_id = $1
    `, [ticket.id]);

    assert.equal(await getCounter(), 0);

    pass('Bulk removal releases all capacity');

    await db.query('ROLLBACK TO SAVEPOINT rollback_test');

    assert.equal(await getCounter(), 20);

    pass('Rollback restores attachment counter');

    await db.query('RELEASE SAVEPOINT rollback_test');

    console.log('\n====================================');
    console.log(`ATTACHMENT DATABASE SECURITY: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    try {

        if (db) {
            try {
                await db.query('ROLLBACK');
                console.log('Test records rolled back.');
            } finally {
                db.release();
            }
        }

    } finally {
        await pool.end();
    }
}
