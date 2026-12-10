import fs from 'node:fs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

import {
    createTicket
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
        teamId: randomUUID(),
        adminId: randomUUID(),
        clientId: randomUUID(),
        secondClientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Dashboard Summary Test ${label} ${suffix}`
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
            `DASH-${label}-${suffix.slice(0, 20)}`,
            fixture.name,
            `${fixture.id}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, $3, 'active')
        `, [
            fixture.teamId,
            fixture.id,
            `Dashboard Summary Team ${label}`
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
                fixture.teamId,
                `Dashboard Test ${user.role}`,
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
        description: `Temporary dashboard test description ${subject}`,
        priority,
        impact,
        category
    });

    return result.ticket;
}

async function cleanup(fixture) {
    const db = await pool.connect();

    try {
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



import {
    getDashboardSummary
} from '../src/services/dashboard.service.js';

function check(name, actual, expected) {
    assert.deepEqual(actual, expected, name);
    pass(name);
}

async function validateDatabase() {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    const isDevDb = process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2';
    const isTestDb = process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || '');
    if (
        (!isDevDb && !isTestDb) ||
        !['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    ) {
        throw new Error(
            'Tests restricted to local development or isolated test database'
        );
    }

    const result = await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS username,
            host(inet_server_addr()) AS address,
            (SELECT COUNT(*)::integer
             FROM tickets) AS tickets,
            (SELECT COUNT(*)::integer
             FROM schema_migrations) AS migrations
    `);

    const identity = result.rows[0];

    assert.equal(identity.database, process.env.DB_NAME);
    assert.equal(identity.username, 'niteops_runtime');

    const localAddress =
        ['127.0.0.1', '::1'].includes(identity.address);

    const expectedCiAddress =
        process.env.NITEOPS_CI_POSTGRES_ADDRESS;

    const verifiedCiAddress =
        process.env.GITHUB_ACTIONS === 'true' &&
        process.env.CI === 'true' &&
        (isDevDb || isTestDb) &&
        process.env.DB_HOST === 'localhost' &&
        identity.database === process.env.DB_NAME &&
        identity.username === 'niteops_runtime' &&
        typeof expectedCiAddress === 'string' &&
        expectedCiAddress.length > 0 &&
        identity.address === expectedCiAddress;

    assert.ok(
        localAddress || verifiedCiAddress,
        'Database server address failed safety verification'
    );

    assert.equal(identity.tickets, 0);
    assert.equal(
        identity.migrations,
        fs.readdirSync(new URL('../database/migrations/', import.meta.url))
            .filter((name) => name.endsWith('.sql')).length
    );

    console.log('PASS: Development database guard');
}

function expectedStatuses(overrides = {}) {
    return {
        new: 0,
        assigned: 0,
        in_progress: 0,
        resolving: 0,
        waiting_client: 0,
        waiting_internal: 0,
        resolved: 0,
        reopened: 0,
        closed: 0,
        ...overrides
    };
}

function expectedPriorities(overrides = {}) {
    return {
        low: 0,
        medium: 0,
        high: 0,
        critical: 0,
        ...overrides
    };
}

let baselineVerified = false;

