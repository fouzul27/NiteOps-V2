
import { mock } from 'node:test';

let saveCalls = 0;
let removeCalls = 0;

let failSaveAt = 0;
let failRemoveAt = 0;

const savedKeys = new Set();

const storageModule = await import(
    '../src/services/storage.service.js'
);

const originalStorage = storageModule.attachmentStorage;

function storageError(message) {

    return Object.assign(
        new Error(message),
        { code: 'EIO' }
    );
}

const mockedStorage = Object.freeze({

    ...originalStorage,

    async save(...args) {

        saveCalls++;

        if (
            failSaveAt > 0 &&
            saveCalls === failSaveAt
        ) {

            throw storageError(
                'Simulated file save failure'
            );
        }

        const result = await originalStorage.save(
            ...args
        );

        savedKeys.add(result.storageKey);

        return result;
    },

    async remove(...args) {

        removeCalls++;

        if (
            failRemoveAt > 0 &&
            removeCalls === failRemoveAt
        ) {

            throw storageError(
                'Simulated file cleanup failure'
            );
        }

        return originalStorage.remove(...args);
    }
});

const storageMock = mock.module(
    '../src/services/storage.service.js',
    {
        namedExports: {
            ...storageModule,
            attachmentStorage: mockedStorage
        }
    }
);

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';



const suffix = randomUUID();
const fixtures = [];

// RELIABILITY_REGRESSION_V2
let originalRecovery = null;

async function recoverySnapshot() {
    const result = await pool.query(
        'SELECT * FROM attachment_upload_tracking ORDER BY storage_key'
    );

    return result.rows;
}

async function fixtureRecovery(organizationId) {
    const result = await pool.query(
        'SELECT * FROM attachment_upload_tracking WHERE organization_id = $1 ORDER BY storage_key',
        [organizationId]
    );

    return result.rows;
}

async function assertAbsent(key) {
    await assert.rejects(
        () => originalStorage.read(key),
        { code: 'STORAGE_FILE_NOT_FOUND' }
    );
}

async function verifyRecovery(
    fixture,
    ticketId,
    expectedCount,
    presentKeys = []
) {
    const rows = await fixtureRecovery(fixture.id);

    assert.equal(rows.length, expectedCount);

    const keys = new Set(rows.map(row => row.storage_key));

    assert.equal(keys.size, expectedCount);

    for (const key of presentKeys) {
        assert.ok(keys.has(key));
    }

    for (const row of rows) {

        assert.equal(row.ticket_id, ticketId);
        assert.equal(row.status, 'cleanup_pending');
        assert.equal(row.last_error_code, 'EIO');
        assert.equal(row.cleanup_attempts, 0);
        assert.equal(row.cleanup_successes, 0);
        assert.equal(row.recovery_token, null);

        if (!presentKeys.includes(row.storage_key)) {
            await assertAbsent(row.storage_key);
        }
    }

    const conflicts = await pool.query(
        'SELECT COUNT(*)::integer AS count FROM attachment_upload_tracking t JOIN attachments a ON a.storage_key = t.storage_key WHERE t.organization_id = $1',
        [fixture.id]
    );

    assert.equal(conflicts.rows[0].count, 0);

    return rows;
}

let passed = 0;
let superAdminId;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function reject(name, callback, code) {
    await assert.rejects(
        callback,
        error => error.code === code
    );

    pass(name);
}

async function createFixture(label) {

    const fixture = {
        id: randomUUID(),
        adminId: randomUUID(),
        clientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Ticket Update Test ${label} ${suffix}`
    };

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            fixture.id,
            `UPDATE-${label}-${suffix.slice(0, 20)}`,
            fixture.name,
            `${fixture.id}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, $3, 'active')
        `, [
            fixture.id,
            fixture.id,
            `Test Support Team ${label}`
        ]);

        for (const user of [
            {
                id: fixture.adminId,
                role: 'administrator'
            },
            {
                id: fixture.clientId,
                role: 'client'
            }
        ]) {

            await db.query(`
                INSERT INTO users (
                    id, organization_id, team_id,
                    name, username, email,
                    password_hash, role,
                    status, must_change_password
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    'TEST_ONLY_INVALID_HASH',
                    $7, 'active', FALSE
                )
            `, [
                user.id,
                fixture.id,
                fixture.id,
                `Assignment Test ${user.role}`,
                `update-${user.id}`,
                `${user.id}@example.invalid`,
                user.role
            ]);
        }

        await db.query(`
            INSERT INTO organization_licenses (
                id, organization_id,
                starts_at, expires_at,
                max_users, created_by
            )
            VALUES (
                $1, $2,
                NOW() - INTERVAL '1 day',
                NOW() + INTERVAL '365 days',
                100, $3
            )
        `, [
            fixture.licenseId,
            fixture.id,
            superAdminId
        ]);

        await db.query('COMMIT');

        fixtures.push(fixture);

        return fixture;

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

async function makeTicket(fixture, subject) {

    const result = await createTicket(
        fixture.clientId,
        {
            subject,
            description:
                'Temporary ticket update integration test.'
        }
    );

    return result.ticket;
}

async function assignmentCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_assigned'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_assigned'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_assigned'
            ) AS notifications
    `, [ticketId]);

    return result.rows[0];
}

