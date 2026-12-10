import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pool from '../src/config/database.js';
import { registerOrganization } from '../src/services/organization.service.js';
import { verifyPassword } from '../src/utils/password.js';

const suffix = randomUUID().replace(/-/g, '');

const testData = {
    name: `TEST Organization ${suffix}`,
    email: `org-${suffix}@example.com`,
    phone: '+91 9876543210',

    administrator: {
        name: 'Test Administrator',
        username: `test-${suffix}`,
        email: `admin-${suffix}@example.com`,
        password: 'TestPassword123!'
    },

    license: {
        startsAt: new Date().toISOString(),
        expiresAt: new Date(
            Date.now() + 365 * 86400000
        ).toISOString(),
        maxUsers: 100
    }
};

let passed = 0;

function pass(message) {
    passed++;
    console.log(`PASS: ${message}`);
}

async function run() {
    // Restrict testing to an isolated local test or development database
    const database = await pool.query(
        'SELECT current_database() AS name'
    );

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    if (
        !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '') ||
        (
            !(process.env.NODE_ENV === 'development' && database.rows[0].name === 'niteops_v2') &&
            !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(database.rows[0].name))
        )
    ) {
        throw new Error('Tests require an isolated local test or development database');
    }

    const actor = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(actor.rowCount, 1);

    const actorId = actor.rows[0].id;

    // Test 1: Successful registration
    const result = await registerOrganization(
        testData,
        actorId
    );

    assert.ok(result.organization.id);
    pass('Organization registration successful');

    // Test 2: Organization status
    assert.equal(result.organization.status, 'active');
    pass('Organization status is active');

    // Test 3: Administrator role
    assert.equal(
        result.administrator.role,
        'administrator'
    );

    pass('Administrator role assigned correctly');

    // Test 4: Organization relationship
    assert.equal(
        result.administrator.organization_id,
        result.organization.id
    );

    pass('Administrator linked to correct organization');

    // Test 5: Single Administrator
    const administrators = await pool.query(`
        SELECT id FROM users
        WHERE organization_id = $1
          AND role = 'administrator'
    `, [result.organization.id]);

    assert.equal(administrators.rowCount, 1);
    pass('Exactly one Administrator created');

    // Test 6: Password hashing
    const account = await pool.query(`
        SELECT password_hash, must_change_password
        FROM users WHERE id = $1
    `, [result.administrator.id]);

    assert.notEqual(
        account.rows[0].password_hash,
        testData.administrator.password
    );

    assert.equal(
        await verifyPassword(
            testData.administrator.password,
            account.rows[0].password_hash
        ),
        true
    );

    pass('Administrator password securely hashed');

    // Test 7: Mandatory password change
    assert.equal(
        account.rows[0].must_change_password,
        true
    );

    pass('Mandatory password change enabled');

    // Test 8: No password hash in response
    assert.equal(
        'password_hash' in result.administrator,
        false
    );

    pass('Password hash excluded from response');

    // Test 9: License creation
    assert.equal(
        result.license.organization_id,
        result.organization.id
    );

    assert.equal(result.license.max_users, 100);
    pass('Organization license created correctly');

    // Test 10: License status
    const license = await pool.query(`
        SELECT license_status AS status
        FROM organization_license_status
        WHERE organization_id = $1
    `, [result.organization.id]);

    assert.equal(license.rows[0].status, 'active');
    pass('Organization license is active');

    // Test 11: License history
    const history = await pool.query(`
        SELECT id FROM license_history
        WHERE license_id = $1
          AND action = 'created'
    `, [result.license.id]);

    assert.equal(history.rowCount, 1);
    pass('License creation history recorded');

    // Test 12: Audit logging
    const audit = await pool.query(`
        SELECT id FROM audit_logs
        WHERE organization_id = $1
          AND action = 'organization_registered'
          AND outcome = 'success'
    `, [result.organization.id]);

    assert.equal(audit.rowCount, 1);
    pass('Registration audit log recorded');

    // Test 13: Duplicate account rejection
    const duplicate = structuredClone(testData);
    duplicate.name = `TEST Duplicate ${suffix}`;

    await assert.rejects(
        () => registerOrganization(duplicate, actorId),
        error => error.status === 409
    );

    pass('Duplicate Administrator rejected');

    // Test 14: Transaction rollback
    const rollback = await pool.query(`
        SELECT id FROM organizations
        WHERE name = $1
    `, [duplicate.name]);

    assert.equal(rollback.rowCount, 0);
    pass('Failed registration rolled back completely');

    // Test 15: Unauthorized Administrator
    const unauthorized = structuredClone(testData);
    unauthorized.name = `TEST Unauthorized ${suffix}`;

    await assert.rejects(
        () => registerOrganization(
            unauthorized,
            result.administrator.id
        ),
        error => error.status === 403
    );

    pass('Unauthorized organization registration rejected');

    console.log('\nTest organization ID:', result.organization.id);
    console.log('Test organization code:', result.organization.code);

    console.log(
        `\nOrganization integration tests: ${passed}/15 passed`
    );
}

try {
    await run();
} catch (error) {
    console.error('Integration test failed:', error.message);
    console.log(`Tests passed before failure: ${passed}/15`);
    process.exitCode = 1;
} finally {
    await pool.end();
}