try {

    await validateDatabase();

    baselineVerified = true;

    const superAdmin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        ORDER BY id
        LIMIT 1
    `);

    assert.equal(superAdmin.rowCount, 1);

    superAdminId = superAdmin.rows[0].id;

    const a = await createFixture('A');
    const b = await createFixture('B');

    console.log('\n===== EMPTY DASHBOARD =====');

    const empty = await getDashboardSummary(a.adminId);

    check(
        'Empty dashboard summary',
        empty.summary,
        {
            total: 0,
            open: 0,
            completed: 0,
            resolved: 0,
            closed: 0,
            inProgress: 0,
            resolving: 0,
            waitingClient: 0,
            waitingInternal: 0,
            reopened: 0,
            unassigned: 0,
            assigned: 0
        }
    );

    check(
        'Empty status counters',
        empty.byStatus,
        expectedStatuses()
    );

    check(
        'Empty priority counters',
        empty.byPriority,
        expectedPriorities()
    );

    check(
        'Empty management queue',
        empty.management.queues.total,
        0
    );

    const emptyClient = await getDashboardSummary(
        a.clientId
    );

    check(
        'Empty client dashboard',
        emptyClient.summary.total,
        0
    );

    console.log('\n===== TICKET FIXTURES =====');

    const t1 = await makeTicket(
        a.clientId,
        'Dashboard network issue',
        'medium'
    );

    const t2 = await makeTicket(
        a.clientId,
        'Dashboard software issue',
        'low'
    );

    const t3 = await makeTicket(
        a.secondClientId,
        'Dashboard hardware issue',
        'high'
    );

    const t4 = await makeTicket(
        a.adminId,
        'Dashboard server issue',
        'critical'
    );

    await makeTicket(
        b.clientId,
        'Dashboard foreign organization issue',
        'medium'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'in_progress'
        WHERE id = $1
    `, [t1.id, a.adminId, a.teamId]);

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'resolved',
            resolved_at = NOW(),
            resolution = 'Dashboard test resolution'
        WHERE id = $1
    `, [t4.id, a.adminId, a.teamId]);

    console.log('\n===== ROLE AND TENANT ISOLATION =====');

    const global = await getDashboardSummary(
        superAdminId
    );

    check(
        'Super Admin sees all five tickets',
        global.summary.total,
        5
    );

    check(
        'Super Admin role',
        global.access.role,
        'super_admin'
    );

    check(
        'Global organization scope',
        global.access.organizationId,
        null
    );

    check(
        'Super Admin organization counters available',
        Object.hasOwn(global.management, 'organizations'),
        true
    );

    check(
        'Super Admin user counters available',
        Object.hasOwn(global.management.users, 'super_admins'),
        true
    );

    const scoped = await getDashboardSummary(
        superAdminId,
        { organizationId: a.id }
    );

    check(
        'Super Admin organization filter',
        scoped.summary.total,
        4
    );

    check(
        'Requested organization returned',
        scoped.access.organizationId,
        a.id
    );

    check(
        'Scoped organization counter',
        scoped.management.organizations.total,
        1
    );

    const adminA = await getDashboardSummary(
        a.adminId
    );

    const adminB = await getDashboardSummary(
        b.adminId
    );

    check(
        'Administrator A isolation',
        adminA.summary.total,
        4
    );

    check(
        'Administrator B isolation',
        adminB.summary.total,
        1
    );

    check(
        'Administrator organization scope',
        adminA.access.organizationId,
        a.id
    );

    check(
        'Administrator role',
        adminA.access.role,
        'administrator'
    );

    check(
        'Administrator platform counters hidden',
        Object.hasOwn(adminA.management, 'organizations'),
        false
    );

    check(
        'Administrator super admin counters hidden',
        Object.hasOwn(
            adminA.management.users,
            'super_admins'
        ),
        false
    );

    const clientA = await getDashboardSummary(
        a.clientId
    );

    const clientA2 = await getDashboardSummary(
        a.secondClientId
    );

    const clientB = await getDashboardSummary(
        b.clientId
    );

    check(
        'Client A sees own tickets',
        clientA.summary.total,
        2
    );

    check(
        'Second client isolation',
        clientA2.summary.total,
        1
    );

    check(
        'Foreign client isolation',
        clientB.summary.total,
        1
    );

    check(
        'Client management counters hidden',
        Object.hasOwn(clientA, 'management'),
        false
    );

    check(
        'Client assigned counter hidden',
        Object.hasOwn(clientA.summary, 'assigned'),
        false
    );

    check(
        'Client unassigned counter hidden',
        Object.hasOwn(clientA.summary, 'unassigned'),
        false
    );

    check(
        'Client role',
        clientA.access.role,
        'client'
    );

    await reject(
        'Foreign administrator scope denied',
        () => getDashboardSummary(
            a.adminId,
            { organizationId: b.id }
        ),
        'ORGANIZATION_ACCESS_DENIED'
    );

    await reject(
        'Foreign client scope denied',
        () => getDashboardSummary(
            a.clientId,
            { organizationId: b.id }
        ),
        'ORGANIZATION_ACCESS_DENIED'
    );

    await reject(
        'Unknown actor denied',
        () => getDashboardSummary(randomUUID()),
        'ACCESS_DENIED'
    );

    console.log('\n===== COUNTER ACCURACY =====');

    check(
        'Complete administrator summary',
        adminA.summary,
        {
            total: 4,
            open: 3,
            completed: 1,
            resolved: 1,
            closed: 0,
            inProgress: 1,
            resolving: 0,
            waitingClient: 0,
            waitingInternal: 0,
            reopened: 0,
            unassigned: 2,
            assigned: 2
        }
    );

    check(
        'Administrator status distribution',
        adminA.byStatus,
        expectedStatuses({
            new: 2,
            in_progress: 1,
            resolved: 1
        })
    );

    check(
        'Administrator priority distribution',
        adminA.byPriority,
        expectedPriorities({
            low: 1,
            medium: 1,
            high: 1,
            critical: 1
        })
    );

    check(
        'Client status distribution',
        clientA.byStatus,
        expectedStatuses({
            new: 1,
            in_progress: 1
        })
    );

    check(
        'Client priority distribution',
        clientA.byPriority,
        expectedPriorities({
            low: 1,
            medium: 1
        })
    );

    check(
        'Administrator user counters',
        adminA.management.users,
        {
            total: 3,
            active: 3,
            inactive: 0,
            suspended: 0,
            administrators: 1,
            team_members: 0,
            clients: 2
        }
    );

    check(
        'Administrator license counters',
        adminA.management.licenses,
        {
            total: 1,
            suspended: 0,
            scheduled: 0,
            expired: 0,
            expiring_soon: 0,
            active: 1,
            missing: 0
        }
    );

    check(
        'Complete management queue counters',
        adminA.management.queues,
        {
            total: 4,
            open: 3,
            unassigned: 2,
            assigned: 1,
            in_progress: 1,
            resolving: 0,
            waiting_client: 0,
            waiting_internal: 0,
            resolved: 1,
            pending_reviews: 1,
            reopened: 0,
            closed: 0,
            sla_breached: 0,
            sla_at_risk: 0,
            my_tickets: 2
        }
    );

    console.log('\n===== LICENSE SECURITY =====');

    check(
        'Active license status',
        adminA.access.licenseStatus,
        'active'
    );

    check(
        'Active license writable access',
        adminA.access.readOnly,
        false
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    const expired = await getDashboardSummary(
        a.adminId
    );

    check(
        'Expired license status',
        expired.access.licenseStatus,
        'expired'
    );

    check(
        'Expired administrator read-only',
        expired.access.readOnly,
        true
    );

    check(
        'Expired administrator retains visibility',
        expired.summary.total,
        4
    );

    const expiredClient = await getDashboardSummary(
        a.clientId
    );

    check(
        'Expired client read-only',
        expiredClient.access.readOnly,
        true
    );

    check(
        'Expired client retains own-ticket visibility',
        expiredClient.summary.total,
        2
    );

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Suspended administrator denied',
        () => getDashboardSummary(a.adminId),
        'LICENSE_SUSPENDED'
    );

    await reject(
        'Suspended client denied',
        () => getDashboardSummary(a.clientId),
        'LICENSE_SUSPENDED'
    );

    const platform = await getDashboardSummary(
        superAdminId,
        { organizationId: a.id }
    );

    check(
        'Super Admin retains suspended organization access',
        platform.summary.total,
        4
    );

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE,
            starts_at = NOW() + INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Scheduled license denied',
        () => getDashboardSummary(a.adminId),
        'LICENSE_NOT_ACTIVE'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    console.log('\n===== ACCOUNT SECURITY =====');

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Inactive account denied',
        () => getDashboardSummary(a.clientId),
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
        () => getDashboardSummary(a.clientId),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    await reject(
        'Suspended organization denied',
        () => getDashboardSummary(a.adminId),
        'ORGANIZATION_INACTIVE'
    );

    console.log('\n===== INPUT VALIDATION =====');

    await assert.rejects(
        () => getDashboardSummary(
            superAdminId,
            { organizationId: 'invalid-uuid' }
        ),
        error => error.name === 'ZodError'
    );

    pass('Invalid organization UUID rejected');

    await assert.rejects(
        () => getDashboardSummary(
            superAdminId,
            { unexpected: true }
        ),
        error => error.name === 'ZodError'
    );

    pass('Unexpected query fields rejected');

    await assert.rejects(
        () => getDashboardSummary('invalid-actor'),
        error => error.name === 'ZodError'
    );

    pass('Invalid actor UUID rejected');

    console.log('\n===== SUMMARY ASSERTIONS COMPLETED =====');

} catch (error) {

    console.error('TEST FAILED:', error);
    process.exitCode = 1;

} finally {

    console.log('\n===== FIXTURE CLEANUP =====');

    for (const fixture of fixtures.reverse()) {

        try {

            await cleanup(fixture);

            const remaining = await pool.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
            `, [fixture.id]);

            assert.equal(remaining.rowCount, 0);

            pass('Fixture removal verified');

        } catch (error) {

            console.error(
                'Cleanup failed:',
                fixture.id,
                error
            );

            process.exitCode = 1;
        }
    }

    try {

        if (baselineVerified) {

            const remaining = await pool.query(`
                SELECT COUNT(*)::integer AS total
                FROM tickets
            `);

            assert.equal(remaining.rows[0].total, 0);

            pass('Zero permanent tickets verified');

            assert.equal(pool.waitingCount, 0);

            assert.equal(
                pool.totalCount,
                pool.idleCount
            );

            pass('Database connections released');
        }

    } catch (error) {

        console.error('Final verification failed:', error);
        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}

console.log('\n====================================');
console.log(`DASHBOARD SUMMARY TESTS: ${passed} PASSED`);

if (process.exitCode) {
    console.log('DASHBOARD SUMMARY ACCEPTANCE: FAILED');
} else {
    console.log('DASHBOARD SUMMARY ACCEPTANCE: PASSED');
}

console.log('====================================');
