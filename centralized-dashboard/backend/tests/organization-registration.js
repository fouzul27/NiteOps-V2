import assert from 'node:assert/strict';
import { registerOrganizationSchema } from '../src/validators/organization.validator.js';

const validData = {
    name: 'Test Organization',
    email: 'contact@example.com',
    phone: '+91 9876543210',

    administrator: {
        name: 'Test Administrator',
        username: 'testadmin',
        email: 'admin@example.com',
        password: 'TestPassword123!'
    },

    license: {
        startsAt: new Date().toISOString(),
        expiresAt: new Date(
            Date.now() + 365 * 24 * 60 * 60 * 1000
        ).toISOString(),
        maxUsers: 100
    }
};

let passed = 0;
let failed = 0;

function test(name, modify, expected = false) {
    const data = structuredClone(validData);

    modify(data);

    try {
        const result = registerOrganizationSchema.safeParse(data);

        assert.equal(result.success, expected);

        console.log(`PASS: ${name}`);
        passed++;
    } catch (error) {
        console.error(`FAIL: ${name}`);
        console.error(error.message);
        failed++;
    }
}

test('Valid organization registration', () => {}, true);

test('Empty organization name rejected', data => {
    data.name = '';
});

test('Invalid organization email rejected', data => {
    data.email = 'invalid-email';
});

test('Invalid phone number rejected', data => {
    data.phone = 'invalid-phone';
});

test('Optional phone accepted', data => {
    delete data.phone;
}, true);

test('Missing Administrator rejected', data => {
    delete data.administrator;
});

test('Invalid Administrator username rejected', data => {
    data.administrator.username = 'admin@123';
});

test('Invalid Administrator email rejected', data => {
    data.administrator.email = 'invalid';
});

test('Short Administrator password rejected', data => {
    data.administrator.password = 'short';
});

test('Oversized password rejected', data => {
    data.administrator.password = 'a'.repeat(73);
});

test('Oversized UTF-8 password rejected', data => {
    data.administrator.password = 'é'.repeat(40);
});

test('Missing license rejected', data => {
    delete data.license;
});

test('Invalid license timestamp rejected', data => {
    data.license.startsAt = 'invalid-date';
});

test('Expiry before start rejected', data => {
    data.license.expiresAt = new Date(
        Date.now() - 86400000
    ).toISOString();
});

test('Already expired license rejected', data => {
    data.license.startsAt = new Date(
        Date.now() - 172800000
    ).toISOString();

    data.license.expiresAt = new Date(
        Date.now() - 86400000
    ).toISOString();
});

test('Zero maximum users rejected', data => {
    data.license.maxUsers = 0;
});

test('Negative maximum users rejected', data => {
    data.license.maxUsers = -10;
});

test('Optional maximum users accepted', data => {
    delete data.license.maxUsers;
}, true);

test('Unauthorized role injection rejected', data => {
    data.administrator.role = 'super_admin';
});

test('Unauthorized organization ID rejected', data => {
    data.organizationId = 'unauthorized-id';
});

console.log(
    `\nOrganization validation tests: ${passed}/${passed + failed} passed`
);

process.exitCode = failed > 0 ? 1 : 0;