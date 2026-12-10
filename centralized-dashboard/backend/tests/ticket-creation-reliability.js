import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';
import { createTicket } from '../src/services/ticket.service.js';

const suffix = randomUUID();
const orgId = randomUUID();
const adminId = randomUUID();
const clientId = randomUUID();
const licenseId = randomUUID();

const orgName = `Ticket Reliability Test ${suffix}`;

let passed = 0;
let fixtureCreated = false;

const input = {
    subject: 'Ticket reliability test',
    description: 'Temporary ticket for reliability verification.'
};

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function createFixture() {
    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const superAdmin = (
            await db.query(`
                SELECT id FROM users
                WHERE role = 'super_admin'
                  AND status = 'active'
                LIMIT 1
            `)
        ).rows[0];

        assert.ok(superAdmin);

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            orgId,
            `RELIABILITY-${suffix.slice(0, 20)}`,
            orgName,
            `${suffix}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, 'Ticket Reliability Team', 'active')
        `, [orgId, orgId]);

        for (const user of [
            { id: adminId, role: 'administrator' },
            { id: clientId, role: 'client' }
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
                orgId,
                orgId,
                `Reliability ${user.role}`,
                `reliability-${user.id}`,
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
            licenseId,
            orgId,
            superAdmin.id
        ]);

        await db.query('COMMIT');

        fixtureCreated = true;

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

async function getCounts() {
    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM tickets
                WHERE organization_id = $1
            ) AS tickets,

            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE organization_id = $1
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE organization_id = $1
                  AND resource_type = 'ticket'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE organization_id = $1
                  AND ticket_id IS NOT NULL
            ) AS notifications
    `, [orgId]);

    return result.rows[0];
}


// Inject a real PostgreSQL statement failure into
// the service transaction without changing DB schema.

async function testRollback(table) {
    const before = await getCounts();

    const originalConnect = pool.connect;

    let injected = false;

    pool.connect = async function (...args) {
        const db = await originalConnect.apply(pool, args);
        const originalQuery = db.query;
        const originalRelease = db.release;

        db.query = function (...queryArgs) {
            const sql = typeof queryArgs[0] === 'string'
                ? queryArgs[0]
                : queryArgs[0]?.text || '';

            const pattern = new RegExp(
                `INSERT\\s+INTO\\s+${table}\\b`,
                'i'
            );

            if (!injected && pattern.test(sql)) {
                injected = true;

                return originalQuery.call(
                    db,
                    'SELECT 1 / 0'
                );
            }

            return originalQuery.apply(db, queryArgs);
        };

        db.release = function (...releaseArgs) {
            db.query = originalQuery;
            db.release = originalRelease;

            return originalRelease.apply(db, releaseArgs);
        };

        return db;
    };

    try {
        await assert.rejects(
            () => createTicket(clientId, input),
            error => error.code === '22012'
        );

        assert.equal(injected, true);

    } finally {
        pool.connect = originalConnect;
    }

    pass(`Forced ${table} failure detected`);

    const after = await getCounts();

    assert.deepEqual(after, before);

    pass(`Complete rollback verified after ${table} failure`);
}

async function cleanup() {
    const db = await pool.connect();

    try {
        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        const fixture = await db.query(`
            SELECT id
            FROM organizations
            WHERE id = $1 AND name = $2
            FOR UPDATE
        `, [orgId, orgName]);

        assert.equal(fixture.rowCount, 1);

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
            `, [orgId]);
        }

        await db.query(`
            DELETE FROM license_history
            WHERE license_id = $1
        `, [licenseId]);

        await db.query(`
            DELETE FROM organization_licenses
            WHERE organization_id = $1
        `, [orgId]);

        await db.query(`
            DELETE FROM sessions
            WHERE user_id IN (
                SELECT id FROM users
                WHERE organization_id = $1
            )
        `, [orgId]);

        await db.query(`
            DELETE FROM users
            WHERE organization_id = $1
        `, [orgId]);

        await db.query(`
            DELETE FROM support_teams
            WHERE organization_id = $1
        `, [orgId]);

        await db.query(`
            DELETE FROM organizations
            WHERE id = $1 AND name = $2
        `, [orgId, orgName]);

        await db.query('COMMIT');

        console.log('Temporary reliability fixture cleaned up.');

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

