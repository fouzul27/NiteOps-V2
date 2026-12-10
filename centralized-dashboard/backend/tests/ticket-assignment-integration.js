import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    getTicketDetails,
    assignTicket
} from '../src/services/ticket.service.js';

const suffix = randomUUID();
const fixtures = [];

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
        name: `Ticket Assignment Test ${label} ${suffix}`
    };

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            fixture.id,
            `ASSIGN-${label}-${suffix.slice(0, 20)}`,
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
            `Ticket Assignment Team ${label}`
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
                `assignment-${user.id}`,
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
                'Temporary assignment integration test ticket.'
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

async function testRollback(fixture, table) {

    const ticket = await makeTicket(
        fixture,
        `Rollback test ${table}`
    );

    const originalConnect = pool.connect;

    let injected = false;

    pool.connect = async function (...args) {

        const db = await originalConnect.apply(pool, args);

        const originalQuery = db.query;
        const originalRelease = db.release;

        db.query = function (...queryArgs) {

            const sql =
                typeof queryArgs[0] === 'string'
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

            return originalRelease.apply(
                db,
                releaseArgs
            );
        };

        return db;
    };

    try {

        await assert.rejects(
            () => assignTicket(
                fixture.adminId,
                ticket.id,
                {
                    administratorId: fixture.adminId,
                    version: 1
                }
            ),
            error => error.code === '22012'
        );

        assert.equal(injected, true);

    } finally {

        pool.connect = originalConnect;

    }

    pass(`Forced ${table} failure detected`);

    const details = await getTicketDetails(
        superAdminId,
        ticket.id
    );

    assert.equal(details.ticket.assigned_to, null);
    assert.equal(details.ticket.status, 'new');
    assert.equal(details.ticket.version, 1);

    assert.deepEqual(
        await assignmentCounts(ticket.id),
        {
            history: 0,
            audit: 0,
            notifications: 0
        }
    );

    pass(`Complete assignment rollback after ${table} failure`);
}

