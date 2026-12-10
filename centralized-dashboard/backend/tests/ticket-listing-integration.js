import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    listTickets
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
        secondClientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Ticket Listing Test ${label} ${suffix}`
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
            `LIST-${label}-${suffix.slice(0, 20)}`,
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
            `Ticket Listing Team ${label}`
        ]);

        for (const user of [
            {
                id: fixture.adminId,
                role: 'administrator'
            },
            {
                id: fixture.clientId,
                role: 'client'
            },
            {
                id: fixture.secondClientId,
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
                `Listing Test ${user.role}`,
                `listing-${user.id}`,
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

async function makeTicket(
    actorId,
    subject,
    priority = 'medium',
    impact = 'medium',
    category = 'Software'
) {
    const result = await createTicket(actorId, {
        subject: `${subject} ${suffix}`,
        description: `Temporary listing test description ${subject}`,
        priority,
        impact,
        category
    });

    return result.ticket;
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

        console.log(
            `Cleaned fixture: ${fixture.id}`
        );

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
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

    const t1 = await makeTicket(
        a.clientId,
        'Network connection issue',
        'medium',
        'high',
        'Network'
    );

    const t2 = await makeTicket(
        a.clientId,
        'Software installation issue'
    );

    const t3 = await makeTicket(
        a.secondClientId,
        'Printer connection issue',
        'medium',
        'low',
        'Hardware'
    );

    const t4 = await makeTicket(
        a.adminId,
        'Server maintenance issue',
        'critical',
        'high',
        'Server'
    );

    const t5 = await makeTicket(
        b.clientId,
        'Network connection issue',
        'medium',
        'high',
        'Network'
    );

    pass('Five tickets created across organizations');

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'in_progress'
        WHERE id = $1
    `, [t1.id, a.adminId, a.id]);

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'resolved',
            resolved_at = NOW(),
            resolution = 'Test resolution'
        WHERE id = $1
    `, [t4.id, a.adminId, a.id]);


    console.log('\n===== ROLE-BASED VISIBILITY =====');

    const global = await listTickets(
        superAdminId,
        { search: suffix }
    );

    assert.equal(global.pagination.total, 5);
    pass('Super Admin sees both organizations');

    const scoped = await listTickets(
        superAdminId,
        {},
        a.id
    );

    assert.equal(scoped.pagination.total, 4);
    pass('Super Admin organization scope works');

    const adminA = await listTickets(a.adminId);

    assert.equal(adminA.pagination.total, 4);
    assert.ok(adminA.tickets.every(
        t => t.organization_id === a.id
    ));

    pass('Administrator A sees only organization A');

    const adminB = await listTickets(b.adminId);

    assert.equal(adminB.pagination.total, 1);
    assert.equal(adminB.tickets[0].id, t5.id);

    pass('Administrator B sees only organization B');

    const clientA = await listTickets(a.clientId);

    assert.equal(clientA.pagination.total, 2);
    assert.ok(clientA.tickets.every(
        t => t.created_by === a.clientId
    ));

    pass('Client sees only personally created tickets');

    const secondClient = await listTickets(
        a.secondClientId
    );

    assert.equal(secondClient.pagination.total, 1);
    assert.equal(secondClient.tickets[0].id, t3.id);

    pass('Same-organization client isolation enforced');

    await reject(
        'Foreign organization administrator scope rejected',
        () => listTickets(a.adminId, {}, b.id),
        'ORGANIZATION_ACCESS_DENIED'
    );

    await reject(
        'Foreign organization client scope rejected',
        () => listTickets(a.clientId, {}, b.id),
        'ORGANIZATION_ACCESS_DENIED'
    );

    await reject(
        'Unknown actor rejected',
        () => listTickets(randomUUID()),
        'ACCESS_DENIED'
    );


    console.log('\n===== SEARCH AND FILTERING =====');

    const search = await listTickets(
        a.adminId,
        { search: 'NETWORK CONNECTION' }
    );

    assert.equal(search.pagination.total, 1);
    assert.equal(search.tickets[0].id, t1.id);

    pass('Case-insensitive subject search works');

    const description = await listTickets(
        a.adminId,
        { search: 'Temporary listing test description' }
    );

    assert.equal(description.pagination.total, 4);

    pass('Description search works');

    const number = await listTickets(
        a.adminId,
        { search: String(t1.ticket_number) }
    );

    assert.ok(number.tickets.some(t => t.id === t1.id));

    pass('Ticket number search works');

    const noMatch = await listTickets(
        a.adminId,
        { search: randomUUID() }
    );

    assert.equal(noMatch.pagination.total, 0);

    pass('Nonmatching search returns empty result');

    const status = await listTickets(
        a.adminId,
        { status: 'in_progress' }
    );

    assert.equal(status.pagination.total, 1);
    assert.equal(status.tickets[0].id, t1.id);

    pass('Status filtering works');

    const priority = await listTickets(
        a.adminId,
        { priority: 'critical' }
    );

    assert.equal(priority.pagination.total, 1);
    assert.equal(priority.tickets[0].id, t4.id);

    pass('Priority filtering works');

    const impact = await listTickets(
        a.adminId,
        { impact: 'high' }
    );

    assert.equal(impact.pagination.total, 2);

    pass('Impact filtering works');

    const category = await listTickets(
        a.adminId,
        { category: 'network' }
    );

    assert.equal(category.pagination.total, 1);

    pass('Category filtering works');

    const combined = await listTickets(
        a.adminId,
        {
            category: 'Network',
            priority: 'medium',
            impact: 'high',
            status: 'in_progress'
        }
    );

    assert.equal(combined.pagination.total, 1);
    assert.equal(combined.tickets[0].id, t1.id);

    pass('Combined filters work');

    const assigned = await listTickets(
        a.adminId,
        { assignedTo: a.adminId }
    );

    assert.equal(assigned.pagination.total, 2);

    pass('Administrator assignment filter works');

    const creator = await listTickets(
        a.adminId,
        { createdBy: a.clientId }
    );

    assert.equal(creator.pagination.total, 2);

    pass('Creator filtering works');


    console.log('\n===== PAGINATION AND SORTING =====');

    const page1 = await listTickets(a.adminId, {
        page: 1,
        limit: 2,
        sortBy: 'ticketNumber',
        sortOrder: 'asc'
    });

    const page2 = await listTickets(a.adminId, {
        page: 2,
        limit: 2,
        sortBy: 'ticketNumber',
        sortOrder: 'asc'
    });

    assert.equal(page1.tickets.length, 2);
    assert.equal(page2.tickets.length, 2);

    pass('Page sizes are correct');

    assert.equal(page1.pagination.total, 4);
    assert.equal(page1.pagination.totalPages, 2);

    pass('Pagination totals are correct');

    assert.equal(page1.pagination.hasNextPage, true);
    assert.equal(page1.pagination.hasPreviousPage, false);
    assert.equal(page2.pagination.hasNextPage, false);
    assert.equal(page2.pagination.hasPreviousPage, true);

    pass('Pagination navigation flags are correct');

    const paginatedIds = new Set([
        ...page1.tickets.map(t => t.id),
        ...page2.tickets.map(t => t.id)
    ]);

    assert.equal(paginatedIds.size, 4);

    pass('No duplicate records between pages');

    const emptyPage = await listTickets(a.adminId, {
        page: 3,
        limit: 2
    });

    assert.equal(emptyPage.tickets.length, 0);
    assert.equal(emptyPage.pagination.total, 4);

    pass('Out-of-range page handled correctly');

    const severity = await listTickets(a.adminId, {
        sortBy: 'priority',
        sortOrder: 'desc'
    });

    assert.equal(severity.tickets[0].priority, 'critical');

    pass('Priority severity sorting works');

    const ascending = await listTickets(a.adminId, {
        sortBy: 'ticketNumber',
        sortOrder: 'asc'
    });

    const descending = await listTickets(a.adminId, {
        sortBy: 'ticketNumber',
        sortOrder: 'desc'
    });

    assert.deepEqual(
        ascending.tickets.map(t => t.id),
        descending.tickets.map(t => t.id).reverse()
    );

    pass('Ascending and descending sorting work');


    console.log('\n===== QUEUE MANAGEMENT =====');

    for (const [queue, expected] of [
        ['all', 4],
        ['assigned', 2],
        ['unassigned', 2],
        ['my_tickets', 2],
        ['in_progress', 1],
        ['resolved', 1],
        ['closed', 0],
        ['reopened', 0],
        ['waiting_client', 0],
        ['waiting_internal', 0],
        ['sla_at_risk', 0],
        ['sla_breached', 0]
    ]) {
        const result = await listTickets(
            a.adminId,
            { queue }
        );

        assert.equal(
            result.pagination.total,
            expected,
            `Unexpected queue count: ${queue}`
        );

        pass(`Queue ${queue} verified`);
    }

    await reject(
        'Client management queue restricted',
        () => listTickets(a.clientId, {
            queue: 'unassigned'
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Client assignee filter restricted',
        () => listTickets(a.clientId, {
            assignedTo: a.adminId
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Client creator filter restricted',
        () => listTickets(a.clientId, {
            createdBy: a.secondClientId
        }),
        'ACCESS_DENIED'
    );


    console.log('\n===== SLA QUEUES =====');

    const slaId = randomUUID();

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
            $1, $2, 'medium',
            100, 200, 80, TRUE, TRUE
        )
    `, [slaId, a.id]);

    const atRisk = await makeTicket(
        a.clientId,
        'SLA warning test'
    );

    const breached = await makeTicket(
        a.clientId,
        'SLA breach test'
    );

    await pool.query(`
        UPDATE tickets
        SET first_response_due_at =
            NOW() + INTERVAL '10 minutes'
        WHERE id = $1
    `, [atRisk.id]);

    await pool.query(`
        UPDATE tickets
        SET first_response_due_at =
            NOW() - INTERVAL '10 minutes'
        WHERE id = $1
    `, [breached.id]);

    const riskQueue = await listTickets(
        a.adminId,
        { queue: 'sla_at_risk' }
    );

    assert.equal(riskQueue.pagination.total, 1);
    assert.equal(riskQueue.tickets[0].id, atRisk.id);
    assert.equal(riskQueue.tickets[0].sla_status, 'at_risk');

    pass('SLA at-risk queue works');

    const breachQueue = await listTickets(
        a.adminId,
        { queue: 'sla_breached' }
    );

    assert.equal(breachQueue.pagination.total, 1);
    assert.equal(breachQueue.tickets[0].id, breached.id);
    assert.equal(
        breachQueue.tickets[0].sla_status,
        'breached'
    );

    pass('SLA breached queue works');


    console.log('\n===== LICENSE AND ACCOUNT SECURITY =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    const expired = await listTickets(a.adminId);

    assert.equal(expired.access.readOnly, true);
    assert.equal(expired.access.licenseStatus, 'expired');
    assert.equal(expired.pagination.total, 6);

    pass('Expired administrator retains read-only access');

    const expiredClient = await listTickets(a.clientId);

    assert.equal(expiredClient.access.readOnly, true);
    assert.equal(expiredClient.pagination.total, 4);

    pass('Expired client retains own-ticket access');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Suspended license blocks listing',
        () => listTickets(a.adminId),
        'LICENSE_SUSPENDED'
    );

    const platformAccess = await listTickets(
        superAdminId,
        {},
        a.id
    );

    assert.equal(platformAccess.pagination.total, 6);

    pass('Super Admin retains platform visibility');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE,
            expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Inactive account rejected',
        () => listTickets(a.clientId),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Mandatory password change enforced',
        () => listTickets(a.clientId),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    await reject(
        'Suspended organization rejected',
        () => listTickets(a.adminId),
        'ORGANIZATION_INACTIVE'
    );


    console.log('\n===== DATA PROTECTION =====');

    const protectedResult = await listTickets(
        superAdminId,
        {},
        a.id
    );

    for (const ticket of protectedResult.tickets) {
        for (const field of [
            'password_hash',
            'token_hash',
            'password',
            'license_code',
            'description'
        ]) {
            assert.equal(
                Object.hasOwn(ticket, field),
                false
            );
        }
    }

    pass('Sensitive fields excluded from listing');

    await assert.rejects(
        () => listTickets(superAdminId, {
            sortBy: 'created_at; DROP TABLE tickets'
        }),
        error => error.name === 'ZodError'
    );

    pass('SQL sorting injection rejected');

    console.log('\n====================================');
    console.log(`TICKET LISTING TESTS: ${passed} PASSED`);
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
