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
            `Dashboard Test Team ${label} ${suffix.slice(0, 8)}`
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

import { performance } from 'node:perf_hooks';

let verified = false;

function percentile(values, fraction) {

    const sorted = [...values].sort((a, b) => a - b);

    return sorted[
        Math.max(0, Math.ceil(sorted.length * fraction) - 1)
    ];
}

async function benchmark(label, concurrency, operation) {

    const durations = [];

    let peakWaiting = 0;

    const monitor = setInterval(() => {

        peakWaiting = Math.max(
            peakWaiting,
            pool.waitingCount
        );

    }, 5);

    const started = performance.now();

    let results;

    try {

        results = await Promise.allSettled(
            Array.from(
                { length: concurrency },
                async (_, index) => {

                    const begin = performance.now();

                    await operation(index);

                    durations.push(
                        performance.now() - begin
                    );
                }
            )
        );

    } finally {

        clearInterval(monitor);
    }

    const elapsed = performance.now() - started;

    const failed = results.filter(
        result => result.status === 'rejected'
    );

    console.log(JSON.stringify({

        workload: label,
        requests: concurrency,
        successful: durations.length,
        failed: failed.length,
        elapsedMs: Number(elapsed.toFixed(2)),
        averageMs: durations.length
            ? Number((
                durations.reduce((a, b) => a + b, 0) /
                durations.length
            ).toFixed(2))
            : null,
        p50Ms: durations.length
            ? Number(percentile(durations, 0.50).toFixed(2))
            : null,
        p95Ms: durations.length
            ? Number(percentile(durations, 0.95).toFixed(2))
            : null,
        p99Ms: durations.length
            ? Number(percentile(durations, 0.99).toFixed(2))
            : null,
        throughputPerSecond: Number((
            durations.length / (elapsed / 1000)
        ).toFixed(2)),
        peakPoolWaiting: peakWaiting,
        poolConnections: pool.totalCount,
        idleConnections: pool.idleCount,
        remainingWaiters: pool.waitingCount

    }, null, 2));

    for (const failure of failed.slice(0, 5)) {
        console.error(failure.reason);
    }

    assert.equal(failed.length, 0);
    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);

    pass(`${label}: ${concurrency} requests completed`);
}