try {

    assertTestDatabaseEnvironment();

    const superAdmin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(superAdmin.rowCount, 1);

    superAdminId = superAdmin.rows[0].id;

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Two isolated organizations created');

    const t1 = await makeTicket(a, 'Self assignment test');
    const t2 = await makeTicket(a, 'Platform assignment test');
    const t3 = await makeTicket(a, 'Assignment security test');
    const t4 = await makeTicket(b, 'Foreign organization test');

    pass('Assignment test tickets created');


    console.log('\n===== SUCCESSFUL ASSIGNMENT =====');

    const assigned = await assignTicket(
        a.adminId,
        t1.id,
        {
            administratorId: a.adminId,
            version: 1
        }
    );

    assert.equal(assigned.changed, true);
    pass('Administrator self-assignment successful');

    assert.equal(
        assigned.ticket.assigned_to,
        a.adminId
    );

    pass('Correct administrator assigned');

    assert.equal(assigned.ticket.status, 'assigned');
    pass('New ticket transitions to assigned');

    assert.equal(assigned.ticket.version, 2);
    pass('Ticket version incremented');

    assert.equal(
        assigned.ticket.first_response_at,
        null
    );

    pass('Assignment does not count as first response');

    assert.equal(assigned.notificationsCreated, 1);
    pass('Client assignment notification generated');

    assert.deepEqual(
        await assignmentCounts(t1.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Assignment history, audit and notification persisted');

    const notification = await pool.query(`
        SELECT user_id
        FROM notifications
        WHERE ticket_id = $1
          AND notification_type = 'ticket_assigned'
    `, [t1.id]);

    assert.equal(notification.rows[0].user_id, a.clientId);

    pass('Correct notification recipient verified');


    await reject(
        'Super Admin cannot assign tickets',
        () => assignTicket(superAdminId, t2.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );


    console.log('\n===== IDEMPOTENCY AND VERSION CONTROL =====');

    const repeated = await assignTicket(
        a.adminId,
        t1.id,
        {
            administratorId: a.adminId,
            version: 2
        }
    );

    assert.equal(repeated.changed, false);
    assert.equal(repeated.ticket.version, 2);
    assert.equal(repeated.notificationsCreated, 0);

    pass('Repeated assignment is a no-op');

    assert.deepEqual(
        await assignmentCounts(t1.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Repeated assignment creates no duplicate events');

    await reject(
        'Stale version rejected',
        () => assignTicket(a.adminId, t1.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'VERSION_CONFLICT'
    );


    console.log('\n===== AUTHORIZATION SECURITY =====');

    await reject(
        'Client cannot assign own ticket',
        () => assignTicket(a.clientId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Administrator cannot access foreign ticket',
        () => assignTicket(a.adminId, t4.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign administrator cannot receive ticket',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: b.adminId,
            version: 1
        }),
        'INVALID_ASSIGNEE'
    );

    await reject(
        'Client cannot be assigned ticket',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.clientId,
            version: 1
        }),
        'INVALID_ASSIGNEE'
    );

    await reject(
        'Super Admin cannot be assigned ticket',
        () => assignTicket(superAdminId, t3.id, {
            administratorId: superAdminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Unknown assignee rejected',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: randomUUID(),
            version: 1
        }),
        'INVALID_ASSIGNEE'
    );

    await pool.query(`
        UPDATE support_teams
        SET status = 'inactive'
        WHERE id = $1
    `, [a.id]);

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.adminId]);

    await reject(
        'Inactive administrator cannot assign ticket',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'active'
        WHERE id = $1
    `, [a.adminId]);

    await pool.query(`
        UPDATE support_teams
        SET status = 'active'
        WHERE id = $1
    `, [a.id]);

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [a.adminId]);

    await reject(
        'Mandatory password change enforced',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
    `, [a.adminId]);

    assert.deepEqual(
        await assignmentCounts(t3.id),
        {
            history: 0,
            audit: 0,
            notifications: 0
        }
    );

    pass('Rejected assignments create no events');


    console.log('\n===== TICKET STATUS SECURITY =====');

    for (const status of ['resolved', 'closed']) {

        const ticket = await makeTicket(
            a,
            `Completed status test ${status}`
        );

        await pool.query(`
            UPDATE tickets
            SET status = $2::varchar,
                resolved_at = NOW(),
                resolution = 'Test resolution',
                closed_at = CASE
                    WHEN $2::varchar = 'closed' THEN NOW()
                    ELSE NULL
                END
            WHERE id = $1
        `, [ticket.id, status]);

        await reject(
            `${status} ticket assignment rejected`,
            () => assignTicket(a.adminId, ticket.id, {
                administratorId: a.adminId,
                version: 1
            }),
            'INVALID_TICKET_STATUS'
        );
    }

    const activeTicket = await makeTicket(
        a,
        'Active workflow preservation'
    );

    await pool.query(`
        UPDATE tickets
        SET status = 'in_progress'
        WHERE id = $1
    `, [activeTicket.id]);

    const preserved = await assignTicket(
        a.adminId,
        activeTicket.id,
        {
            administratorId: a.adminId,
            version: 1
        }
    );

    assert.equal(preserved.ticket.status, 'in_progress');

    pass('Existing active workflow status preserved');


    console.log('\n===== LICENSE SECURITY =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks administrator assignment',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin assignment remains forbidden regardless of license',
        () => assignTicket(superAdminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days',
            is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Suspended license blocks assignment',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'LICENSE_SUSPENDED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE,
            starts_at = NOW() + INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Scheduled license blocks assignment',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'LICENSE_NOT_ACTIVE'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    await reject(
        'Suspended organization blocks assignment',
        () => assignTicket(a.adminId, t3.id, {
            administratorId: a.adminId,
            version: 1
        }),
        'ORGANIZATION_INACTIVE'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'active'
        WHERE id = $1
    `, [a.id]);


    console.log('\n===== CONCURRENT ASSIGNMENT =====');

    const concurrent = await makeTicket(
        a,
        'Concurrent assignment test'
    );

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            () => assignTicket(
                a.adminId,
                concurrent.id,
                {
                    administratorId: a.adminId,
                    version: 1
                }
            )
        )
    );

    const successful = results.filter(
        result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
        result => result.status === 'rejected'
    );

    assert.equal(successful.length, 1);

    pass('Only one concurrent assignment succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 concurrent assignments rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing updates rejected with VERSION_CONFLICT');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(finalTicket.ticket.version, 2);
    assert.equal(finalTicket.ticket.assigned_to, a.adminId);

    pass('Concurrent assignment final state consistent');

    assert.deepEqual(
        await assignmentCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1
        }
    );

    pass('Concurrent assignment generated exactly one event set');


    console.log('\n===== TRANSACTION ROLLBACK =====');

    await testRollback(a, 'ticket_history');
    await testRollback(a, 'audit_logs');
    await testRollback(a, 'notifications');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`TICKET ASSIGNMENT TESTS: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('\nTEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    for (const fixture of fixtures.reverse()) {

        try {

            await cleanup(fixture);

            const remaining = await pool.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
            `, [fixture.id]);

            assert.equal(remaining.rowCount, 0);

        } catch (error) {

            console.error(
                'Cleanup failed:',
                fixture.id,
                error.message
            );

            process.exitCode = 1;
        }
    }

    await pool.end();
}