try {
    assertTestDatabaseEnvironment();

    await createFixture();

    pass('Isolated reliability fixture created');

    assert.deepEqual(await getCounts(), {
        tickets: 0,
        history: 0,
        audit: 0,
        notifications: 0
    });

    pass('Initial database baseline verified');


    console.log('\n===== TRANSACTION ROLLBACK =====');

    await testRollback('ticket_history');
    await testRollback('audit_logs');
    await testRollback('notifications');


    console.log('\n===== CONCURRENT TICKET CREATION =====');

    const requestCount = 50;

    const startedAt = performance.now();

    const results = await Promise.allSettled(
        Array.from(
            { length: requestCount },
            (_, index) => createTicket(clientId, {
                ...input,
                subject: `Concurrent ticket ${index + 1}`
            })
        )
    );

    const elapsed = performance.now() - startedAt;

    const successful = results
        .filter(result => result.status === 'fulfilled')
        .map(result => result.value);

    const failures = results.filter(
        result => result.status === 'rejected'
    );

    if (failures.length > 0) {
        console.error(
            'Request failures:',
            failures.map(result => ({
                code: result.reason?.code,
                message: result.reason?.message
            }))
        );
    }

    assert.equal(failures.length, 0);
    assert.equal(successful.length, requestCount);

    pass('All 50 concurrent ticket requests succeeded');

    const ids = new Set(
        successful.map(result => result.ticket.id)
    );

    assert.equal(ids.size, requestCount);

    pass('All ticket UUIDs are unique');

    const numbers = new Set(
        successful.map(result => result.ticket.ticket_number)
    );

    assert.equal(numbers.size, requestCount);

    pass('All ticket numbers are unique');

    assert.ok(successful.every(result =>
        result.ticket.organization_id === orgId
    ));

    pass('Organization isolation preserved');

    assert.ok(successful.every(result =>
        result.ticket.created_by === clientId
    ));

    pass('Ticket ownership preserved');

    assert.ok(successful.every(result =>
        result.ticket.status === 'new'
    ));

    pass('All initial ticket statuses are correct');

    assert.ok(successful.every(result =>
        result.ticket.version === 1
    ));

    pass('All initial ticket versions are correct');

    assert.ok(successful.every(result =>
        result.notificationsCreated === 1
    ));

    pass('Each request generated one notification');


    console.log('\n===== DATABASE CONSISTENCY =====');

    const counts = await getCounts();

    assert.equal(counts.tickets, requestCount);
    pass('All 50 tickets persisted');

    assert.equal(counts.history, requestCount);
    pass('All 50 history records persisted');

    assert.equal(counts.audit, requestCount);
    pass('All 50 audit records persisted');

    assert.equal(counts.notifications, requestCount);
    pass('All 50 notifications persisted');

    const consistency = await pool.query(`
        SELECT t.id
        FROM tickets t
        WHERE t.organization_id = $1
          AND (
              (
                  SELECT COUNT(*)
                  FROM ticket_history h
                  WHERE h.ticket_id = t.id
                    AND h.action = 'ticket_created'
              ) <> 1

              OR

              (
                  SELECT COUNT(*)
                  FROM audit_logs a
                  WHERE a.resource_id = t.id
                    AND a.resource_type = 'ticket'
                    AND a.action = 'ticket_created'
              ) <> 1

              OR

              (
                  SELECT COUNT(*)
                  FROM notifications n
                  WHERE n.ticket_id = t.id
                    AND n.user_id = $2
                    AND n.notification_type = 'ticket_created'
              ) <> 1
          )
    `, [orgId, adminId]);

    assert.equal(consistency.rowCount, 0);

    pass('Every ticket has exactly one history, audit and notification record');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections returned to pool');


    console.log('\n===== PERFORMANCE OBSERVATIONS =====');

    console.log('Concurrent requests:', requestCount);
    console.log('Successful requests:', successful.length);
    console.log('Failed requests:', failures.length);
    console.log('Total elapsed time:', elapsed.toFixed(2), 'ms');
    console.log(
        'Throughput:',
        (requestCount / (elapsed / 1000)).toFixed(2),
        'tickets/sec'
    );
    console.log('Pool connections:', pool.totalCount);
    console.log('Idle connections:', pool.idleCount);
    console.log('Waiting requests:', pool.waitingCount);

    console.log('\n====================================');
    console.log(`RELIABILITY TESTS: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {
    console.error('\nTEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {
    try {
        if (fixtureCreated) {
            await cleanup();

            const remaining = await pool.query(`
                SELECT COUNT(*)::integer AS total
                FROM organizations
                WHERE id = $1
            `, [orgId]);

            assert.equal(remaining.rows[0].total, 0);

            console.log('Fixture cleanup verified.');
        }

    } catch (error) {
        console.error('Cleanup failed:', error.message);
        console.error('Fixture organization ID:', orgId);

        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}