async function cleanup(fixture) {

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        const identity = await db.query(`
            SELECT id
            FROM organizations
            WHERE id = $1 AND name = $2
            FOR UPDATE
        `, [fixture.id, fixture.name]);

        assert.equal(identity.rowCount, 1);

        for (const table of [
            'notifications',
            'audit_logs',
            'attachments',
            'sla_events',
            'ticket_messages',
            'ticket_history',
            'tickets',
            'sla_policies'
        ]) {

            await db.query(`
                DELETE FROM ${table}
                WHERE organization_id = $1
            `, [fixture.id]);
        }

        await db.query(`
            DELETE FROM license_history
            WHERE license_id = $1
        `, [fixture.licenseId]);

        await db.query(`
            DELETE FROM organization_licenses
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM sessions
            WHERE user_id IN (
                SELECT id FROM users
                WHERE organization_id = $1
            )
        `, [fixture.id]);

        await db.query(`
            DELETE FROM users
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM support_teams
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM organizations
            WHERE id = $1 AND name = $2
        `, [fixture.id, fixture.name]);

        await db.query('COMMIT');

        console.log(`Cleaned fixture: ${fixture.id}`);

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

async function updateCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_updated'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_updated'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'recalculated'
            ) AS recalculations
    `, [ticketId]);

    return result.rows[0];
}

async function addPolicy(
    fixture,
    priority,
    response,
    resolution,
    pause = true
) {

    const result = await pool.query(`
        INSERT INTO sla_policies (
            organization_id,
            priority,
            first_response_minutes,
            resolution_minutes,
            warning_percentage,
            pause_on_waiting_client,
            is_active
        )
        VALUES ($1, $2, $3, $4, 80, $5, TRUE)
        RETURNING id
    `, [
        fixture.id,
        priority,
        response,
        resolution,
        pause
    ]);

    return result.rows[0].id;
}

function milliseconds(value) {
    return new Date(value).getTime();
}




async function statusCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_status_changed'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_status_changed'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'paused'
            ) AS paused,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function prepareAssigned(fixture, subject) {

    const ticket = await makeTicket(
        fixture,
        subject
    );

    const assigned = await assignTicket(
        fixture.adminId,
        ticket.id,
        {
            administratorId: fixture.adminId,
            version: ticket.version
        }
    );

    return assigned.ticket;
}




async function prepareWorking(fixture, subject) {

    const assigned = await prepareAssigned(
        fixture,
        subject
    );

    const started = await updateTicketStatus(
        fixture.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: assigned.version
        }
    );

    return started.ticket;
}


async function resolutionCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_resolved'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_resolved'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_resolved'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'met'
            ) AS met,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'breached'
            ) AS breached,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function resolve(
    fixture,
    ticket,
    actorId = fixture.adminId
) {

    return resolveTicket(
        actorId,
        ticket.id,
        {
            resolution: 'Issue investigated and successfully resolved.',
            version: ticket.version
        }
    );
}






import {
    attachmentStorage
} from '../src/services/storage.service.js';

import { readdir } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';

const attachmentTicketIds = new Set();

const storageRoot = resolvePath(
    'uploads/attachments'
);

async function storageSnapshot() {

    return (
        await readdir(storageRoot, {
            recursive: true
        })
    ).sort();
}

function makeFiles() {

    return Array.from(
        { length: 3 },
        (_, index) => ({
            originalname: `rollback-${index}.txt`,
            mimetype: 'text/plain',
            buffer: Buffer.from(
                `NiteOps rollback test ${index}`
            )
        })
    );
}

async function getState(ticketId) {

    const ticket = await pool.query(`
        SELECT *
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    const attachments = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const history = await pool.query(`
        SELECT *
        FROM ticket_history
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const audit = await pool.query(`
        SELECT *
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
        ORDER BY id
    `, [ticketId]);

    return {
        ticket: ticket.rows[0],
        attachments: attachments.rows,
        history: history.rows,
        audit: audit.rows
    };
}

async function forceFailure(
    pattern,
    occurrence,
    operation
) {

    const originalConnect = pool.connect;

    let matched = 0;

    pool.connect = async function (...args) {

        const db = await originalConnect.apply(
            this,
            args
        );

        const originalQuery = db.query;
        const originalRelease = db.release;

        db.query = function (...queryArgs) {

            const sql =
                typeof queryArgs[0] === 'string'
                    ? queryArgs[0]
                    : queryArgs[0]?.text || '';

            if (pattern.test(sql)) {

                matched++;

                if (matched === occurrence) {

                    return originalQuery.call(
                        this,
                        'SELECT 1 / 0'
                    );
                }
            }

            return originalQuery.apply(
                this,
                queryArgs
            );
        };

        db.release = function (...releaseArgs) {

            db.query = originalQuery;
            db.release = originalRelease;

            return originalRelease.apply(
                this,
                releaseArgs
            );
        };

        return db;
    };

    try {

        await assert.rejects(
            operation,
            error => error.code === '22012'
        );

        assert.equal(matched, occurrence);

    } finally {

        pool.connect = originalConnect;
    }
}



const { createTicket, getTicketDetails, assignTicket, updateTicket, updateTicketStatus, resolveTicket, uploadTicketAttachments } = await import('../src/services/ticket.service.js');


function resetFailures() {

    saveCalls = 0;
    removeCalls = 0;

    failSaveAt = 0;
    failRemoveAt = 0;
}

try {

    assertTestDatabaseEnvironment();

    assert.equal(
        process.env.ATTACHMENT_STORAGE_DRIVER || 'local',
        'local'
    );

    originalRecovery = await recoverySnapshot();

    assert.ok(Array.isArray(originalRecovery));

    pass(`Original ${originalRecovery.length} recovery records captured`);

    const admin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);

    superAdminId = admin.rows[0].id;

    pass('Active Super Admin available');

    const a = await createFixture('A');

    pass('Temporary organization created');

    const ticket = await prepareAssigned(
        a,
        'Physical storage failure reliability test'
    );

    attachmentTicketIds.add(ticket.id);

    pass('Temporary ticket created');

    await uploadTicketAttachments(
        a.adminId,
        ticket.id,
        [makeFiles()[0]]
    );

    assert.equal(saveCalls, 1);

    pass('Storage mock connected to upload service');

    const baseline = await getState(ticket.id);

    const baselineFiles = await storageSnapshot();

    assert.equal(
        baseline.attachments.length,
        1
    );

    pass('Existing attachment baseline established');


    console.log('\n===== FILE SAVE FAILURES =====');

    for (const failurePoint of [1, 2, 3]) {

        resetFailures();

        failSaveAt = failurePoint;

        console.log(
            `\nSimulating failure at file ${failurePoint}`
        );

        await assert.rejects(
            () => uploadTicketAttachments(
                a.adminId,
                ticket.id,
                makeFiles()
            ),
            error => error.code === 'EIO'
        );

        pass('Storage failure propagated');

        assert.equal(saveCalls, failurePoint);

        pass('Failure occurred at intended file');

        assert.deepEqual(
            await getState(ticket.id),
            baseline
        );

        pass('Database transaction fully rolled back');

        assert.deepEqual(
            await storageSnapshot(),
            baselineFiles
        );

        pass('Partial batch files fully removed');

        assert.equal(
            removeCalls,
            failurePoint - 1
        );

        pass('Expected cleanup operations performed');

        await verifyRecovery(
            a,
            ticket.id,
            failurePoint * 3
        );

        pass('Failed batch retains three durable cleanup records');

        const existing = baseline.attachments[0];

        const recovered = await originalStorage.read(
            existing.storage_key,
            {
                sizeBytes: existing.size_bytes,
                checksum: existing.checksum_sha256
            }
        );

        assert.deepEqual(
            recovered.buffer,
            makeFiles()[0].buffer
        );

        pass('Existing attachment remains intact');

        assert.equal(pool.waitingCount, 0);

        assert.equal(
            pool.totalCount,
            pool.idleCount
        );

        pass('Database connections released');
    }


    console.log('\n===== CLEANUP FAILURE =====');

    resetFailures();

    failSaveAt = 3;

    failRemoveAt = 1;

    await assert.rejects(
        () => uploadTicketAttachments(
            a.adminId,
            ticket.id,
            makeFiles()
        ),
        error => {

            assert.ok(
                error instanceof AggregateError
            );

            assert.equal(error.errors.length, 2);

            assert.ok(
                error.errors.every(
                    item => item.code === 'EIO'
                )
            );

            return true;
        }
    );

    pass('Combined upload and cleanup failure reported');

    assert.deepEqual(
        await getState(ticket.id),
        baseline
    );

    pass('Database rolled back despite cleanup failure');

    assert.equal(removeCalls, 2);

    pass('Remaining cleanup operations still attempted');

    const remaining = (
        await storageSnapshot()
    ).filter(
        item => !baselineFiles.includes(item)
    );

    assert.equal(remaining.length, 1);

    pass('Failed cleanup leaves one detectable orphan');

    await verifyRecovery(
        a,
        ticket.id,
        12,
        remaining
    );

    pass('Orphan file has a durable recovery record');


    console.log('\n===== CONTROLLED TEST RECOVERY =====');

    resetFailures();

    const baselineKeys = new Set(
        baseline.attachments.map(
            item => item.storage_key
        )
    );

    for (const key of savedKeys) {

        if (!baselineKeys.has(key)) {

            await originalStorage.remove(key);
        }
    }

    assert.deepEqual(
        await storageSnapshot(),
        baselineFiles
    );

    pass('Test orphan safely removed');

    const failedRecovery = await verifyRecovery(
        a,
        ticket.id,
        12
    );

    pass('All twelve failed reservations remain recoverable');

    const retry = await uploadTicketAttachments(
        a.adminId,
        ticket.id,
        makeFiles()
    );

    assert.equal(retry.uploadedCount, 3);

    pass('Successful retry after storage recovery');

    assert.deepEqual(
        await fixtureRecovery(a.id),
        failedRecovery
    );

    pass('Successful retry removes only its own reservations');

    const fixtureIds = new Set(fixtures.map(f => f.id));

    assert.deepEqual(
        (await recoverySnapshot()).filter(
            row => !fixtureIds.has(row.organization_id)
        ),
        originalRecovery
    );

    pass('Unrelated recovery records remain unchanged');

    const final = await getState(ticket.id);

    assert.equal(final.attachments.length, 4);

    pass('Exactly four attachments persisted');

    assert.equal(
        final.ticket.attachment_count,
        4
    );

    pass('Attachment capacity counter consistent');

    assert.equal(
        final.history.length,
        baseline.history.length + 1
    );

    pass('Only successful retry adds history');

    assert.equal(
        final.audit.length,
        baseline.audit.length + 1
    );

    pass('Only successful retry adds audit');

    assert.equal(
        final.ticket.version,
        baseline.ticket.version
    );

    pass('Ticket version preserved');

    assert.deepEqual(
        final.ticket.updated_at,
        baseline.ticket.updated_at
    );

    pass('Ticket timestamp preserved');

    assert.equal(pool.waitingCount, 0);

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    assert.equal(passed, 47);

} catch (error) {

    console.error('TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    resetFailures();

    storageMock.restore();

    try {

        for (const fixture of [...fixtures].reverse()) {

            const identity = await pool.query(
                'SELECT id FROM organizations WHERE id = $1 AND name = $2',
                [fixture.id, fixture.name]
            );

            assert.equal(identity.rowCount, 1);

            const tracked = await fixtureRecovery(fixture.id);

            const committed = await pool.query(
                'SELECT storage_key FROM attachments WHERE organization_id = $1',
                [fixture.id]
            );

            const keys = new Set([
                ...tracked.map(row => row.storage_key),
                ...committed.rows.map(row => row.storage_key)
            ]);

            await cleanup(fixture);

            for (const key of keys) {

                const references = await pool.query(
                    'SELECT storage_key FROM attachments WHERE storage_key = $1',
                    [key]
                );

                assert.equal(references.rowCount, 0);

                await originalStorage.remove(key);
                await assertAbsent(key);
            }

            await pool.query(
                'DELETE FROM attachment_upload_tracking WHERE organization_id = $1',
                [fixture.id]
            );

            assert.deepEqual(
                await fixtureRecovery(fixture.id),
                []
            );

            const organization = await pool.query(
                'SELECT id FROM organizations WHERE id = $1',
                [fixture.id]
            );

            assert.equal(organization.rowCount, 0);
        }

        if (originalRecovery !== null) {

            pass('Temporary fixtures, recovery records and files cleaned');

            assert.deepEqual(
                await recoverySnapshot(),
                originalRecovery
            );

            pass('Original recovery records exactly preserved');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('Database connections released after cleanup');
        }

        if (!process.exitCode) {

            assert.equal(passed, 50);

            console.log('\n====================================');

            console.log(
                'STORAGE RELIABILITY REGRESSION: ' +
                passed + '/50 PASSED'
            );

            console.log('FAILED: 0');

            console.log('====================================');
        }

    } catch (cleanupError) {

        console.error(
            'CLEANUP FAILED:',
            cleanupError
        );

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}
