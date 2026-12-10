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
        name: `Dashboard Reporting Test ${label} ${suffix}`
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
            `Dashboard Reporting Team ${label}`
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
    getDashboardSummary,
    getDashboardTrends,
    getDashboardSla,
    getDashboardPerformance,
    getDashboardOrganizations
} from '../src/services/dashboard.service.js';

function check(name, actual, expected) {
    assert.deepEqual(actual, expected, name);
    pass(name);
}

let baselineVerified = false;

try {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    const isDevDb = process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2';
    const isTestDb = process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || '');
    if (
        (!isDevDb && !isTestDb) ||
        !['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    ) {
        throw new Error('Local development or isolated test DB only');
    }

    const identity = (await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS username,
            host(inet_server_addr()) AS address,
            (SELECT COUNT(*)::integer
             FROM tickets) AS tickets,
            (SELECT COUNT(*)::integer
             FROM schema_migrations) AS migrations
    `)).rows[0];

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

    baselineVerified = true;

    pass('Development database verified');

    const actor = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        ORDER BY id
        LIMIT 1
    `);

    assert.equal(actor.rowCount, 1);

    superAdminId = actor.rows[0].id;

    const a = await createFixture('A');
    const b = await createFixture('B');

    console.log('\n===== EMPTY REPORTING =====');

    const emptyTrends = await getDashboardTrends(
        a.adminId, { days: 7 }
    );

    check('Empty calendar length',
        emptyTrends.trends.length, 7);

    check('Empty trends totals',
        emptyTrends.totals,
        { created: 0, resolved: 0, closed: 0, reopened: 0 });

    const emptyPerformance =
        await getDashboardPerformance(a.adminId);

    check('Empty performance total',
        emptyPerformance.total, 0);

    check('Empty completion percentage',
        emptyPerformance.completionPercentage, null);

    check('Empty average response',
        emptyPerformance.averageResponseMinutes, null);

    const emptySla = await getDashboardSla(a.adminId);

    check('Empty SLA response total',
        emptySla.firstResponse.total, 0);

    check('Empty SLA resolution total',
        emptySla.resolution.total, 0);

    check('Empty SLA compliance',
        emptySla.resolution.compliancePercentage, null);

    const emptyOrg =
        await getDashboardOrganizations(a.adminId);

    check('Empty organization ticket count',
        emptyOrg.organizations[0].totalTickets, 0);

    console.log('\n===== CREATE REPORTING FIXTURES =====');

    const t1 = await makeTicket(
        a.clientId, 'Reporting network', 'medium'
    );

    await makeTicket(
        a.clientId, 'Reporting server', 'critical'
    );

    const t3 = await makeTicket(
        a.secondClientId, 'Reporting hardware', 'high'
    );

    await makeTicket(
        a.adminId, 'Reporting software', 'low'
    );

    await makeTicket(
        b.clientId, 'Foreign reporting ticket', 'medium'
    );

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'in_progress',
            created_at = NOW() - INTERVAL '2 hours',
            first_response_at =
                NOW() - INTERVAL '90 minutes'
        WHERE id = $1
    `, [t1.id, a.adminId, a.teamId]);

    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'resolved',
            created_at = NOW() - INTERVAL '2 hours',
            first_response_at =
                NOW() - INTERVAL '90 minutes',
            resolved_at =
                NOW() - INTERVAL '60 minutes',
            resolution = 'Reporting test resolution'
        WHERE id = $1
    `, [t3.id, a.adminId, a.teamId]);

    pass('Reporting fixtures prepared');

    console.log('\n===== TRENDS REPORTING =====');

    const trends = await getDashboardTrends(
        a.adminId, { days: 7 }
    );

    check('Seven-day calendar', trends.days, 7);
    check('UTC reporting timezone', trends.timezone, 'UTC');
    check('Organization created total', trends.totals.created, 4);

    const clientTrends = await getDashboardTrends(
        a.clientId, { days: 7 }
    );

    check('Client trend isolation',
        clientTrends.totals.created, 2);

    const foreignTrends = await getDashboardTrends(
        b.adminId, { days: 7 }
    );

    check('Foreign organization trends',
        foreignTrends.totals.created, 1);

    const globalTrends = await getDashboardTrends(
        superAdminId, { days: 7 }
    );

    check('Global ticket trends',
        globalTrends.totals.created, 5);

    const scopedTrends = await getDashboardTrends(
        superAdminId,
        { days: 7, organizationId: a.id }
    );

    check('Scoped platform trends',
        scopedTrends.totals.created, 4);

    assert.ok(trends.trends.every(
        (row, index, rows) =>
            index === 0 ||
            row.date > rows[index - 1].date
    ));

    pass('Calendar ordered correctly');

    check('Calendar aggregation consistency',
        trends.trends.reduce(
            (sum, row) => sum + row.created, 0
        ),
        trends.totals.created);

    console.log('\n===== SLA REPORTING =====');

    const sla = await getDashboardSla(a.adminId);

    check('First response SLA total',
        sla.firstResponse.total, 4);

    check('Resolution SLA total',
        sla.resolution.total, 4);

    check('Unconfigured response deadlines',
        sla.firstResponse.not_configured, 4);

    check('Unconfigured resolution deadlines',
        sla.resolution.not_configured, 4);

    check('No completed configured SLA samples',
        sla.firstResponse.completed, 0);

    check('SLA basis',
        sla.basis, 'current_ticket_deadlines');

    const foreignSla = await getDashboardSla(b.adminId);

    check('SLA organization isolation',
        foreignSla.firstResponse.total, 1);

    console.log('\n===== PERFORMANCE REPORTING =====');

    const performance =
        await getDashboardPerformance(
            a.adminId, { days: 30 }
        );

    check('Performance ticket total', performance.total, 4);
    check('Completed tickets', performance.completed, 1);
    check('Open tickets', performance.open, 3);
    check('Responded tickets', performance.responded, 2);
    check('Resolution samples', performance.resolvedSamples, 1);
    check('Average response minutes',
        performance.averageResponseMinutes, 30);
    check('Average resolution minutes',
        performance.averageResolutionMinutes, 60);
    check('Completion percentage',
        performance.completionPercentage, 25);

    check('Performance period basis',
        performance.basis, 'tickets_created_within_period');

    check('Performance duration basis',
        performance.durationBasis, 'elapsed_calendar_time');

    const globalPerformance =
        await getDashboardPerformance(superAdminId);

    check('Global performance visibility',
        globalPerformance.total, 5);

    console.log('\n===== ORGANIZATION REPORTING =====');

    const organizations =
        await getDashboardOrganizations(a.adminId);

    check('Organization pagination total',
        organizations.pagination.total, 1);

    check('Organization result length',
        organizations.organizations.length, 1);

    const org = organizations.organizations[0];

    check('Organization identity', org.id, a.id);
    check('Organization total tickets', org.totalTickets, 4);
    check('Organization open tickets', org.openTickets, 3);
    check('Organization completed tickets', org.completedTickets, 1);
    check('Critical open tickets', org.criticalOpenTickets, 1);
    check('Unassigned open tickets', org.unassignedOpenTickets, 2);

    check('Organization response average',
        org.averageResponseMinutes, 30);

    check('Organization resolution average',
        org.averageResolutionMinutes, 60);

    const page = await getDashboardOrganizations(
        a.adminId, { page: 2, limit: 1 }
    );

    check('Out-of-range organization page',
        page.organizations.length, 0);

    check('Out-of-range pagination total',
        page.pagination.total, 1);

    const scopedOrg =
        await getDashboardOrganizations(
            superAdminId,
            { organizationId: b.id }
        );

    check('Platform organization filter',
        scopedOrg.organizations[0].id, b.id);

    console.log('\n===== REPORTING ACCESS SECURITY =====');

    for (const [name, service] of [
        ['SLA', getDashboardSla],
        ['Performance', getDashboardPerformance],
        ['Organizations', getDashboardOrganizations]
    ]) {

        await reject(
            `${name}: client access denied`,
            () => service(a.clientId),
            'ACCESS_DENIED'
        );
    }

    const services = [
        ['Summary', getDashboardSummary],
        ['Trends', getDashboardTrends],
        ['SLA', getDashboardSla],
        ['Performance', getDashboardPerformance],
        ['Organizations', getDashboardOrganizations]
    ];

    for (const [name, service] of services) {

        await reject(
            `${name}: cross-organization access denied`,
            () => service(a.adminId, {
                organizationId: b.id
            }),
            'ORGANIZATION_ACCESS_DENIED'
        );

        await reject(
            `${name}: unknown actor denied`,
            () => service(randomUUID()),
            'ACCESS_DENIED'
        );

        await assert.rejects(
            () => service(superAdminId, {
                unexpected: true
            }),
            error => error.name === 'ZodError'
        );

        pass(`${name}: unexpected input rejected`);
    }

    console.log('\n===== REPORTING INPUT VALIDATION =====');

    for (const days of [0, 91, -1, 1.5]) {

        for (const service of [
            getDashboardTrends,
            getDashboardPerformance
        ]) {

            await assert.rejects(
                () => service(a.adminId, { days }),
                error => error.name === 'ZodError'
            );

            pass(`Invalid reporting period rejected: ${days}`);
        }
    }

    for (const input of [
        { page: 0 },
        { limit: 0 },
        { limit: 101 },
        { page: 100001 }
    ]) {

        await assert.rejects(
            () => getDashboardOrganizations(
                a.adminId, input
            ),
            error => error.name === 'ZodError'
        );

        pass('Invalid organization pagination rejected');
    }

    console.log('\n===== CONCURRENT REPORTING =====');

    const results = await Promise.all(
        Array.from({ length: 30 }, (_, index) => {
            const service = services[index % 5][1];
            return service(a.adminId);
        })
    );

    check('Concurrent reporting requests completed',
        results.length, 30);

    assert.ok(results.every(
        result => result.access.organizationId === a.id
    ));

    pass('Concurrent organization isolation verified');

    check('No waiting database connections',
        pool.waitingCount, 0);

    check('All database connections released',
        pool.idleCount, pool.totalCount);

    console.log('\n===== LICENSE ACCESS =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    for (const [name, service] of services) {

        const result = await service(a.adminId);

        check(`${name}: expired read-only access`,
            result.access.readOnly, true);
    }

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    for (const [name, service] of services) {

        await reject(
            `${name}: suspended license denied`,
            () => service(a.adminId),
            'LICENSE_SUSPENDED'
        );
    }

} catch (error) {

    console.error('REPORTING TEST FAILED:', error);
    process.exitCode = 1;

} finally {

    for (const fixture of fixtures.reverse()) {

        try {

            await cleanup(fixture);

            const remaining = await pool.query(`
                SELECT id FROM organizations
                WHERE id = $1
            `, [fixture.id]);

            assert.equal(remaining.rowCount, 0);

            pass('Fixture cleanup verified');

        } catch (error) {

            console.error('Cleanup failed:', error);
            process.exitCode = 1;
        }
    }

    try {

        if (baselineVerified) {

            const remaining = await pool.query(`
                SELECT COUNT(*)::integer AS total
                FROM tickets
            `);

            check('Zero remaining tickets',
                remaining.rows[0].total, 0);

            check('Final connection waiters',
                pool.waitingCount, 0);

            check('Final connection release',
                pool.idleCount, pool.totalCount);
        }

    } catch (error) {

        console.error('Final verification failed:', error);
        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}

console.log(`REPORTING TESTS: ${passed} PASSED`);

console.log(
    process.exitCode
        ? 'REPORTING ACCEPTANCE: FAILED'
        : 'REPORTING ACCEPTANCE: PASSED'
);
