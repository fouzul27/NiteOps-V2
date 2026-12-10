import assert from 'node:assert/strict';
import fs from 'node:fs';

export const ISOLATED_TEST_DB_PATTERN =
    /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const FORBIDDEN_DB_PATTERN = /(?:demo|prod|production|staging|live)/i;

export function isVerifiedCiDatabase() {
    return (
        process.env.GITHUB_ACTIONS === 'true' &&
        process.env.CI === 'true' &&
        process.env.NODE_ENV === 'development' &&
        process.env.DB_NAME === 'niteops_v2' &&
        process.env.DB_HOST === 'localhost'
    );
}

export function isVerifiedIsolatedTestDatabase() {
    return (
        process.env.NODE_ENV === 'test' &&
        ISOLATED_TEST_DB_PATTERN.test(process.env.DB_NAME || '') &&
        LOCAL_HOSTS.has(process.env.DB_HOST || '')
    );
}

export function assertTestDatabaseEnvironment(
    message = 'Integration tests require a dedicated local test database (NODE_ENV=test, DB_NAME=niteops_..._test_<32 hex>)'
) {
    const dbName = process.env.DB_NAME || '';

    if (
        process.env.NODE_ENV === 'production' ||
        process.env.DB_SSL === 'true' ||
        FORBIDDEN_DB_PATTERN.test(dbName) ||
        !LOCAL_HOSTS.has(process.env.DB_HOST || '') ||
        (!isVerifiedIsolatedTestDatabase() && !isVerifiedCiDatabase())
    ) {
        throw new Error(message);
    }
}

export async function assertTestCleanupAllowed(db) {
    assertTestDatabaseEnvironment(
        'Test cleanup is restricted to explicitly verified test databases'
    );

    const identity = (await db.query(`
        SELECT
            current_database() AS database,
            current_user AS username
    `)).rows[0];

    assert.equal(identity.database, process.env.DB_NAME);
    assert.equal(identity.username, 'niteops_runtime');
    assert.equal(FORBIDDEN_DB_PATTERN.test(identity.database), false);

    if (!isVerifiedCiDatabase()) {
        assert.match(identity.database, ISOLATED_TEST_DB_PATTERN);
    }
}

export async function verifyTestDatabaseConnection(
    pool,
    { requireZeroTickets = false } = {}
) {
    assertTestDatabaseEnvironment();

    const expectedMigrations = fs
        .readdirSync(new URL('../../database/migrations/', import.meta.url))
        .filter((name) => name.endsWith('.sql')).length;

    const result = await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS username,
            host(inet_server_addr()) AS address,
            (SELECT COUNT(*)::integer FROM tickets) AS tickets,
            (SELECT COUNT(*)::integer FROM schema_migrations) AS migrations
    `);

    const identity = result.rows[0];

    assert.equal(identity.database, process.env.DB_NAME);
    assert.equal(identity.username, 'niteops_runtime');
    assert.equal(FORBIDDEN_DB_PATTERN.test(identity.database), false);

    const localAddress = ['127.0.0.1', '::1'].includes(identity.address);
    const expectedCiAddress = process.env.NITEOPS_CI_POSTGRES_ADDRESS;
    const verifiedCiAddress =
        isVerifiedCiDatabase() &&
        typeof expectedCiAddress === 'string' &&
        expectedCiAddress.length > 0 &&
        identity.address === expectedCiAddress;

    assert.ok(
        localAddress || verifiedCiAddress,
        'Database server address failed safety verification'
    );

    assert.equal(identity.migrations, expectedMigrations);

    if (requireZeroTickets) {
        assert.equal(identity.tickets, 0);
    }

    return identity;
}

