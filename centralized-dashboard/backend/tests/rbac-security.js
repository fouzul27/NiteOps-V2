
import assert from 'node:assert/strict';

import {
    authorizeRoles
} from '../src/middleware/role.middleware.js';

import {
    requireOrganizationAccess
} from '../src/middleware/organization.middleware.js';

let passed = 0;

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

const superAdmin = {
    role: 'super_admin',
    organizationId: null
};

const administrator = {
    role: 'administrator',
    organizationId: ORG_A
};

const client = {
    role: 'client',
    organizationId: ORG_A
};

function execute(middleware, user, params = {}) {
    const result = {
        status: 200,
        allowed: false,
        body: null
    };

    const req = { user, params };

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

    middleware(req, res, () => {
        result.allowed = true;
    });

    return result;
}

function test(name, callback) {
    callback();
    passed++;
    console.log(`PASS: ${name}`);
}

// Role-based authorization

test('Super Admin can access platform administration', () => {
    const result = execute(
        authorizeRoles('super_admin'),
        superAdmin
    );
    assert.equal(result.allowed, true);
});

test('Administrator cannot access platform administration', () => {
    const result = execute(
        authorizeRoles('super_admin'),
        administrator
    );
    assert.equal(result.status, 403);
    assert.equal(result.allowed, false);
});

test('Client cannot access platform administration', () => {
    const result = execute(
        authorizeRoles('super_admin'),
        client
    );
    assert.equal(result.status, 403);
    assert.equal(result.allowed, false);
});

test('Administrator can access organization management', () => {
    const result = execute(
        authorizeRoles('super_admin', 'administrator'),
        administrator
    );
    assert.equal(result.allowed, true);
});

test('Client cannot access organization management', () => {
    const result = execute(
        authorizeRoles('super_admin', 'administrator'),
        client
    );
    assert.equal(result.status, 403);
    assert.equal(result.allowed, false);
});

test('Administrator can create client accounts', () => {
    const result = execute(
        authorizeRoles('administrator'),
        administrator
    );
    assert.equal(result.allowed, true);
});

test('Super Admin is forbidden from creating client accounts', () => {
    const result = execute(
        authorizeRoles('administrator'),
        superAdmin
    );
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'ACCESS_DENIED');
    assert.equal(result.allowed, false);
});

test('Client is forbidden from creating client accounts', () => {
    const result = execute(
        authorizeRoles('administrator'),
        client
    );
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'ACCESS_DENIED');
    assert.equal(result.allowed, false);
});

test('Organization Administrator can perform staff ticket actions', () => {
    const result = execute(
        authorizeRoles('administrator'),
        administrator
    );
    assert.equal(result.allowed, true);
});

test('Super Admin is read-only for staff ticket actions', () => {
    const result = execute(
        authorizeRoles('administrator'),
        superAdmin
    );
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'ACCESS_DENIED');
    assert.equal(result.allowed, false);
});

test('Clients and administrators can use public ticket actions', () => {
    for (const user of [administrator, client]) {
        const result = execute(
            authorizeRoles('administrator', 'client'),
            user
        );
        assert.equal(result.allowed, true);
    }
});

test('Super Admin is forbidden from public ticket actions', () => {
    const result = execute(
        authorizeRoles('administrator', 'client'),
        superAdmin
    );
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'ACCESS_DENIED');
    assert.equal(result.allowed, false);
});

test('Only Organization Administrators can create internal notes', () => {
    for (const user of [superAdmin, client]) {
        const result = execute(
            authorizeRoles('administrator'),
            user
        );
        assert.equal(result.status, 403);
        assert.equal(result.body.code, 'ACCESS_DENIED');
        assert.equal(result.allowed, false);
    }
});

test('Unauthenticated user is rejected', () => {
    const result = execute(
        authorizeRoles('super_admin'),
        undefined
    );
    assert.equal(result.status, 401);
    assert.equal(result.allowed, false);
});

test('Invalid role configuration is rejected', () => {
    assert.throws(() => authorizeRoles('unknown_role'));
});

test('Empty role configuration is rejected', () => {
    assert.throws(() => authorizeRoles());
});

// Organization access authorization

test('Super Admin can access any organization scope', () => {
    const result = execute(
        requireOrganizationAccess,
        superAdmin,
        { organizationId: ORG_B }
    );
    assert.equal(result.allowed, true);
});

test('Administrator can access own organization scope', () => {
    const result = execute(
        requireOrganizationAccess,
        administrator,
        { organizationId: ORG_A }
    );
    assert.equal(result.allowed, true);
});

test('Administrator cannot access another organization', () => {
    const result = execute(
        requireOrganizationAccess,
        administrator,
        { organizationId: ORG_B }
    );
    assert.equal(result.status, 403);
    assert.equal(result.allowed, false);
});

test('Client passes own organization scope check', () => {
    const result = execute(
        requireOrganizationAccess,
        client,
        { organizationId: ORG_A }
    );
    assert.equal(result.allowed, true);
});

test('Client cannot access another organization', () => {
    const result = execute(
        requireOrganizationAccess,
        client,
        { organizationId: ORG_B }
    );
    assert.equal(result.status, 403);
    assert.equal(result.allowed, false);
});

test('Missing organization ID is rejected', () => {
    const result = execute(
        requireOrganizationAccess,
        administrator
    );
    assert.equal(result.status, 400);
    assert.equal(result.allowed, false);
});

test('Unauthenticated organization access is rejected', () => {
    const result = execute(
        requireOrganizationAccess,
        undefined,
        { organizationId: ORG_A }
    );
    assert.equal(result.status, 401);
    assert.equal(result.allowed, false);
});

console.log(`\nRBAC security tests: ${passed} passed`);
