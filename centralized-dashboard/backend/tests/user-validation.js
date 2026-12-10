import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import {
    createClientSchema,
    resetUserPasswordSchema,
    updateUserSchema,
    updateUserStatusSchema,
    userIdSchema,
    userListSchema,
    userOrganizationSchema
} from '../src/validators/user.validator.js';

let passed = 0;
let failed = 0;

function test(name, callback) {
    try {
        callback();
        passed++;
        console.log(`PASS: ${name}`);
    } catch (error) {
        failed++;
        console.error(`FAIL: ${name}`);
        console.error(error.message);
    }
}

function valid(schema, input) {
    const result = schema.safeParse(input);
    assert.equal(result.success, true);
    return result.data;
}

function invalid(schema, input) {
    assert.equal(schema.safeParse(input).success, false);
}

const client = {
    name: 'Test Client',
    username: 'test.client',
    email: 'client@example.test',
    password: 'Temporary-Test-Password123!'
};

// CLIENT CREATION

test('Valid client registration', () => {
    valid(createClientSchema, client);
});

test('Username normalization', () => {
    const data = valid(createClientSchema, {
        ...client,
        username: ' TEST.Client '
    });

    assert.equal(data.username, 'test.client');
});

test('Email normalization', () => {
    const data = valid(createClientSchema, {
        ...client,
        email: ' CLIENT@EXAMPLE.TEST '
    });

    assert.equal(data.email, 'client@example.test');
});

test('Empty name rejected', () => {
    invalid(createClientSchema, {...client, name: ''});
});

test('Oversized name rejected', () => {
    invalid(createClientSchema, {
        ...client, name: 'a'.repeat(151)
    });
});

test('Short username rejected', () => {
    invalid(createClientSchema, {...client, username: 'ab'});
});

test('Invalid username characters rejected', () => {
    invalid(createClientSchema, {
        ...client, username: 'test@client'
    });
});

test('Invalid email rejected', () => {
    invalid(createClientSchema, {
        ...client, email: 'invalid-email'
    });
});

test('Short password rejected', () => {
    invalid(createClientSchema, {
        ...client, password: 'short'
    });
});

test('Oversized password rejected', () => {
    invalid(createClientSchema, {
        ...client, password: 'a'.repeat(73)
    });
});

test('Oversized UTF-8 password rejected', () => {
    invalid(createClientSchema, {
        ...client, password: '\u00e9'.repeat(37)
    });
});

test('Super Admin role injection rejected', () => {
    invalid(createClientSchema, {
        ...client, role: 'super_admin'
    });
});

test('Administrator role injection rejected', () => {
    invalid(createClientSchema, {
        ...client, role: 'administrator'
    });
});

test('Organization injection rejected', () => {
    invalid(createClientSchema, {
        ...client, organizationId: randomUUID()
    });
});

test('Account status injection rejected', () => {
    invalid(createClientSchema, {
        ...client, status: 'active'
    });
});

test('Password hash injection rejected', () => {
    invalid(createClientSchema, {
        ...client, password_hash: 'injected'
    });
});

test('Password change bypass rejected', () => {
    invalid(createClientSchema, {
        ...client, mustChangePassword: false
    });
});

// USER IDENTIFIERS

test('Valid user ID', () => {
    valid(userIdSchema, {id: randomUUID()});
});

test('Invalid user ID rejected', () => {
    invalid(userIdSchema, {id: 'invalid'});
});

test('Valid organization ID', () => {
    valid(userOrganizationSchema, {
        organizationId: randomUUID()
    });
});

test('Invalid organization ID rejected', () => {
    invalid(userOrganizationSchema, {
        organizationId: 'invalid'
    });
});

// USER LISTING

test('Default user listing parameters', () => {
    const data = valid(userListSchema, {});

    assert.equal(data.page, 1);
    assert.equal(data.limit, 20);
    assert.equal(data.role, 'all');
    assert.equal(data.status, 'all');
    assert.equal(data.sortBy, 'createdAt');
    assert.equal(data.sortOrder, 'desc');
});

test('Valid pagination and filters', () => {
    const data = valid(userListSchema, {
        page: '2',
        limit: '50',
        role: 'client',
        status: 'active'
    });

    assert.equal(data.page, 2);
    assert.equal(data.limit, 50);
});

test('Invalid page rejected', () => {
    invalid(userListSchema, {page: 0});
});

test('Excessive page size rejected', () => {
    invalid(userListSchema, {limit: 101});
});

test('Invalid role filter rejected', () => {
    invalid(userListSchema, {role: 'owner'});
});

test('Invalid status filter rejected', () => {
    invalid(userListSchema, {status: 'deleted'});
});

test('Invalid sorting field rejected', () => {
    invalid(userListSchema, {sortBy: 'password_hash'});
});

test('SQL injection through sorting rejected', () => {
    invalid(userListSchema, {
        sortBy: 'name; DROP TABLE users'
    });
});

test('Invalid sorting direction rejected', () => {
    invalid(userListSchema, {sortOrder: 'invalid'});
});

test('Oversized search rejected', () => {
    invalid(userListSchema, {search: 'a'.repeat(151)});
});

// PROFILE UPDATES

test('Valid profile update', () => {
    valid(updateUserSchema, {name: 'Updated Client'});
});

test('Empty profile update rejected', () => {
    invalid(updateUserSchema, {});
});

test('Role modification rejected', () => {
    invalid(updateUserSchema, {role: 'super_admin'});
});

test('Organization modification rejected', () => {
    invalid(updateUserSchema, {
        organizationId: randomUUID()
    });
});

test('Password modification through profile rejected', () => {
    invalid(updateUserSchema, {
        password: 'UnauthorizedPassword123!'
    });
});

test('Status modification through profile rejected', () => {
    invalid(updateUserSchema, {status: 'active'});
});

// ACCOUNT STATUS

test('Valid account deactivation', () => {
    valid(updateUserStatusSchema, {
        status: 'inactive',
        reason: 'Account no longer required'
    });
});

test('Valid account reactivation', () => {
    valid(updateUserStatusSchema, {
        status: 'active',
        reason: 'Account access restored'
    });
});

test('Valid account suspension', () => {
    valid(updateUserStatusSchema, {
        status: 'suspended',
        reason: 'Security investigation'
    });
});

test('Invalid account status rejected', () => {
    invalid(updateUserStatusSchema, {
        status: 'deleted',
        reason: 'Invalid operation'
    });
});

test('Missing status change reason rejected', () => {
    invalid(updateUserStatusSchema, {status: 'inactive'});
});

test('Empty status change reason rejected', () => {
    invalid(updateUserStatusSchema, {
        status: 'inactive',
        reason: ' '
    });
});

// PASSWORD RESET

test('Valid password reset', () => {
    valid(resetUserPasswordSchema, {
        password: 'NewTemporaryPassword123!',
        reason: 'Requested password reset'
    });
});

test('Weak short reset password rejected', () => {
    invalid(resetUserPasswordSchema, {
        password: '123456',
        reason: 'Password reset'
    });
});

test('Missing password reset reason rejected', () => {
    invalid(resetUserPasswordSchema, {
        password: 'NewTemporaryPassword123!'
    });
});

test('Password reset bypass injection rejected', () => {
    invalid(resetUserPasswordSchema, {
        password: 'NewTemporaryPassword123!',
        reason: 'Password reset',
        mustChangePassword: false
    });
});

console.log('\n================================');
console.log(`Total: ${passed}/${passed + failed} passed`);
console.log('================================');

if (failed > 0 || passed !== 47) {
    process.exitCode = 1;
}
