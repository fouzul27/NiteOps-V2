import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';

import pool from '../src/config/database.js';
import {
    getLicenseDetails,
    renewLicense,
    suspendLicense,
    reactivateLicense
} from '../src/services/license.service.js';

import {
    registerOrganization
} from '../src/services/organization.service.js';

let organizationId = null;
let licenseId = null;
let administratorId = null;
let passed = 0;

function pass(name) {
    passed++;
    console.log(`PASS: ${name}`);
}

try {
    // Prevent accidental execution against production
    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    assert.ok(
        ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '')
    );

    const database = await pool.query(
        'SELECT current_database() AS name'
    );

    assert.ok(
        (process.env.NODE_ENV === 'development' && database.rows[0].name === 'niteops_v2') ||
        (process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(database.rows[0].name))
    );

    // Find the existing Super Admin
    const actor = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(actor.rowCount, 1);

    const actorId = actor.rows[0].id;
    const suffix = randomUUID().replace(/-/g, '');

    const startsAt = new Date(
        Date.now() - 86400000
    ).toISOString();

    const expiresAt = new Date(
        Date.now() + 30 * 86400000
    ).toISOString();

    // Create an isolated test organization
    const registered = await registerOrganization(
        {
            name: `License Integration Test ${suffix}`,
            email: `license-${suffix}@example.com`,

            administrator: {
                name: 'License Test Administrator',
                username: `license-${suffix}`,
                email: `admin-${suffix}@example.com`,
                password: `Test-${randomUUID()}`
            },

            license: {
                startsAt,
                expiresAt,
                maxUsers: 100
            }
        },
        actorId
    );

    organizationId = registered.organization.id;
    administratorId = registered.administrator.id;

    const original = await getLicenseDetails(
        organizationId
    );

    licenseId = original.license_id;

    assert.equal(original.license_status, 'active');
    pass('Temporary organization and license created');

    const newExpiry = new Date(
        Date.now() + 365 * 86400000
    ).toISOString();

    // Test successful renewal
    const renewed = await renewLicense(
        organizationId,
        {
            expiresAt: newExpiry,
            reason: 'Automated license renewal test'
        },
        actorId
    );

    assert.equal(renewed.renewed, true);
    pass('License renewal successful');

    const current = await getLicenseDetails(
        organizationId
    );

    assert.equal(
        new Date(current.expires_at).toISOString(),
        newExpiry
    );

    pass('New expiry persisted in PostgreSQL');

    assert.equal(
        current.license_code,
        original.license_code
    );

    pass('Original license code preserved');

    assert.equal(
        new Date(current.starts_at).getTime(),
        new Date(original.starts_at).getTime()
    );

    pass('Original start date preserved');

    assert.equal(current.max_users, original.max_users);
    pass('Maximum user limit preserved');

    assert.equal(
        current.is_suspended,
        original.is_suspended
    );

    pass('Suspension status preserved');

    assert.equal(current.access.canWrite, true);
    pass('Renewed license permits write access');

    // Verify license history
    const history = await pool.query(
        `
        SELECT *
        FROM license_history
        WHERE license_id = $1
          AND action = 'renewed'
        `,
        [licenseId]
    );

    assert.equal(history.rowCount, 1);

    assert.equal(
        history.rows[0].performed_by,
        actorId
    );

    pass('License renewal history recorded');

    // Verify audit logging
    const audit = await pool.query(
        `
        SELECT id
        FROM audit_logs
        WHERE organization_id = $1
          AND action = 'license_renewed'
          AND outcome = 'success'
        `,
        [organizationId]
    );

    assert.equal(audit.rowCount, 1);
    pass('License renewal audit recorded');

    // Reject identical expiry
    await assert.rejects(
        () => renewLicense(
            organizationId,
            {
                expiresAt: newExpiry,
                reason: 'Duplicate renewal test'
            },
            actorId
        ),
        { code: 'INVALID_LICENSE_EXPIRY' }
    );

    pass('Identical expiry rejected');

    // Reject shorter expiry
    await assert.rejects(
        () => renewLicense(
            organizationId,
            {
                expiresAt,
                reason: 'Shorter expiry test'
            },
            actorId
        ),
        { code: 'INVALID_LICENSE_EXPIRY' }
    );

    pass('Earlier expiry rejected');

    const laterExpiry = new Date(
        Date.now() + 730 * 86400000
    ).toISOString();

    // Ensure Administrator is not blocked only
    // because of the initial password-change flag
    await pool.query(
        `
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
          AND organization_id = $2
        `,
        [administratorId, organizationId]
    );

    // Reject unauthorized Administrator
    await assert.rejects(
        () => renewLicense(
            organizationId,
            {
                expiresAt: laterExpiry,
                reason: 'Unauthorized renewal test'
            },
            administratorId
        ),
        { code: 'ACCESS_DENIED' }
    );

    pass('Administrator renewal denied');

    // Reject missing organization
    await assert.rejects(
        () => renewLicense(
            randomUUID(),
            {
                expiresAt: laterExpiry,
                reason: 'Missing organization test'
            },
            actorId
        ),
        { code: 'LICENSE_NOT_FOUND' }
    );

    pass('Nonexistent license rejected');

    // Verify rejected requests caused no changes
    const finalLicense = await getLicenseDetails(
        organizationId
    );

    assert.equal(
        new Date(finalLicense.expires_at).toISOString(),
        newExpiry
    );

    pass('Rejected requests did not modify expiry');

    const finalHistory = await pool.query(
        `
        SELECT COUNT(*)::INTEGER AS total
        FROM license_history
        WHERE license_id = $1
          AND action = 'renewed'
        `,
        [licenseId]
    );

    assert.equal(finalHistory.rows[0].total, 1);

    pass('Rejected requests created no renewal history');
    // Create temporary session for revocation testing
    const sessionId = randomUUID();

    await pool.query(
        `
        INSERT INTO sessions (
            id,
            user_id,
            token_hash,
            expires_at
        )
        VALUES (
            $1, $2, $3,
            NOW() + INTERVAL '1 hour'
        )
        `,
        [
            sessionId,
            administratorId,
            randomBytes(32).toString('hex')
        ]
    );

    pass('Temporary session created');

    // Suspend license
    const suspended = await suspendLicense(
        organizationId,
        {
            reason: 'Automated suspension test'
        },
        actorId
    );

    assert.equal(suspended.changed, true);
    assert.equal(suspended.license.is_suspended, true);

    pass('License suspended successfully');

    const suspendedDetails = await getLicenseDetails(
        organizationId
    );

    assert.equal(
        suspendedDetails.license_status,
        'suspended'
    );

    pass('Suspended license status persisted');

    assert.equal(
        suspendedDetails.access.canRead,
        false
    );

    assert.equal(
        suspendedDetails.access.canWrite,
        false
    );

    pass('Suspended license access flags restricted');

    // Verify session revocation
    assert.ok(suspended.revokedSessions >= 1);

    const revokedSession = await pool.query(
        `
        SELECT revoked_at
        FROM sessions
        WHERE id = $1
        `,
        [sessionId]
    );

    assert.ok(revokedSession.rows[0].revoked_at);

    pass('Organization session revoked');

    // Duplicate suspension
    const duplicateSuspension = await suspendLicense(
        organizationId,
        {
            reason: 'Duplicate suspension test'
        },
        actorId
    );

    assert.equal(
        duplicateSuspension.changed,
        false
    );

    pass('Duplicate suspension makes no changes');

    // Unauthorized reactivation
    await assert.rejects(
        () => reactivateLicense(
            organizationId,
            {
                reason: 'Unauthorized reactivation test'
            },
            administratorId
        ),
        { code: 'ACCESS_DENIED' }
    );

    pass('Administrator reactivation denied');

    // Reactivate license
    const reactivated = await reactivateLicense(
        organizationId,
        {
            reason: 'Automated reactivation test'
        },
        actorId
    );

    assert.equal(reactivated.changed, true);

    assert.equal(
        reactivated.license.is_suspended,
        false
    );

    pass('License reactivated successfully');

    const reactivatedDetails = await getLicenseDetails(
        organizationId
    );

    assert.equal(
        reactivatedDetails.license_status,
        'active'
    );

    assert.equal(
        reactivatedDetails.access.canRead,
        true
    );

    assert.equal(
        reactivatedDetails.access.canWrite,
        true
    );

    pass('Valid license access flags restored');

    // Verify old sessions remain revoked
    const oldSession = await pool.query(
        `
        SELECT revoked_at
        FROM sessions
        WHERE id = $1
        `,
        [sessionId]
    );

    assert.ok(oldSession.rows[0].revoked_at);

    pass('Old session remains revoked');

    // Duplicate reactivation
    const duplicateReactivation =
        await reactivateLicense(
            organizationId,
            {
                reason: 'Duplicate reactivation test'
            },
            actorId
        );

    assert.equal(
        duplicateReactivation.changed,
        false
    );

    pass('Duplicate reactivation makes no changes');

    // Verify expiry preserved
    assert.equal(
        new Date(
            reactivatedDetails.expires_at
        ).toISOString(),
        newExpiry
    );

    pass('License expiry preserved');

    // Unauthorized suspension
    await assert.rejects(
        () => suspendLicense(
            organizationId,
            {
                reason: 'Unauthorized suspension test'
            },
            administratorId
        ),
        { code: 'ACCESS_DENIED' }
    );

    pass('Administrator suspension denied');

    // Verify license history
    const suspensionHistory = await pool.query(
        `
        SELECT action, COUNT(*)::INTEGER AS total
        FROM license_history
        WHERE license_id = $1
          AND action IN ('suspended', 'reactivated')
        GROUP BY action
        `,
        [licenseId]
    );

    assert.equal(suspensionHistory.rowCount, 2);

    for (const row of suspensionHistory.rows) {
        assert.equal(row.total, 1);
    }

    pass('Suspension and reactivation history verified');

    // Verify audit logs
    const suspensionAudit = await pool.query(
        `
        SELECT action, COUNT(*)::INTEGER AS total
        FROM audit_logs
        WHERE organization_id = $1
          AND action IN (
              'license_suspended',
              'license_reactivated'
          )
          AND outcome = 'success'
        GROUP BY action
        `,
        [organizationId]
    );

    assert.equal(suspensionAudit.rowCount, 2);

    for (const row of suspensionAudit.rows) {
        assert.equal(row.total, 1);
    }

    pass('Suspension and reactivation audit verified');

    // Verify final license state
    const finalState = await getLicenseDetails(
        organizationId
    );

    assert.equal(finalState.is_suspended, false);
    assert.equal(finalState.total_users, 1);
    assert.equal(finalState.max_users, 100);

    pass('Final license and user data preserved');

        const { updateLicenseLimit } = await import(
            '../src/services/license.service.js'
        );

        const increased = await updateLicenseLimit(
            organizationId,
            {
                maxUsers: 150,
                reason: 'Integration test capacity increase'
            },
            actorId
        );

        assert.equal(increased.changed, true);
        assert.equal(increased.license.max_users, 150);
        pass('User limit increased successfully');

        assert.equal(increased.totalUsers, 1);
        assert.equal(increased.availableUserSlots, 149);
        pass('Available user slots calculated correctly');

        const persistedLimit = await getLicenseDetails(
            organizationId
        );

        assert.equal(persistedLimit.max_users, 150);
        pass('Updated user limit persisted in PostgreSQL');

        const decreased = await updateLicenseLimit(
            organizationId,
            {
                maxUsers: 1,
                reason: 'Integration test capacity decrease'
            },
            actorId
        );

        assert.equal(decreased.license.max_users, 1);
        assert.equal(decreased.availableUserSlots, 0);
        pass('User limit decreased to existing account count');

        const unchanged = await updateLicenseLimit(
            organizationId,
            {
                maxUsers: 1,
                reason: 'Integration test unchanged limit'
            },
            actorId
        );

        assert.equal(unchanged.changed, false);
        pass('Duplicate user limit update makes no changes');

        const unlimited = await updateLicenseLimit(
            organizationId,
            {
                maxUsers: null,
                reason: 'Integration test unlimited capacity'
            },
            actorId
        );

        assert.equal(unlimited.license.max_users, null);
        assert.equal(unlimited.availableUserSlots, null);
        pass('Unlimited user capacity supported');

        await assert.rejects(
            () => updateLicenseLimit(
                organizationId,
                {
                    maxUsers: 0,
                    reason: 'Invalid zero capacity'
                },
                actorId
            )
        );

        pass('Zero user limit rejected');

        await assert.rejects(
            () => updateLicenseLimit(
                organizationId,
                {
                    maxUsers: -10,
                    reason: 'Invalid negative capacity'
                },
                actorId
            )
        );

        pass('Negative user limit rejected');

        await assert.rejects(
            () => updateLicenseLimit(
                organizationId,
                {
                    maxUsers: 200,
                    reason: 'Unauthorized capacity modification'
                },
                administratorId
            ),
            error => error.code === 'ACCESS_DENIED'
        );

        pass('Administrator user limit modification denied');

        const restored = await updateLicenseLimit(
            organizationId,
            {
                maxUsers: 100,
                reason: 'Restore original test capacity'
            },
            actorId
        );

        assert.equal(restored.license.max_users, 100);
        pass('Original user limit restored');

        const extraUserId = randomUUID();

        await pool.query(
            `INSERT INTO users (
                id,
                organization_id,
                team_id,
                name,
                username,
                email,
                password_hash,
                role,
                status
             )
             SELECT
                $1,
                organization_id,
                team_id,
                'Temporary Test Client',
                $2,
                $3,
                password_hash,
                'client',
                'inactive'
             FROM users
             WHERE id = $4`,
            [
                extraUserId,
                `limit-test-${extraUserId}`,
                `limit-test-${extraUserId}@example.com`,
                administratorId
            ]
        );

        pass('Additional test client created');

        await assert.rejects(
            () => updateLicenseLimit(
                organizationId,
                {
                    maxUsers: 1,
                    reason: 'Capacity below existing accounts'
                },
                actorId
            ),
            error => error.code === 'USER_LIMIT_TOO_LOW'
        );

        pass('Limit below existing account count rejected');

        const capacity = await getLicenseDetails(
            organizationId
        );

        assert.equal(capacity.max_users, 100);
        assert.equal(capacity.total_users, 2);
        assert.equal(capacity.available_user_slots, 98);

        pass('Rejected update preserved capacity and accounts');

        const modificationHistory = await pool.query(
            `SELECT COUNT(*)::INTEGER AS total
             FROM license_history
             WHERE license_id = $1
               AND action = 'modified'`,
            [licenseId]
        );

        assert.equal(
            modificationHistory.rows[0].total,
            4
        );

        pass('License modification history verified');

        const modificationAudit = await pool.query(
            `SELECT COUNT(*)::INTEGER AS total
             FROM audit_logs
             WHERE organization_id = $1
               AND action = 'license_user_limit_updated'
               AND outcome = 'success'`,
            [organizationId]
        );

        assert.equal(
            modificationAudit.rows[0].total,
            4
        );

        pass('License modification audit verified');

        await pool.query(
            `DELETE FROM users
             WHERE id = $1
               AND organization_id = $2`,
            [extraUserId, organizationId]
        );

        const finalCapacity = await getLicenseDetails(
            organizationId
        );

        assert.equal(finalCapacity.total_users, 1);
        assert.equal(finalCapacity.available_user_slots, 99);

        pass('Original account capacity restored');

        const { getLicenseHistory } = await import(
            '../src/services/license.service.js'
        );

        const fullHistory = await getLicenseHistory(
            organizationId
        );

        assert.equal(fullHistory.history.length, 8);
        assert.equal(fullHistory.pagination.total, 8);

        pass('Complete license history retrieved');

        assert.equal(
            fullHistory.organizationId,
            organizationId
        );

        assert.ok(
            fullHistory.history.every(
                row => row.license_id === licenseId
            )
        );

        pass('History restricted to requested license');

        const expectedActions = {
            created: 1,
            renewed: 1,
            suspended: 1,
            reactivated: 1,
            modified: 4
        };

        for (const [action, total] of Object.entries(
            expectedActions
        )) {
            const filtered = await getLicenseHistory(
                organizationId,
                { action }
            );

            assert.equal(filtered.pagination.total, total);
            assert.equal(filtered.history.length, total);

            assert.ok(
                filtered.history.every(
                    row => row.action === action
                )
            );
        }

        pass('All license action filters verified');

        const firstPage = await getLicenseHistory(
            organizationId,
            { page: 1, limit: 3 }
        );

        assert.equal(firstPage.history.length, 3);
        assert.equal(firstPage.pagination.totalPages, 3);
        assert.equal(firstPage.pagination.hasNextPage, true);
        assert.equal(firstPage.pagination.hasPreviousPage, false);

        pass('First history page verified');

        const secondPage = await getLicenseHistory(
            organizationId,
            { page: 2, limit: 3 }
        );

        assert.equal(secondPage.history.length, 3);
        assert.equal(secondPage.pagination.hasPreviousPage, true);

        pass('Second history page verified');

        const lastPage = await getLicenseHistory(
            organizationId,
            { page: 3, limit: 3 }
        );

        assert.equal(lastPage.history.length, 2);
        assert.equal(lastPage.pagination.hasNextPage, false);

        pass('Final history page verified');

        const paginatedIds = [
            ...firstPage.history,
            ...secondPage.history,
            ...lastPage.history
        ].map(row => row.id);

        assert.equal(new Set(paginatedIds).size, 8);

        assert.deepEqual(
            paginatedIds,
            fullHistory.history.map(row => row.id)
        );

        pass('Pagination contains no duplicate or missing records');

        const emptyPage = await getLicenseHistory(
            organizationId,
            { page: 10, limit: 3 }
        );

        assert.equal(emptyPage.history.length, 0);
        assert.equal(emptyPage.pagination.total, 8);

        pass('Out-of-range history page handled correctly');

        for (
            let i = 1;
            i < fullHistory.history.length;
            i++
        ) {
            assert.ok(
                new Date(fullHistory.history[i - 1].created_at)
                >= new Date(fullHistory.history[i].created_at)
            );
        }

        pass('History ordered newest first');

        assert.ok(
            fullHistory.history.every(
                row =>
                    row.performed_by === actorId &&
                    row.performed_by_name &&
                    row.performed_by_role === 'super_admin'
            )
        );

        pass('History actor information verified');

        const modifiedHistory = await getLicenseHistory(
            organizationId,
            { action: 'modified' }
        );

        assert.ok(
            modifiedHistory.history.every(
                row =>
                    row.previous_values &&
                    row.new_values &&
                    row.reason &&
                    row.previous_values.max_users !==
                    row.new_values.max_users
            )
        );

        pass('Previous values and modification reasons verified');

        await assert.rejects(
            () => getLicenseHistory(
                organizationId,
                { action: 'invalid_action' }
            )
        );

        pass('Invalid history action rejected');

        await assert.rejects(
            () => getLicenseHistory(
                organizationId,
                { limit: 101 }
            )
        );

        pass('Invalid history pagination rejected');

        await assert.rejects(
            () => getLicenseHistory(randomUUID()),
            error => error.code === 'LICENSE_NOT_FOUND'
        );

        pass('Nonexistent organization history rejected');

        // License event notification verification

        const eventNotifications = await pool.query(`
            SELECT *
            FROM notifications
            WHERE organization_id = $1
            AND notification_type IN (
                'license_renewed',
                'license_suspended',
                'license_reactivated'
            )
        `, [organizationId]);

        const events = eventNotifications.rows;

        assert.equal(
            events.filter(
                row => row.notification_type === 'license_renewed'
            ).length,
            1
        );

        pass('License renewal notification verified');

        assert.equal(
            events.filter(
                row => row.notification_type === 'license_suspended'
            ).length,
            1
        );

        pass('License suspension notification verified');

        assert.equal(
            events.filter(
                row => row.notification_type === 'license_reactivated'
            ).length,
            1
        );

        pass('License reactivation notification verified');

        assert.equal(events.length, 3);

        pass('Duplicate and rejected operations created no extra notifications');

        assert.ok(events.every(
            row => row.user_id === administratorId
        ));

        pass('License notifications restricted to correct Administrator');

        assert.ok(events.every(
            row => row.is_read === false &&
                   row.read_at === null
        ));

        pass('License event notifications are unread');

        assert.ok(events.every(
            row => row.organization_id === organizationId &&
                   row.ticket_id === null
        ));

        pass('License notification organization scope verified');

        const eventKeys = new Set(
            events.map(row => row.deduplication_key)
        );

        assert.equal(eventKeys.size, 3);

        pass('License event deduplication keys are unique');

        const historyEvents = await pool.query(`
            SELECT id, action
            FROM license_history
            WHERE license_id = $1
            AND action IN (
                'renewed',
                'suspended',
                'reactivated'
            )
        `, [licenseId]);

        assert.equal(historyEvents.rowCount, 3);

        for (const event of historyEvents.rows) {
            const expectedKey = [
                'license',
                licenseId,
                event.action,
                event.id
            ].join(':');

            assert.ok(events.some(
                row =>
                    row.deduplication_key === expectedKey &&
                    row.notification_type === `license_${event.action}`
            ));
        }

        pass('Notifications linked to actual license history events');

        assert.ok(events.every(
            row => row.title.length > 0 &&
                   row.message.length > 0
        ));

        pass('License notification content verified');




} catch (error) {
    console.error('FAIL:', error.message);
    process.exitCode = 1;

} finally {

    try {
        if (organizationId) {
            const client = await pool.connect();

            try {
                await client.query('BEGIN');

                // Confirm this is our temporary fixture
                const fixture = await client.query(
                    `
                    SELECT id
                    FROM organizations
                    WHERE id = $1
                      AND name LIKE 'License Integration Test %'
                    FOR UPDATE
                    `,
                    [organizationId]
                );

                assert.equal(fixture.rowCount, 1);

                await client.query(
                    `
                    DELETE FROM notifications
                    WHERE organization_id = $1
                    `,
                    [organizationId]
                );

await client.query(
                    `
                    DELETE FROM audit_logs
                    WHERE organization_id = $1
                    OR actor_id IN (
                        SELECT id
                        FROM users
                        WHERE organization_id = $1
                    )
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM license_history
                    WHERE license_id IN (
                        SELECT id
                        FROM organization_licenses
                        WHERE organization_id = $1
                    )
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM organization_licenses
                    WHERE organization_id = $1
                    `,
                    [organizationId]
                );

                                await client.query(
                    `
                    DELETE FROM sessions
                    WHERE user_id IN (
                        SELECT id
                        FROM users
                        WHERE organization_id = $1
                    )
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM users
                    WHERE organization_id = $1
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM support_teams
                    WHERE organization_id = $1
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM sla_policies
                    WHERE organization_id = $1
                    `,
                    [organizationId]
                );

                await client.query(
                    `
                    DELETE FROM organizations
                    WHERE id = $1
                    `,
                    [organizationId]
                );

                await client.query('COMMIT');

                console.log(
                    'Temporary test organization cleaned up'
                );

            } catch (error) {
                await client.query('ROLLBACK');
                throw error;

            } finally {
                client.release();
            }
        }

    } catch (error) {
        console.error('Cleanup failed:', error.message);
        process.exitCode = 1;

    } finally {
        await pool.end();
    }
}

console.log('\n================================');
console.log(`Total: ${passed}/72 passed`);
console.log('================================');

if (passed !== 72) {
    process.exitCode = 1;
}
