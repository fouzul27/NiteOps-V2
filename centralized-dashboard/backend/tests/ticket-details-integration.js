import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    getTicketDetails
} from '../src/services/ticket.service.js';

const suffix = randomUUID();

const fixtures = [];

let passed = 0;
let superAdminId;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function reject(name, callback, code) {
    await assert.rejects(
        callback,
        error => error.code === code
    );

    pass(name);
}

async function createFixture(label) {

    const fixture = {
        id: randomUUID(),
        adminId: randomUUID(),
        clientId: randomUUID(),
        secondClientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Ticket Details Test ${label} ${suffix}`
    };

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            fixture.id,
            `DETAIL-${label}-${suffix.slice(0, 20)}`,
            fixture.name,
            `${fixture.id}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (
                id, organization_id, name, status
            )
            VALUES ($1, $2, $3, 'active')
        `, [
            fixture.id,
            fixture.id,
            `Ticket Details Team ${label}`
        ]);

        for (const user of [
            {
                id: fixture.adminId,
                role: 'administrator'
            },
            {
                id: fixture.clientId,
                role: 'client'
            },
            {
                id: fixture.secondClientId,
                role: 'client'
            }
        ]) {

            await db.query(`
                INSERT INTO users (
                    id,
                    organization_id,
                    team_id,
                    name,
                    username,
                    email,
                    password_hash,
                    role,
                    status,
                    must_change_password
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    'TEST_ONLY_INVALID_HASH',
                    $7, 'active', FALSE
                )
            `, [
                user.id,
                fixture.id,
                fixture.id,
                `Details Test ${user.role}`,
                `details-${user.id}`,
                `${user.id}@example.invalid`,
                user.role
            ]);
        }

        await db.query(`
            INSERT INTO organization_licenses (
                id,
                organization_id,
                starts_at,
                expires_at,
                max_users,
                created_by
            )
            VALUES (
                $1, $2,
                NOW() - INTERVAL '1 day',
                NOW() + INTERVAL '365 days',
                100, $3
            )
        `, [
            fixture.licenseId,
            fixture.id,
            superAdminId
        ]);

        await db.query('COMMIT');

        fixtures.push(fixture);

        return fixture;

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

async function cleanup(fixture) {

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        const identity = await db.query(`
            SELECT id
            FROM organizations
            WHERE id = $1 AND name = $2
            FOR UPDATE
        `, [fixture.id, fixture.name]);

        assert.equal(identity.rowCount, 1);

        for (const table of [
            'notifications',
            'audit_logs',
            'attachments',
            'sla_events',
            'ticket_messages',
            'ticket_history',
            'tickets',
            'sla_policies'
        ]) {

            await db.query(`
                DELETE FROM ${table}
                WHERE organization_id = $1
            `, [fixture.id]);
        }

        await db.query(`
            DELETE FROM license_history
            WHERE license_id = $1
        `, [fixture.licenseId]);

        await db.query(`
            DELETE FROM organization_licenses
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM sessions
            WHERE user_id IN (
                SELECT id FROM users
                WHERE organization_id = $1
            )
        `, [fixture.id]);

        await db.query(`
            DELETE FROM users
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM support_teams
            WHERE organization_id = $1
        `, [fixture.id]);

        await db.query(`
            DELETE FROM organizations
            WHERE id = $1 AND name = $2
        `, [fixture.id, fixture.name]);

        await db.query('COMMIT');

        console.log(`Cleaned fixture: ${fixture.id}`);

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();

    }
}

try {

    assertTestDatabaseEnvironment();

    const superAdmin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(superAdmin.rowCount, 1);

    superAdminId = superAdmin.rows[0].id;

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Two isolated organizations created');


    const slaId = randomUUID();

    await pool.query(`
        INSERT INTO sla_policies (
            id,
            organization_id,
            priority,
            first_response_minutes,
            resolution_minutes,
            warning_percentage,
            pause_on_waiting_client,
            is_active
        )
        VALUES (
            $1, $2, 'medium',
            60, 240, 80, TRUE, TRUE
        )
    `, [slaId, a.id]);


    const input = {
        subject: 'Application access problem',
        description: 'Unable to access the application dashboard.',
        category: 'Software',
        priority: 'medium',
        impact: 'high'
    };

    const t1 = (
        await createTicket(a.clientId, input)
    ).ticket;

    const t2 = (
        await createTicket(a.secondClientId, input)
    ).ticket;

    const t3 = (
        await createTicket(b.clientId, input)
    ).ticket;

    pass('Three tickets created across organizations');


    await pool.query(`
        UPDATE tickets
        SET team_id = $3,
            assigned_to = $2,
            assigned_by = $2,
            assigned_at = NOW(),
            status = 'in_progress'
        WHERE id = $1
    `, [t1.id, a.adminId, a.id]);


    console.log('\n===== TICKET DETAILS =====');

    const details = await getTicketDetails(
        superAdminId,
        t1.id
    );

    assert.equal(details.ticket.id, t1.id);
    pass('Correct ticket returned');

    assert.equal(details.ticket.subject, input.subject);
    pass('Ticket subject returned');

    assert.equal(
        details.ticket.description,
        input.description
    );
    pass('Full description returned');

    assert.equal(details.ticket.organization_id, a.id);
    assert.equal(details.ticket.organization_name, a.name);
    pass('Organization information correct');

    assert.equal(details.ticket.created_by, a.clientId);
    assert.ok(details.ticket.creator_name);
    pass('Ticket creator information correct');

    assert.equal(details.ticket.assigned_to, a.adminId);
    assert.ok(details.ticket.assignee_name);
    pass('Assigned administrator information correct');

    assert.equal(details.ticket.status, 'in_progress');
    pass('Current ticket status returned');

    assert.equal(details.ticket.priority, 'medium');
    assert.equal(details.ticket.impact, 'high');
    pass('Priority and impact returned');

    assert.equal(details.ticket.category, 'Software');
    pass('Ticket category returned');

    assert.equal(details.ticket.version, 1);
    pass('Ticket version returned');

    assert.equal(details.ticket.sla_policy_id, slaId);
    assert.equal(details.ticket.sla_first_response_minutes, 60);
    assert.equal(details.ticket.sla_resolution_minutes, 240);
    pass('SLA policy snapshot returned');

    assert.ok(details.ticket.first_response_due_at);
    assert.ok(details.ticket.resolution_due_at);
    pass('SLA deadlines returned');

    assert.equal(details.activity.messageCount, 0);
    assert.equal(details.activity.attachmentCount, 0);
    pass('Empty activity counts correct');


    console.log('\n===== ROLE-BASED ACCESS =====');

    const platformB = await getTicketDetails(
        superAdminId,
        t3.id
    );

    assert.equal(platformB.ticket.organization_id, b.id);
    pass('Super Admin can access another organization');

    const administrator = await getTicketDetails(
        a.adminId,
        t1.id
    );

    assert.equal(administrator.ticket.id, t1.id);
    pass('Administrator can access organization ticket');

    const secondTicket = await getTicketDetails(
        a.adminId,
        t2.id
    );

    assert.equal(secondTicket.ticket.id, t2.id);
    pass('Administrator can access another client ticket');

    const owner = await getTicketDetails(
        a.clientId,
        t1.id
    );

    assert.equal(owner.ticket.id, t1.id);
    pass('Client can access own ticket');

    await reject(
        'Administrator cannot access foreign organization',
        () => getTicketDetails(a.adminId, t3.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Client cannot access foreign organization',
        () => getTicketDetails(a.clientId, t3.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Client cannot access another client ticket',
        () => getTicketDetails(a.clientId, t2.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Reverse organization isolation enforced',
        () => getTicketDetails(b.adminId, t1.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Missing ticket returns identical error',
        () => getTicketDetails(a.clientId, randomUUID()),
        'TICKET_NOT_FOUND'
    );


    console.log('\n===== INTERNAL DATA PRIVACY =====');

    const publicMessageId = randomUUID();
    const internalMessageId = randomUUID();

    await pool.query(`
        INSERT INTO ticket_messages (
            id,
            organization_id,
            ticket_id,
            author_id,
            message,
            visibility
        )
        VALUES
            ($1, $3, $4, $5, 'Public reply', 'public'),
            ($2, $3, $4, $5, 'Confidential note', 'internal')
    `, [
        publicMessageId,
        internalMessageId,
        a.id,
        t1.id,
        a.adminId
    ]);

    pass('Public and internal messages created');


    for (const attachment of [
        {
            messageId: publicMessageId,
            visibility: 'public'
        },
        {
            messageId: internalMessageId,
            visibility: 'internal'
        },
        {
            messageId: null,
            visibility: 'public'
        },
        {
            messageId: null,
            visibility: 'internal'
        }
    ]) {

        await pool.query(`
            INSERT INTO attachments (
                organization_id,
                ticket_id,
                message_id,
                uploaded_by,
                original_filename,
                storage_key,
                mime_type,
                size_bytes,
                checksum_sha256,
                visibility
            )
            VALUES (
                $1, $2, $3, $4,
                'test.txt', $5,
                'text/plain', 100, encode(sha256(convert_to(repeat('a', 100), 'UTF8')), 'hex'), $6
            )
        `, [
            a.id,
            t1.id,
            attachment.messageId,
            a.adminId,
            randomUUID(),
            attachment.visibility
        ]);
    }

    pass('Public and internal attachment metadata created');

    const adminActivity = await getTicketDetails(
        a.adminId,
        t1.id
    );

    assert.equal(adminActivity.activity.messageCount, 2);
    pass('Administrator sees all message counts');

    assert.equal(adminActivity.activity.attachmentCount, 4);
    pass('Administrator sees all attachment counts');

    const clientActivity = await getTicketDetails(
        a.clientId,
        t1.id
    );

    assert.equal(clientActivity.activity.messageCount, 1);
    pass('Internal message count hidden from client');

    assert.equal(clientActivity.activity.attachmentCount, 2);
    pass('Internal attachment count hidden from client');

    const platformActivity = await getTicketDetails(
        superAdminId,
        t1.id
    );

    assert.equal(platformActivity.activity.messageCount, 2);
    assert.equal(platformActivity.activity.attachmentCount, 4);
    pass('Super Admin sees complete activity counts');

    const serialized = JSON.stringify(clientActivity);

    assert.equal(
        serialized.includes('Confidential note'),
        false
    );

    assert.equal(
        serialized.includes(internalMessageId),
        false
    );

    assert.equal(
        serialized.includes('storage_key'),
        false
    );

    pass('Confidential content and storage keys excluded');

    for (const field of [
        'password_hash',
        'token_hash',
        'password',
        'license_code'
    ]) {
        assert.equal(
            Object.hasOwn(clientActivity.ticket, field),
            false
        );
    }

    pass('Sensitive account fields excluded');


    console.log('\n===== LICENSE SECURITY =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '10 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE id = $1
    `, [a.licenseId]);

    const expiredAdmin = await getTicketDetails(
        a.adminId,
        t1.id
    );

    assert.equal(expiredAdmin.access.readOnly, true);
    assert.equal(expiredAdmin.access.licenseStatus, 'expired');

    pass('Expired administrator retains read-only access');

    const expiredClient = await getTicketDetails(
        a.clientId,
        t1.id
    );

    assert.equal(expiredClient.access.readOnly, true);
    assert.equal(expiredClient.ticket.id, t1.id);

    pass('Expired client retains own-ticket access');

    await reject(
        'Expired license does not bypass ownership',
        () => getTicketDetails(a.clientId, t2.id),
        'TICKET_NOT_FOUND'
    );

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE id = $1
    `, [a.licenseId]);

    await reject(
        'Suspended license blocks administrator',
        () => getTicketDetails(a.adminId, t1.id),
        'LICENSE_SUSPENDED'
    );

    await reject(
        'Suspended license blocks client',
        () => getTicketDetails(a.clientId, t1.id),
        'LICENSE_SUSPENDED'
    );

    const platformOverride = await getTicketDetails(
        superAdminId,
        t1.id
    );

    assert.equal(platformOverride.ticket.id, t1.id);
    assert.equal(platformOverride.access.readOnly, false);

    pass('Super Admin retains platform access');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = FALSE,
            expires_at = NOW() + INTERVAL '365 days'
        WHERE id = $1
    `, [a.licenseId]);


    console.log('\n===== ACCOUNT SECURITY =====');

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Inactive client rejected',
        () => getTicketDetails(a.clientId, t1.id),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [a.clientId]);

    await reject(
        'Mandatory password change enforced',
        () => getTicketDetails(a.clientId, t1.id),
        'ACCESS_DENIED'
    );

    await pool.query(`
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
    `, [a.clientId]);

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    await reject(
        'Suspended organization rejected',
        () => getTicketDetails(a.adminId, t1.id),
        'ORGANIZATION_INACTIVE'
    );

    await reject(
        'Unknown actor rejected',
        () => getTicketDetails(randomUUID(), t1.id),
        'ACCESS_DENIED'
    );

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);

    pass('Database connections released');


    console.log('\n====================================');
    console.log(`TICKET DETAILS TESTS: ${passed} PASSED`);
    console.log('====================================');

} catch (error) {

    console.error('\nTEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    for (const fixture of fixtures.reverse()) {

        try {

            await cleanup(fixture);

            const remaining = await pool.query(`
                SELECT id
                FROM organizations
                WHERE id = $1
            `, [fixture.id]);

            assert.equal(remaining.rowCount, 0);

        } catch (error) {

            console.error(
                'Cleanup failed:',
                fixture.id,
                error.message
            );

            process.exitCode = 1;

        }
    }

    await pool.end();

}
