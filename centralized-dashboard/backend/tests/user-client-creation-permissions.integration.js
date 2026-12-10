import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { createClient } from '../src/services/user.service.js';

const databaseNamePattern =
    /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;

function assertIsolatedTestDatabase() {
    if (
        process.env.NODE_ENV !== 'test' ||
        !databaseNamePattern.test(process.env.DB_NAME || '') ||
        !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)
    ) {
        throw new Error(
            'Client permission integration tests require a dedicated local test database'
        );
    }
}

const suffix = randomUUID().replace(/-/g, '');
const fixtures = {};
let passed = 0;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

function clientInput(label) {
    const safeLabel = label.toLowerCase().replace(/[^a-z0-9._-]/g, '-');

    return {
        name: `Permission Test ${label}`,
        username: `permission.${safeLabel}.${suffix.slice(0, 10)}`,
        email: `${safeLabel}.${suffix}@example.invalid`,
        password: 'Temporary-Test-Password123!'
    };
}

async function insertOrganization(db, label) {
    const result = await db.query(`
        INSERT INTO organizations (code, name, email, status)
        VALUES ($1, $2, $3, 'active')
        RETURNING id
    `, [
        `PERMISSION-${label}-${suffix.slice(0, 8)}`,
        `Permission Test ${label} ${suffix.slice(0, 8)}`,
        `${label}.${suffix}@example.invalid`
    ]);

    return result.rows[0].id;
}

async function insertTeam(db, organizationId, name) {
    const result = await db.query(`
        INSERT INTO support_teams (organization_id, name, status)
        VALUES ($1, $2, 'active')
        RETURNING id
    `, [organizationId, name]);

    return result.rows[0].id;
}

async function insertUser(db, { organizationId = null, teamId = null, role, label }) {
    const result = await db.query(`
        INSERT INTO users (
            organization_id, team_id, name, username, email,
            password_hash, role, status, must_change_password
        )
        VALUES ($1, $2, $3, $4, $5, 'TEST_ONLY_INVALID_HASH', $6, 'active', FALSE)
        RETURNING id
    `, [
        organizationId,
        teamId,
        `Permission ${label}`,
        `permission-${label}.${suffix.slice(0, 10)}`,
        `permission-${label}.${suffix}@example.invalid`,
        role
    ]);

    return result.rows[0].id;
}

async function insertLicense(
    db,
    organizationId,
    createdBy,
    { maxUsers, licenseState = 'active' }
) {
    const dates = licenseState === 'expired'
        ? ["NOW() - INTERVAL '365 days'", "NOW() - INTERVAL '1 day'"]
        : ["NOW() - INTERVAL '1 day'", "NOW() + INTERVAL '365 days'"];

    await db.query(`
        INSERT INTO organization_licenses (
            organization_id, starts_at, expires_at,
            max_users, created_by
        )
        VALUES ($1, ${dates[0]}, ${dates[1]}, $2, $3)
    `, [organizationId, maxUsers, createdBy]);
}

async function createFixtures() {
    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        fixtures.superAdminId = await insertUser(db, {
            role: 'super_admin',
            label: 'super-admin'
        });

        fixtures.organizationA = await insertOrganization(db, 'alpha');
        fixtures.organizationB = await insertOrganization(db, 'bravo');
        fixtures.organizationExpired = await insertOrganization(db, 'expired');
        fixtures.organizationFull = await insertOrganization(db, 'full');

        fixtures.teamA = await insertTeam(db, fixtures.organizationA, 'Alpha Team');
        fixtures.teamExpired = await insertTeam(db, fixtures.organizationExpired, 'Expired Team');
        fixtures.teamFull = await insertTeam(db, fixtures.organizationFull, 'Full Team');

        fixtures.administratorA = await insertUser(db, {
            organizationId: fixtures.organizationA,
            teamId: fixtures.teamA,
            role: 'administrator',
            label: 'administrator-alpha'
        });
        fixtures.clientA = await insertUser(db, {
            organizationId: fixtures.organizationA,
            teamId: fixtures.teamA,
            role: 'client',
            label: 'client-alpha'
        });
        fixtures.administratorExpired = await insertUser(db, {
            organizationId: fixtures.organizationExpired,
            teamId: fixtures.teamExpired,
            role: 'administrator',
            label: 'administrator-expired'
        });
        fixtures.administratorFull = await insertUser(db, {
            organizationId: fixtures.organizationFull,
            teamId: fixtures.teamFull,
            role: 'administrator',
            label: 'administrator-full'
        });
        await insertUser(db, {
            organizationId: fixtures.organizationFull,
            teamId: fixtures.teamFull,
            role: 'client',
            label: 'client-full'
        });

        await insertLicense(
            db, fixtures.organizationA, fixtures.superAdminId,
            { maxUsers: 20 }
        );
        await insertLicense(
            db, fixtures.organizationB, fixtures.superAdminId,
            { maxUsers: 20 }
        );
        await insertLicense(
            db, fixtures.organizationExpired, fixtures.superAdminId,
            { maxUsers: 20, licenseState: 'expired' }
        );
        await insertLicense(
            db, fixtures.organizationFull, fixtures.superAdminId,
            { maxUsers: 2 }
        );

        await db.query('COMMIT');
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

async function assertServiceDenies(message, actorId, organizationId, code) {
    await assert.rejects(
        createClient(actorId, organizationId, clientInput(message)),
        error => {
            assert.equal(error.code, code);
            return true;
        }
    );
    pass(message);
}

async function run() {
    assertIsolatedTestDatabase();
    const database = await pool.query('SELECT current_database() AS name');
    assert.equal(database.rows[0].name, process.env.DB_NAME);
    await createFixtures();

    await assertServiceDenies(
        'Super Admin service requests are denied',
        fixtures.superAdminId,
        fixtures.organizationA,
        'ACCESS_DENIED'
    );
    await assertServiceDenies(
        'Client service requests are denied',
        fixtures.clientA,
        fixtures.organizationA,
        'ACCESS_DENIED'
    );
    await assertServiceDenies(
        'Cross-organization administrator requests are denied',
        fixtures.administratorA,
        fixtures.organizationB,
        'ORGANIZATION_ACCESS_DENIED'
    );
    await assertServiceDenies(
        'Expired organization licenses still deny creation',
        fixtures.administratorExpired,
        fixtures.organizationExpired,
        'LICENSE_EXPIRED'
    );
    await assertServiceDenies(
        'Full organization capacity still denies creation',
        fixtures.administratorFull,
        fixtures.organizationFull,
        'USER_LIMIT_REACHED'
    );

    const result = await createClient(
        fixtures.administratorA,
        fixtures.organizationA,
        clientInput('successful-create')
    );

    assert.equal(result.user.role, 'client');
    assert.equal(result.user.organization_id, fixtures.organizationA);
    assert.equal(result.user.must_change_password, true);
    assert.equal(Object.hasOwn(result.user, 'password_hash'), false);

    const audit = await pool.query(`
        SELECT id
        FROM audit_logs
        WHERE organization_id = $1
          AND actor_id = $2
          AND action = 'client_created'
          AND resource_id = $3
          AND outcome = 'success'
    `, [
        fixtures.organizationA,
        fixtures.administratorA,
        result.user.id
    ]);

    assert.equal(audit.rowCount, 1);
    pass('Organization Administrator creation preserves client defaults and audit logging');

    console.log(`\nClient creation permission integration tests: ${passed} passed`);
}

try {
    await run();
} catch (error) {
    console.error('\nTEST FAILED:', error.message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
