
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';

import {
    requireLicense
} from '../src/middleware/license.middleware.js';

let passed = 0;

const organizationId =
    '11111111-1111-4111-8111-111111111111';

const administrator = {
    role: 'administrator',
    organizationId
};

const client = {
    role: 'client',
    organizationId
};

const superAdmin = {
    role: 'super_admin',
    organizationId: null
};

const originalQuery = pool.query;

async function execute(access, user, licenseStatus) {
    const result = {
        status: 200,
        allowed: false,
        body: null
    };

    pool.query = async (sql, params) => {
        assert.equal(params[0], organizationId);

        if (licenseStatus === null) {
            return {
                rowCount: 0,
                rows: []
            };
        }

        return {
            rowCount: 1,
            rows: [{
                organization_id: organizationId,
                status: licenseStatus,
                starts_at: new Date(),
                expires_at: new Date(),
                remaining_days: 0,
                max_users: 150
            }]
        };
    };

    const req = { user };

    const res = {
        status(code) {
            result.status = code;
            return this;
        },
        json(body) {
            result.body = body;
            return this;
        }
    };

    await requireLicense(access)(req, res, error => {
        if (error) throw error;
        result.allowed = true;
    });

    result.license = req.license;

    return result;
}

async function test(name, callback) {
    await callback();
    passed++;
    console.log(`PASS: ${name}`);
}

try {
    await test('Active license permits read access', async () => {
        const r = await execute('read', administrator, 'active');
        assert.equal(r.allowed, true);
    });

    await test('Active license permits write access', async () => {
        const r = await execute('write', administrator, 'active');
        assert.equal(r.allowed, true);
    });

    await test('Expiring license permits read access', async () => {
        const r = await execute('read', administrator, 'expiring_soon');
        assert.equal(r.allowed, true);
    });

    await test('Expiring license permits write access', async () => {
        const r = await execute('write', administrator, 'expiring_soon');
        assert.equal(r.allowed, true);
    });

    await test('Expired license permits read access', async () => {
        const r = await execute('read', administrator, 'expired');
        assert.equal(r.allowed, true);
        assert.equal(r.license.readOnly, true);
    });

    await test('Expired license blocks administrator writes', async () => {
        const r = await execute('write', administrator, 'expired');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
        assert.equal(r.body.code, 'LICENSE_EXPIRED');
    });

    await test('Expired license blocks client writes', async () => {
        const r = await execute('write', client, 'expired');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Suspended license blocks read access', async () => {
        const r = await execute('read', administrator, 'suspended');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Suspended license blocks write access', async () => {
        const r = await execute('write', administrator, 'suspended');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Scheduled license blocks access', async () => {
        const r = await execute('read', administrator, 'scheduled');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Missing license blocks access', async () => {
        const r = await execute('read', administrator, null);
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
        assert.equal(r.body.code, 'LICENSE_NOT_FOUND');
    });

    await test('Super Admin retains platform access', async () => {
        const r = await execute('write', superAdmin, 'expired');
        assert.equal(r.allowed, true);
    });

    await test('Unauthenticated request is rejected', async () => {
        const r = await execute('read', undefined, null);
        assert.equal(r.status, 401);
        assert.equal(r.allowed, false);
    });

    await test('Missing organization is rejected', async () => {
        const r = await execute('read', {
            role: 'administrator',
            organizationId: null
        }, null);

        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Unknown license status is rejected', async () => {
        const r = await execute('read', administrator, 'unknown');
        assert.equal(r.status, 403);
        assert.equal(r.allowed, false);
    });

    await test('Invalid access configuration is rejected', async () => {
        assert.throws(() => requireLicense('delete'));
    });

    console.log(
        `\nLicense security tests: ${passed}/16 passed`
    );

} finally {
    pool.query = originalQuery;
    await pool.end();
}
