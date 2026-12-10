import assert from 'node:assert/strict';

import {
    licenseOrganizationIdSchema,
    renewLicenseSchema,
    suspendLicenseSchema,
    reactivateLicenseSchema,
    updateLicenseLimitSchema,
    licenseHistorySchema
} from '../src/validators/license.validator.js';

const futureDate = new Date(
    Date.now() + 365 * 86400000
).toISOString();

const pastDate = new Date(
    Date.now() - 86400000
).toISOString();

const reason = 'Approved license modification';

const tests = [

    // Organization ID validation
    ['Valid organization ID',
        licenseOrganizationIdSchema,
        {
            organizationId:
                'c10f5aed-513b-47ea-9f36-5c88fb1f1c02'
        }, true],

    ['Invalid organization ID',
        licenseOrganizationIdSchema,
        { organizationId: 'invalid' }, false],

    ['Missing organization ID',
        licenseOrganizationIdSchema,
        {}, false],

    // Renewal validation
    ['Valid renewal',
        renewLicenseSchema,
        { expiresAt: futureDate, reason }, true],

    ['Past expiry date',
        renewLicenseSchema,
        { expiresAt: pastDate, reason }, false],

    ['Invalid expiry date',
        renewLicenseSchema,
        { expiresAt: 'invalid', reason }, false],

    ['Missing renewal reason',
        renewLicenseSchema,
        { expiresAt: futureDate }, false],

    ['Short renewal reason',
        renewLicenseSchema,
        { expiresAt: futureDate, reason: 'a' }, false],

    ['Unauthorized renewal field',
        renewLicenseSchema,
        {
            expiresAt: futureDate,
            reason,
            isSuspended: false
        }, false],

    // Suspension validation
    ['Valid suspension',
        suspendLicenseSchema,
        { reason }, true],

    ['Missing suspension reason',
        suspendLicenseSchema,
        {}, false],

    ['Empty suspension reason',
        suspendLicenseSchema,
        { reason: '   ' }, false],

    // Reactivation validation
    ['Valid reactivation',
        reactivateLicenseSchema,
        { reason }, true],

    ['Missing reactivation reason',
        reactivateLicenseSchema,
        {}, false],

    ['Unauthorized reactivation field',
        reactivateLicenseSchema,
        { reason, role: 'super_admin' }, false],

    // Maximum user limit
    ['Valid user limit',
        updateLicenseLimitSchema,
        { maxUsers: 100, reason }, true],

    ['Unlimited users',
        updateLicenseLimitSchema,
        { maxUsers: null, reason }, true],

    ['Zero user limit',
        updateLicenseLimitSchema,
        { maxUsers: 0, reason }, false],

    ['Negative user limit',
        updateLicenseLimitSchema,
        { maxUsers: -10, reason }, false],

    ['Fractional user limit',
        updateLicenseLimitSchema,
        { maxUsers: 10.5, reason }, false],

    ['Excessive user limit',
        updateLicenseLimitSchema,
        { maxUsers: 2147483648, reason }, false],

    ['Missing user limit',
        updateLicenseLimitSchema,
        { reason }, false],

    ['String user limit',
        updateLicenseLimitSchema,
        { maxUsers: '100', reason }, false],

    // History validation
    ['Default history parameters',
        licenseHistorySchema,
        {}, true],

    ['Valid history pagination',
        licenseHistorySchema,
        { page: '2', limit: '20' }, true],

    ['Valid history action',
        licenseHistorySchema,
        { action: 'renewed' }, true],

    ['Invalid history action',
        licenseHistorySchema,
        { action: 'deleted' }, false],

    ['Invalid page',
        licenseHistorySchema,
        { page: 0 }, false],

    ['Excessive page size',
        licenseHistorySchema,
        { limit: 500 }, false],

    ['Unauthorized history parameter',
        licenseHistorySchema,
        { password_hash: true }, false]
];

let passed = 0;

for (const [name, schema, input, expected] of tests) {
    try {
        const result = schema.safeParse(input);

        assert.equal(result.success, expected);

        passed++;

        console.log(`PASS: ${name}`);

    } catch (error) {
        console.error(`FAIL: ${name}`);
        console.error(error.message);
    }
}

console.log('\n================================');
console.log(`Total: ${passed}/${tests.length} passed`);
console.log('================================');

if (passed !== tests.length) {
    process.exitCode = 1;
}