try {

    console.log('\n===== DEVELOPMENT SAFETY =====');

    const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST);
    const isDevTarget = process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2';
    const isIsolatedTestTarget = process.env.NODE_ENV === 'test' && /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/.test(process.env.DB_NAME || '');
    if (!isLocalHost || (!isDevTarget && !isIsolatedTestTarget)) {
        throw new Error('Local development or isolated test database only');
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

    assert.ok(identity.database === 'niteops_v2' || isIsolatedTestTarget);
    assert.equal(identity.username, 'niteops_runtime');

    const localAddress =
        ['127.0.0.1', '::1'].includes(identity.address);

    const expectedCiAddress =
        process.env.NITEOPS_CI_POSTGRES_ADDRESS;

    const verifiedCiAddress =
        process.env.GITHUB_ACTIONS === 'true' &&
        process.env.CI === 'true' &&
        process.env.NODE_ENV === 'development' &&
        process.env.DB_HOST === 'localhost' &&
        process.env.DB_NAME === 'niteops_v2' &&
        identity.database === 'niteops_v2' &&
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

    verified = true;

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

    console.log('\n===== CAPACITY FIXTURES =====');

    for (let index = 0; index < 100; index++) {

        const fixture = index % 2 === 0 ? a : b;

        await makeTicket(
            fixture.clientId,
            `Capacity ticket ${index}`,
            ['low', 'medium', 'high', 'critical'][index % 4]
        );
    }

    const total = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM tickets
    `);

    assert.equal(total.rows[0].total, 100);

    pass('100 temporary tickets prepared');

    const services = [
        getDashboardSummary,
        getDashboardTrends,
        getDashboardSla,
        getDashboardPerformance,
        getDashboardOrganizations
    ];

    console.log('\n===== WARMUP =====');

    for (const service of services) {
        await service(a.adminId);
        await service(b.adminId);
        await service(superAdminId);
    }

    console.log('\n===== MIXED REPORTING CAPACITY =====');

    for (const concurrency of [50, 100, 150]) {

        await benchmark(
            'Mixed organization reporting',
            concurrency,
            async index => {

                const fixture = index % 2 === 0 ? a : b;

                const service =
                    services[index % services.length];

                const result = await service(
                    fixture.adminId
                );

                assert.equal(
                    result.access.organizationId,
                    fixture.id
                );

                if (service === getDashboardSummary) {

                    assert.equal(
                        result.summary.total,
                        50
                    );
                }
            }
        );
    }

    console.log('\n===== PLATFORM DASHBOARD CAPACITY =====');

    await benchmark(
        'Super Admin dashboard',
        150,
        async () => {

            const result = await getDashboardSummary(
                superAdminId
            );

            assert.equal(result.summary.total, 100);
        }
    );

    console.log('\n===== CLIENT ISOLATION CAPACITY =====');

    await benchmark(
        'Client dashboard',
        150,
        async index => {

            const fixture = index % 2 === 0 ? a : b;

            const result = await getDashboardSummary(
                fixture.clientId
            );

            assert.equal(result.summary.total, 50);

            assert.equal(
                result.access.organizationId,
                fixture.id
            );

            assert.equal(
                Object.hasOwn(result, 'management'),
                false
            );
        }
    );

    console.log('\n===== DATABASE HEALTH =====');

    const indexes = (await pool.query(`
        SELECT
            COUNT(*)::integer AS total,
            COUNT(*) FILTER (
                WHERE NOT i.indisvalid
                   OR NOT i.indisready
            )::integer AS unhealthy
        FROM pg_index i
        JOIN pg_class c
            ON c.oid = i.indrelid
        JOIN pg_namespace n
            ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
    `)).rows[0];

    console.log('Index health:', indexes);

    assert.equal(indexes.unhealthy, 0);

    pass('All public indexes healthy');

    const constraints = (await pool.query(`
        SELECT
            COUNT(*)::integer AS total,
            COUNT(*) FILTER (
                WHERE NOT convalidated
            )::integer AS unvalidated
        FROM pg_constraint c
        JOIN pg_namespace n
            ON n.oid = c.connamespace
        WHERE n.nspname = 'public'
    `)).rows[0];

    console.log('Constraint health:', constraints);

    assert.equal(constraints.unvalidated, 0);

    pass('All public constraints validated');

    console.log('\n===== DATABASE CONFIGURATION =====');

    const settings = await pool.query(`
        SELECT name, setting, unit
        FROM pg_settings
        WHERE name IN (
            'max_connections',
            'shared_buffers',
            'effective_cache_size',
            'work_mem',
            'statement_timeout',
            'lock_timeout',
            'idle_in_transaction_session_timeout',
            'autovacuum',
            'fsync',
            'full_page_writes',
            'synchronous_commit'
        )
        ORDER BY name
    `);

    console.table(settings.rows);

    console.log('\n===== DATABASE STATISTICS =====');

    const stats = await pool.query(`
        SELECT
            xact_commit,
            xact_rollback,
            deadlocks,
            temp_files,
            temp_bytes,
            blks_hit,
            blks_read
        FROM pg_stat_database
        WHERE datname = current_database()
    `);

    console.table(stats.rows);

    console.log('\n===== DATABASE ROLE SECURITY =====');

    const role = (await pool.query(`
        SELECT
            rolsuper,
            rolcreatedb,
            rolcreaterole,
            rolreplication,
            rolbypassrls
        FROM pg_roles
        WHERE rolname = current_user
    `)).rows[0];

    console.log(role);

    assert.ok(
        Object.values(role).every(value => value === false)
    );

    pass('Application role has no elevated privileges');

} catch (error) {

    console.error('CAPACITY TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    console.log('\n===== CLEANUP =====');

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

        if (verified) {

            const remaining = await pool.query(`
                SELECT COUNT(*)::integer AS total
                FROM tickets
            `);

            assert.equal(remaining.rows[0].total, 0);

            pass('Zero permanent tickets');

            assert.equal(pool.waitingCount, 0);
            assert.equal(pool.totalCount, pool.idleCount);

            pass('All connections released');
        }

    } catch (error) {

        console.error('Final verification failed:', error);
        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}

console.log(`CAPACITY CHECKS: ${passed} PASSED`);

console.log(
    process.exitCode
        ? 'CAPACITY ACCEPTANCE: FAILED'
        : 'CAPACITY ACCEPTANCE: PASSED'
);
