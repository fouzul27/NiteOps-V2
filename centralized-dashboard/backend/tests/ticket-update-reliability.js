import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    getTicketDetails,
    assignTicket,
    updateTicket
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
        name: `Ticket Update Test ${label} ${suffix}`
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
            `Ticket Update Reliability Team ${label}`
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

async function verifyRollback(fixture, table) {

    const ticket = await makeTicket(
        fixture,
        `Update rollback test ${table}`
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [ticket.id, fixture.id, fixture.adminId]);

    const before = await getTicketDetails(
        superAdminId,
        ticket.id
    );

    const originalConnect = pool.connect;

    let injected = false;

    pool.connect = async function (...args) {

        const db = await originalConnect.apply(
            pool,
            args
        );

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

            return originalQuery.apply(
                db,
                queryArgs
            );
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
            () => updateTicket(
                fixture.adminId,
                ticket.id,
                {
                    subject: 'Rollback verification update',
                    priority: 'high',
                    impact: 'high',
                    version: 1
                }
            ),
            error => error.code === '22012'
        );

        assert.equal(injected, true);

        pass(`Forced ${table} failure detected`);

    } finally {

        pool.connect = originalConnect;
    }

    const after = await getTicketDetails(
        superAdminId,
        ticket.id
    );

    assert.deepEqual(
        after.ticket,
        before.ticket
    );

    pass(`Ticket state preserved after ${table} failure`);

    assert.deepEqual(
        await updateCounts(ticket.id),
        {
            history: 0,
            audit: 0,
            notifications: 0,
            recalculations: 0
        }
    );

    pass(`All update events rolled back after ${table} failure`);
}


try {

    assertTestDatabaseEnvironment();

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

    const fixture = await createFixture('A');

    pass('Isolated test organization created');

    await addPolicy(
        fixture, 'medium', 120, 1440
    );

    await addPolicy(
        fixture, 'high', 30, 480
    );

    pass('SLA test policies configured');


    console.log('\n===== TRANSACTION ROLLBACK =====');

    for (const table of [
        'sla_events',
        'ticket_history',
        'audit_logs',
        'notifications'
    ]) {

        await verifyRollback(
            fixture,
            table
        );
    }


    console.log('\n===== HISTORICAL SLA PRESERVATION =====');

    const ticket = await makeTicket(
        fixture,
        'Historical SLA breach preservation'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [ticket.id, fixture.id, fixture.adminId]);

    // Simulate an existing overdue response.

    await pool.query(`
        UPDATE tickets
        SET created_at = NOW() - INTERVAL '3 hours',
            first_response_due_at =
                NOW() - INTERVAL '1 hour',
            resolution_due_at =
                NOW() + INTERVAL '21 hours'
        WHERE id = $1
    `, [ticket.id]);

    const before = await getTicketDetails(
        superAdminId,
        ticket.id
    );

    const breach = await pool.query(`
        INSERT INTO sla_events (
            organization_id,
            ticket_id,
            sla_type,
            event_type,
            deadline_at,
            details
        )
        VALUES (
            $1, $2,
            'first_response',
            'breached',
            $3,
            '{"source":"reliability_test"}'::jsonb
        )
        RETURNING *
    `, [
        fixture.id,
        ticket.id,
        before.ticket.first_response_due_at
    ]);

    pass('Historical breach event created');

    const updated = await updateTicket(
        fixture.adminId,
        ticket.id,
        {
            priority: 'high',
            version: 1
        }
    );

    assert.equal(
        updated.slaRecalculated,
        true
    );

    pass('Priority escalation recalculates SLA');

    const historical = await pool.query(`
        SELECT *
        FROM sla_events
        WHERE id = $1
    `, [breach.rows[0].id]);

    assert.equal(historical.rowCount, 1);

    pass('Historical breach event retained');

    assert.deepEqual(
        historical.rows[0],
        breach.rows[0]
    );

    pass('Historical breach record remains unchanged');

    assert.equal(
        milliseconds(
            updated.ticket.first_response_due_at
        ),
        milliseconds(
            before.ticket.created_at
        ) + 30 * 60000
    );

    pass('Escalation does not restart SLA clock');

    assert.ok(
        milliseconds(
            updated.ticket.first_response_due_at
        ) < Date.now()
    );

    pass('Previously overdue ticket remains overdue');

    const events = await pool.query(`
        SELECT
            sla_type,
            deadline_at,
            details
        FROM sla_events
        WHERE ticket_id = $1
          AND event_type = 'recalculated'
    `, [ticket.id]);

    assert.equal(events.rowCount, 2);

    pass('Both recalculation events retained');

    const responseEvent = events.rows.find(
        row => row.sla_type === 'first_response'
    );

    assert.equal(
        milliseconds(
            responseEvent.details.previousDeadline
        ),
        milliseconds(
            before.ticket.first_response_due_at
        )
    );

    pass('Previous response deadline recorded');

    assert.equal(
        responseEvent.details.previousPriority,
        'medium'
    );

    assert.equal(
        responseEvent.details.newPriority,
        'high'
    );

    pass('Priority transition recorded in SLA history');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);

    pass('No database requests waiting');

    assert.equal(
        pool.idleCount,
        pool.totalCount
    );

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`UPDATE RELIABILITY TESTS: ${passed} PASSED`);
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
