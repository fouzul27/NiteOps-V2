import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

process.env.NODE_ENV = 'development';
process.env.DB_NAME = 'niteops_loadtest_v2';
process.env.DB_MIGRATION_MODE = 'false';

const { default: pool } =
    await import('../src/config/database.js');

const started = performance.now();

const prefix = 'loadtest-v2';
const users = [];
const organizations = [];

let db;
let transaction = false;
let releaseError;

try {

    console.log('\n===== DATABASE SAFETY =====');

    const identity = (await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS username,
            host(inet_server_addr()) AS address,
            (SELECT COUNT(*)::int
             FROM schema_migrations) AS migrations,
            (SELECT COUNT(*)::int
             FROM tickets) AS tickets,
            (SELECT COUNT(*)::int
             FROM attachment_upload_tracking) AS recovery
    `)).rows[0];

    assert.equal(
        identity.database,
        'niteops_loadtest_v2'
    );

    assert.equal(
        identity.username,
        'niteops_runtime'
    );

    assert.ok(
        ['127.0.0.1', '::1'].includes(identity.address)
    );

    assert.equal(identity.migrations, 18);
    assert.equal(identity.tickets, 0);
    assert.equal(identity.recovery, 71);

    const existing = await pool.query(`
        SELECT COUNT(*)::int AS total
        FROM users
        WHERE username LIKE 'loadtest-v2-%'
    `);

    assert.equal(existing.rows[0].total, 0);

    console.log('PASS: Isolated database verified');

    const { hashPassword } =
        await import('../src/utils/password.js');

    const { createTicket } =
        await import('../src/services/ticket.service.js');

    console.log('\n===== SYNTHETIC IDENTITIES =====');

    const password = process.env.NITEOPS_LOADTEST_PASSWORD;

    assert.ok(password && password.length >= 12);

    const passwordHash = await hashPassword(password);

    const superAdminId = randomUUID();

    users.push({
        id: superAdminId,
        organizationId: null,
        username: `${prefix}-superadmin`,
        role: 'super_admin'
    });

    for (let index = 1; index <= 9; index++) {

        const organizationId = randomUUID();

        const organization = {
            id: organizationId,
            code: `LOADTEST-V2-${index}`,
            name: `Load Test Organization ${index}`,
            adminId: randomUUID(),
            clients: []
        };

        organizations.push(organization);

        users.push({
            id: organization.adminId,
            organizationId,
            username: `${prefix}-admin-${index}`,
            role: 'administrator'
        });

        const clientCount = index <= 5 ? 16 : 15;

        for (let n = 1; n <= clientCount; n++) {

            const client = {
                id: randomUUID(),
                organizationId,
                username: `${prefix}-client-${index}-${n}`,
                role: 'client'
            };

            organization.clients.push(client);
            users.push(client);
        }
    }

    assert.equal(users.length, 150);

    db = await pool.connect();

    await db.query('BEGIN');
    transaction = true;

    for (const organization of organizations) {

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            organization.id,
            organization.code,
            organization.name,
            `${organization.id}@example.invalid`
        ]);
    }

    for (const user of users) {

        await db.query(`
            INSERT INTO users (
                id,
                organization_id,
                name,
                username,
                email,
                password_hash,
                role,
                status,
                must_change_password
            )
            VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, 'active', FALSE
            )
        `, [
            user.id,
            user.organizationId,
            `Load Test ${user.role}`,
            user.username,
            `${user.username}@example.invalid`,
            passwordHash,
            user.role
        ]);
    }

    for (const organization of organizations) {

        await db.query(`
            INSERT INTO organization_licenses (
                organization_id,
                starts_at,
                expires_at,
                max_users,
                created_by
            )
            VALUES (
                $1,
                NOW() - INTERVAL '1 day',
                NOW() + INTERVAL '365 days',
                100,
                $2
            )
        `, [
            organization.id,
            superAdminId
        ]);
    }

    await db.query('COMMIT');
    transaction = false;

    db.release();
    db = null;

    console.log('PASS: 9 synthetic organizations');
    console.log('PASS: 150 synthetic users');
    console.log('PASS: 9 active licenses');

    console.log('\n===== SYNTHETIC TICKETS =====');

    const priorities = [
        'low', 'medium', 'high', 'critical'
    ];

    const categories = [
        'Software',
        'Hardware',
        'Network',
        'Server',
        'Account Access'
    ];

    let created = 0;

    for (const organization of organizations) {

        for (let index = 0; index < 100; index++) {

            const client = organization.clients[
                index % organization.clients.length
            ];

            const result = await createTicket(
                client.id,
                {
                    subject:
                        `Load test ${organization.code} ticket ${index + 1}`,

                    description:
                        'Synthetic service desk ticket for HTTP performance testing.',

                    category:
                        categories[index % categories.length],

                    priority:
                        priorities[index % priorities.length],

                    impact: 'medium'
                }
            );

            assert.equal(
                result.ticket.organization_id,
                organization.id
            );

            assert.equal(
                result.ticket.created_by,
                client.id
            );

            created++;
        }

        console.log(
            `PASS: ${organization.code} - 100 tickets`
        );
    }

    assert.equal(created, 900);

    console.log('\n===== FIXTURE VERIFICATION =====');

    const counts = (await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::int
                FROM organizations
                WHERE code LIKE 'LOADTEST-V2-%'
            ) AS organizations,

            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
                  AND status = 'active'
                  AND must_change_password = FALSE
            ) AS users,

            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
                  AND role = 'super_admin'
            ) AS super_admins,

            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
                  AND role = 'administrator'
            ) AS administrators,

            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
                  AND role = 'client'
            ) AS clients,

            (
                SELECT COUNT(*)::int
                FROM organization_license_status l
                JOIN organizations o
                  ON o.id = l.organization_id
                WHERE o.code LIKE 'LOADTEST-V2-%'
                  AND l.license_status = 'active'
            ) AS licenses,

            (
                SELECT COUNT(*)::int
                FROM tickets
            ) AS tickets,

            (
                SELECT COUNT(*)::int
                FROM attachment_upload_tracking
            ) AS recovery
    `)).rows[0];

    console.table([counts]);

    assert.deepEqual(counts, {
        organizations: 9,
        users: 150,
        super_admins: 1,
        administrators: 9,
        clients: 140,
        licenses: 9,
        tickets: 900,
        recovery: 71
    });

    const isolation = await pool.query(`
        SELECT t.id
        FROM tickets t
        JOIN users u ON u.id = t.created_by
        WHERE t.organization_id
              IS DISTINCT FROM u.organization_id
    `);

    assert.equal(isolation.rowCount, 0);

    console.log('PASS: Ticket organization isolation');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    console.log('PASS: Database connections released');

    console.log(
        'Fixture preparation duration:',
        ((performance.now() - started) / 1000).toFixed(2),
        'seconds'
    );

    console.log('\nLOAD TEST FIXTURES: PASSED');

} catch (error) {

    if (db && transaction) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;
        }
    }

    console.error(
        'FIXTURE PREPARATION FAILED:',
        error.code || error.name,
        error.message
    );

    process.exitCode = 1;

} finally {

    if (db) db.release(releaseError);

    await pool.end();
}