import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';
import { createTicket } from '../src/services/ticket.service.js';

const suffix = randomUUID();
const orgId = randomUUID();
const adminId = randomUUID();
const clientId = randomUUID();
const licenseId = randomUUID();
const slaId = randomUUID();

const orgName = `Ticket Integration Test ${suffix}`;

let passed = 0;
let fixtureCreated = false;

const input = {
    subject: 'Application access issue',
    description: 'Unable to access the application dashboard.',
    category: 'Application'
};

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function reject(name, callback, code) {
    await assert.rejects(callback, error => {
        assert.equal(error.code, code);
        return true;
    });

    pass(name);
}

async function countTickets() {
    const result = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM tickets
        WHERE organization_id = $1
    `, [orgId]);

    return result.rows[0].total;
}

async function createFixture() {
    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const superAdmin = (
            await db.query(`
                SELECT id
                FROM users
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
            `TICKET-TEST-${suffix.slice(0, 20)}`,
            orgName,
            `${suffix}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, 'Ticket Integration Team', 'active')
        `, [orgId, orgId]);

        for (const user of [
            { id: adminId, role: 'administrator' },
            { id: clientId, role: 'client' }
        ]) {
            await db.query(`
                INSERT INTO users (
                    id, organization_id, team_id, name,
                    username, email, password_hash,
                    role, status, must_change_password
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
                `Test ${user.role}`,
                `ticket-${user.id}`,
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

        return superAdmin.id;

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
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

        assert.equal(
            fixture.rowCount,
            1,
            'Cleanup fixture identity mismatch'
        );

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
            await db.query(
                `DELETE FROM ${table}
                 WHERE organization_id = $1`,
                [orgId]
            );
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

        console.log('Temporary test organization cleaned up.');

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

try {
    assertTestDatabaseEnvironment();

    const superAdminId = await createFixture();

    pass('Isolated test organization created');


    console.log('\n===== CLIENT TICKET CREATION =====');

    const result = await createTicket(clientId, input);
    const ticket = result.ticket;

    assert.ok(ticket.id);
    pass('Client ticket created successfully');

    assert.equal(ticket.organization_id, orgId);
    pass('Organization derived from authenticated actor');

    assert.equal(ticket.created_by, clientId);
    pass('Ticket creator recorded correctly');

    assert.equal(ticket.status, 'new');
    pass('Initial ticket status is new');

    assert.equal(ticket.priority, 'medium');
    pass('Default priority applied');

    assert.equal(ticket.impact, 'medium');
    pass('Default impact applied');

    assert.equal(ticket.assigned_to, null);
    pass('New ticket is unassigned');

    assert.equal(ticket.version, 1);
    pass('Initial version is one');

    assert.ok(Number(ticket.ticket_number) >= 1001);
    pass('Ticket number generated');

    assert.equal(result.slaApplied, false);
    assert.equal(ticket.first_response_due_at, null);
    assert.equal(ticket.resolution_due_at, null);
    pass('Ticket creation without SLA policy supported');

    assert.equal(await countTickets(), 1);
    pass('Ticket persisted in PostgreSQL');


    console.log('\n===== HISTORY AND NOTIFICATIONS =====');

    const history = await pool.query(`
        SELECT performed_by, action, new_values
        FROM ticket_history
        WHERE ticket_id = $1
    `, [ticket.id]);

    assert.equal(history.rowCount, 1);
    assert.equal(history.rows[0].action, 'ticket_created');
    assert.equal(history.rows[0].performed_by, clientId);
    pass('Ticket creation history recorded');

    const audit = await pool.query(`
        SELECT actor_id, action, outcome
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
    `, [ticket.id]);

    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0].actor_id, clientId);
    assert.equal(audit.rows[0].action, 'ticket_created');
    assert.equal(audit.rows[0].outcome, 'success');
    pass('Ticket audit event recorded');

    assert.equal(result.notificationsCreated, 1);
    pass('Administrator notification generated');

    const notifications = await pool.query(`
        SELECT user_id, notification_type, is_read
        FROM notifications
        WHERE ticket_id = $1
    `, [ticket.id]);

    assert.equal(notifications.rowCount, 1);
    assert.equal(notifications.rows[0].user_id, adminId);
    assert.equal(
        notifications.rows[0].notification_type,
        'ticket_created'
    );
    assert.equal(notifications.rows[0].is_read, false);
    pass('Notification recipient and type verified');


    console.log('\n===== ADMINISTRATOR TICKET CREATION =====');

    const adminTicket = await createTicket(adminId, {
        ...input,
        priority: 'high',
        impact: 'high'
    });

    assert.equal(adminTicket.ticket.created_by, adminId);
    pass('Administrator can create own organization ticket');

    assert.notEqual(
        adminTicket.ticket.ticket_number,
        ticket.ticket_number
    );
    pass('Ticket numbers are unique');

    assert.equal(adminTicket.notificationsCreated, 0);
    pass('Administrator self-notification avoided');


    console.log('\n===== SLA POLICY APPLICATION =====');

    await pool.query(`
        INSERT INTO sla_policies (
            id, organization_id, priority,
            first_response_minutes,
            resolution_minutes,
            warning_percentage,
            pause_on_waiting_client,
            is_active
        )
        VALUES (
            $1, $2, 'critical',
            15, 240, 80, TRUE, TRUE
        )
    `, [slaId, orgId]);

    const slaTicket = await createTicket(clientId, {
        ...input,
        priority: 'critical',
        impact: 'high'
    });

    assert.equal(slaTicket.slaApplied, true);
    assert.equal(slaTicket.ticket.sla_policy_id, slaId);
    pass('Applicable SLA policy selected');

    const created = new Date(
        slaTicket.ticket.created_at
    ).getTime();

    const responseDue = new Date(
        slaTicket.ticket.first_response_due_at
    ).getTime();

    const resolutionDue = new Date(
        slaTicket.ticket.resolution_due_at
    ).getTime();

    assert.equal(responseDue - created, 15 * 60000);
    pass('First-response deadline calculated correctly');

    assert.equal(resolutionDue - created, 240 * 60000);
    pass('Resolution deadline calculated correctly');

    const snapshot = await pool.query(`
        SELECT
            sla_first_response_minutes,
            sla_resolution_minutes,
            sla_warning_percentage,
            sla_pause_on_waiting_client
        FROM tickets
        WHERE id = $1
    `, [slaTicket.ticket.id]);

    assert.equal(
        snapshot.rows[0].sla_first_response_minutes, 15
    );
    assert.equal(
        snapshot.rows[0].sla_resolution_minutes, 240
    );
    assert.equal(
        snapshot.rows[0].sla_warning_percentage, 80
    );
    assert.equal(
        snapshot.rows[0].sla_pause_on_waiting_client, true
    );

    pass('SLA policy snapshot persisted');

    await pool.query(`
        UPDATE sla_policies
        SET is_active = FALSE
        WHERE id = $1
    `, [slaId]);

    const inactiveSla = await createTicket(clientId, {
        ...input,
        priority: 'critical'
    });

    assert.equal(inactiveSla.slaApplied, false);
    pass('Inactive SLA policy ignored');


    console.log('\n===== ACCOUNT SECURITY =====');

    const baseline = await countTickets();

    await reject(
        'Unknown actor rejected',
        () => createTicket(randomUUID(), input),
        'ACCESS_DENIED'
    );

    await reject(
        'Super Admin creation restricted',
        () => createTicket(superAdminId, input),
        'ACCESS_DENIED'
    );

    await assert.rejects(
        () => createTicket(clientId, {
            ...input,
            organizationId: randomUUID()
        }),
        error => error.name === 'ZodError'
    );

    pass('Organization field injection rejected');

    await assert.rejects(
        () => createTicket(clientId, {
            ...input,
            createdBy: adminId
        }),
        error => error.name === 'ZodError'
    );

    pass('Ticket creator injection rejected');

    await pool.query(`
        UPDATE users
        SET status = 'suspended'
        WHERE id = $1
    `, [clientId]);

    await reject(
        'Suspended client rejected',
        () => createTicket(clientId, input),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [clientId]);

    await reject(
        'Inactive client rejected',
        () => createTicket(clientId, input),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [clientId]);

    await reject(
        'Mandatory password change enforced',
        () => createTicket(clientId, input),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
    `, [clientId]);


    console.log('\n===== ORGANIZATION SECURITY =====');

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [orgId]);

    await reject(
        'Suspended organization rejected',
        () => createTicket(clientId, input),
        'ORGANIZATION_INACTIVE'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'inactive'
        WHERE id = $1
    `, [orgId]);

    await reject(
        'Inactive organization rejected',
        () => createTicket(clientId, input),
        'ORGANIZATION_INACTIVE'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'active'
        WHERE id = $1
    `, [orgId]);


    console.log('\n===== LICENSE SECURITY =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [licenseId]);

    await reject(
        'Expired license blocks client creation',
        () => createTicket(clientId, input),
        'LICENSE_EXPIRED'
    );

    await reject(
        'Expired license blocks administrator creation',
        () => createTicket(adminId, input),
        'LICENSE_EXPIRED'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() + INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [licenseId]);

    await reject(
        'Scheduled license blocks ticket creation',
        () => createTicket(clientId, input),
        'LICENSE_NOT_ACTIVE'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day',
            is_suspended = TRUE
        WHERE id = $1
    `, [licenseId]);

    await reject(
        'Suspended license blocks ticket creation',
        () => createTicket(clientId, input),
        'LICENSE_SUSPENDED'
    );

    await pool.query(`
        DELETE FROM organization_licenses
        WHERE id = $1
    `, [licenseId]);

    await reject(
        'Missing license blocks ticket creation',
        () => createTicket(clientId, input),
        'LICENSE_NOT_FOUND'
    );

    assert.equal(await countTickets(), baseline);
    pass('Rejected operations created no additional tickets');


    console.log('\n====================================');
    console.log(`TICKET CREATION TESTS: ${passed} PASSED`);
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
        console.error('Test organization ID:', orgId);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}
