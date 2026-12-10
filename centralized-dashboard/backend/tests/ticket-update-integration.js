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
            `Ticket Update Team ${label}`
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

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Two isolated organizations created');

    const mediumPolicy = await addPolicy(
        a, 'medium', 120, 1440
    );

    const highPolicy = await addPolicy(
        a, 'high', 30, 480
    );

    const criticalPolicy = await addPolicy(
        a, 'critical', 15, 240, false
    );

    pass('Three SLA policies configured');

    const t1 = await makeTicket(
        a, 'Original ticket subject'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [t1.id, a.id, a.adminId]);

    const t2 = await makeTicket(
        b, 'Foreign organization ticket'
    );

    assert.equal(t1.sla_policy_id, mediumPolicy);

    pass('Initial medium-priority SLA applied');


    console.log('\n===== PROFILE UPDATES =====');

    const edited = await updateTicket(
        a.adminId,
        t1.id,
        {
            subject: 'Updated ticket subject',
            description: 'Updated detailed issue description.',
            category: 'Network',
            version: 1
        }
    );

    assert.equal(edited.changed, true);
    pass('Administrator profile update successful');

    assert.equal(
        edited.ticket.subject,
        'Updated ticket subject'
    );
    pass('Subject updated');

    assert.equal(
        edited.ticket.description,
        'Updated detailed issue description.'
    );
    pass('Description updated');

    assert.equal(edited.ticket.category, 'Network');
    pass('Category updated');

    assert.equal(edited.ticket.version, 2);
    pass('Version incremented');

    assert.equal(edited.slaRecalculated, false);

    assert.equal(
        milliseconds(edited.ticket.first_response_due_at),
        milliseconds(t1.first_response_due_at)
    );

    assert.equal(
        milliseconds(edited.ticket.resolution_due_at),
        milliseconds(t1.resolution_due_at)
    );

    pass('Profile changes preserve SLA deadlines');

    assert.deepEqual(
        [...edited.changedFields].sort(),
        ['category', 'description', 'subject']
    );

    pass('Changed fields accurately reported');

    assert.deepEqual(
        await updateCounts(t1.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            recalculations: 0
        }
    );

    pass('History, audit and notification recorded');


    console.log('\n===== IMPACT UPDATE =====');

    const impact = await updateTicket(
        a.adminId,
        t1.id,
        {
            impact: 'high',
            version: 2
        }
    );

    assert.equal(impact.ticket.impact, 'high');
    assert.equal(impact.ticket.version, 3);

    pass('Impact updated independently');

    assert.equal(impact.slaRecalculated, false);

    assert.equal(
        milliseconds(impact.ticket.resolution_due_at),
        milliseconds(t1.resolution_due_at)
    );

    pass('Impact change does not recalculate SLA');


    console.log('\n===== PRIORITY AND SLA =====');

    const priority = await updateTicket(
        a.adminId,
        t1.id,
        {
            priority: 'high',
            version: 3
        }
    );

    assert.equal(priority.ticket.priority, 'high');
    pass('Priority changed successfully');

    assert.equal(priority.slaRecalculated, true);
    assert.equal(priority.ticket.sla_policy_id, highPolicy);

    pass('Correct SLA policy applied');

    assert.equal(
        priority.ticket.sla_first_response_minutes,
        30
    );

    assert.equal(
        priority.ticket.sla_resolution_minutes,
        480
    );

    pass('SLA snapshot updated');

    assert.equal(
        milliseconds(priority.ticket.first_response_due_at),
        milliseconds(t1.created_at) + 30 * 60000
    );

    pass('Response deadline based on original creation');

    assert.equal(
        milliseconds(priority.ticket.resolution_due_at),
        milliseconds(t1.created_at) + 480 * 60000
    );

    pass('Resolution deadline based on original creation');

    assert.deepEqual(
        await updateCounts(t1.id),
        {
            history: 3,
            audit: 3,
            notifications: 3,
            recalculations: 2
        }
    );

    pass('Both SLA recalculation events recorded');


    console.log('\n===== NO-OP AND VERSION SECURITY =====');

    const noChange = await updateTicket(
        a.adminId,
        t1.id,
        {
            priority: 'high',
            version: 4
        }
    );

    assert.equal(noChange.changed, false);
    assert.equal(noChange.ticket.version, 4);
    assert.equal(noChange.notificationsCreated, 0);

    pass('Identical update treated as no-op');

    assert.deepEqual(
        await updateCounts(t1.id),
        {
            history: 3,
            audit: 3,
            notifications: 3,
            recalculations: 2
        }
    );

    pass('No-op creates no duplicate events');

    await reject(
        'Stale update rejected',
        () => updateTicket(a.adminId, t1.id, {
            impact: 'low',
            version: 3
        }),
        'VERSION_CONFLICT'
    );

    await reject(
        'Existing SLA cannot be silently removed',
        () => updateTicket(a.adminId, t1.id, {
            priority: 'low',
            version: 4
        }),
        'SLA_POLICY_NOT_FOUND'
    );


    console.log('\n===== COMPLETED FIRST RESPONSE =====');

    await pool.query(`
        UPDATE tickets
        SET first_response_at = NOW()
        WHERE id = $1
    `, [t1.id]);

    await reject(
        'Super Admin cannot update tickets with an active license',
        () => updateTicket(superAdminId, t1.id, {
            priority: 'critical',
            version: 4
        }),
        'ACCESS_DENIED'
    );

    const completedResponse = await updateTicket(
        a.adminId,
        t1.id,
        {
            priority: 'critical',
            version: 4
        }
    );

    assert.equal(
        completedResponse.ticket.sla_policy_id,
        criticalPolicy
    );

    pass('Administrator priority update successful');

    assert.equal(
        milliseconds(
            completedResponse.ticket.first_response_due_at
        ),
        milliseconds(priority.ticket.first_response_due_at)
    );

    assert.ok(completedResponse.ticket.first_response_at);

    pass('Completed first-response deadline preserved');

    assert.equal(
        milliseconds(
            completedResponse.ticket.resolution_due_at
        ),
        milliseconds(t1.created_at) + 240 * 60000
    );

    pass('Pending resolution deadline recalculated');

    assert.equal(
        (await updateCounts(t1.id)).recalculations,
        3
    );

    pass('Completed response is not recalculated');


    console.log('\n===== SLA PAUSE ACCOUNTING =====');

    const pausedTicket = await makeTicket(
        a, 'SLA pause accounting test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [pausedTicket.id, a.id, a.adminId]);

    await pool.query(`
        UPDATE tickets
        SET sla_paused_seconds = 600,
            first_response_due_at =
                first_response_due_at + INTERVAL '10 minutes',
            resolution_due_at =
                resolution_due_at + INTERVAL '10 minutes'
        WHERE id = $1
    `, [pausedTicket.id]);

    const pauseAdjusted = await updateTicket(
        a.adminId,
        pausedTicket.id,
        {
            priority: 'high',
            version: 1
        }
    );

    assert.equal(
        Number(pauseAdjusted.ticket.sla_paused_seconds),
        600
    );

    pass('Accumulated pause duration preserved');

    assert.equal(
        milliseconds(
            pauseAdjusted.ticket.first_response_due_at
        ),
        milliseconds(pausedTicket.created_at) +
            40 * 60000
    );

    pass('Response deadline includes accumulated pause');

    assert.equal(
        milliseconds(
            pauseAdjusted.ticket.resolution_due_at
        ),
        milliseconds(pausedTicket.created_at) +
            490 * 60000
    );

    pass('Resolution deadline includes accumulated pause');

    await pool.query(`
        UPDATE tickets
        SET status = 'waiting_client',
            sla_paused_at = NOW()
        WHERE id = $1
    `, [pausedTicket.id]);

    await reject(
        'Incompatible active pause policy rejected',
        () => updateTicket(
            a.adminId,
            pausedTicket.id,
            {
                priority: 'critical',
                version: 2
            }
        ),
        'SLA_PAUSE_POLICY_CONFLICT'
    );


    console.log('\n===== AUTHORIZATION =====');

    await reject(
        'Client cannot edit own ticket',
        () => updateTicket(a.clientId, t1.id, {
            subject: 'Unauthorized update',
            version: 5
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Administrator cannot edit foreign ticket',
        () => updateTicket(a.adminId, t2.id, {
            subject: 'Unauthorized update',
            version: 1
        }),
        'TICKET_NOT_FOUND'
    );

    const categoryRemoved = await updateTicket(
        a.adminId,
        t1.id,
        {
            category: null,
            version: 5
        }
    );

    assert.equal(categoryRemoved.ticket.category, null);

    pass('Optional category can be cleared');

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [t2.id, b.id, b.adminId]);

    const noPolicy = await updateTicket(
        b.adminId,
        t2.id,
        {
            priority: 'high',
            version: 1
        }
    );

    assert.equal(noPolicy.ticket.priority, 'high');
    assert.equal(noPolicy.ticket.sla_policy_id, null);
    assert.equal(noPolicy.slaRecalculated, false);

    pass('Unconfigured SLA remains unconfigured');


    console.log('\n===== COMPLETED TICKET SECURITY =====');

    for (const status of ['resolved', 'closed']) {

        const ticket = await makeTicket(
            a, `Completed update test ${status}`
        );

        await pool.query(`
            UPDATE tickets
            SET team_id = $3,
                assigned_to = $4,
                assigned_by = $4,
                assigned_at = NOW(),
                status = $2::varchar,
                resolution = 'Test resolution',
                resolved_at = NOW(),
                closed_at = CASE
                    WHEN $2::varchar = 'closed'
                        THEN NOW()
                    ELSE NULL
                END
            WHERE id = $1
        `, [ticket.id, status, a.id, a.adminId]);

        await reject(
            `${status} ticket cannot be edited`,
            () => updateTicket(a.adminId, ticket.id, {
                subject: 'Attempted completed ticket edit',
                version: 1
            }),
            'INVALID_TICKET_STATUS'
        );
    }


    console.log('\n===== LICENSE ENFORCEMENT =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Expired license blocks administrator update',
        () => updateTicket(a.adminId, t1.id, {
            impact: 'low',
            version: 6
        }),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Super Admin ticket updates are forbidden regardless of license',
        () => updateTicket(superAdminId, t1.id, {
            impact: 'low',
            version: 6
        }),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== CONCURRENT UPDATES =====');

    const concurrent = await makeTicket(
        a, 'Concurrent update test'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $2,
            assigned_to = $3,
            assigned_by = $3,
            assigned_at = NOW(),
            status = 'assigned'
        WHERE id = $1
    `, [concurrent.id, a.id, a.adminId]);

    const results = await Promise.allSettled(
        Array.from(
            { length: 20 },
            (_, index) => updateTicket(
                a.adminId,
                concurrent.id,
                {
                    subject: `Concurrent update ${index}`,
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

    pass('Exactly one concurrent update succeeded');

    assert.equal(rejected.length, 19);

    pass('Remaining 19 competing updates rejected');

    assert.ok(rejected.every(
        result => result.reason.code === 'VERSION_CONFLICT'
    ));

    pass('All competing updates rejected as stale');

    const finalTicket = await getTicketDetails(
        superAdminId,
        concurrent.id
    );

    assert.equal(finalTicket.ticket.version, 2);

    assert.equal(
        finalTicket.ticket.subject,
        successful[0].value.ticket.subject
    );

    pass('Concurrent update final state consistent');

    assert.deepEqual(
        await updateCounts(concurrent.id),
        {
            history: 1,
            audit: 1,
            notifications: 1,
            recalculations: 0
        }
    );

    pass('Concurrent update generates one event set');


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`TICKET UPDATE TESTS: ${passed} PASSED`);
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
