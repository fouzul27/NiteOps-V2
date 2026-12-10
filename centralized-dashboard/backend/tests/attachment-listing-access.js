import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import { assertTestCleanupAllowed, assertTestDatabaseEnvironment } from './helpers/test-db.js';

import {
    createTicket,
    getTicketDetails,
    assignTicket,
    updateTicket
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
        licenseId: randomUUID(),
        name: `Ticket Update Test ${label} ${suffix}`
    };

    const db = await pool.connect();

    try {

        await assertTestCleanupAllowed(db);
        await db.query('BEGIN');

        await db.query(`
            INSERT INTO organizations (
                id, code, name, email, status
            )
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            fixture.id,
            `UPDATE-${label}-${suffix.slice(0, 20)}`,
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
            `Test Support Team ${label}`
        ]);

        for (const user of [
            {
                id: fixture.adminId,
                role: 'administrator'
            },
            {
                id: fixture.clientId,
                role: 'client'
            }
        ]) {

            await db.query(`
                INSERT INTO users (
                    id, organization_id, team_id,
                    name, username, email,
                    password_hash, role,
                    status, must_change_password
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
                `Assignment Test ${user.role}`,
                `update-${user.id}`,
                `${user.id}@example.invalid`,
                user.role
            ]);
        }

        await db.query(`
            INSERT INTO organization_licenses (
                id, organization_id,
                starts_at, expires_at,
                max_users, created_by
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

async function makeTicket(fixture, subject) {

    const result = await createTicket(
        fixture.clientId,
        {
            subject,
            description:
                'Temporary ticket update integration test.'
        }
    );

    return result.ticket;
}

async function assignmentCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_assigned'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_assigned'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_assigned'
            ) AS notifications
    `, [ticketId]);

    return result.rows[0];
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

async function updateCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_updated'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_updated'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'recalculated'
            ) AS recalculations
    `, [ticketId]);

    return result.rows[0];
}

async function addPolicy(
    fixture,
    priority,
    response,
    resolution,
    pause = true
) {

    const result = await pool.query(`
        INSERT INTO sla_policies (
            organization_id,
            priority,
            first_response_minutes,
            resolution_minutes,
            warning_percentage,
            pause_on_waiting_client,
            is_active
        )
        VALUES ($1, $2, $3, $4, 80, $5, TRUE)
        RETURNING id
    `, [
        fixture.id,
        priority,
        response,
        resolution,
        pause
    ]);

    return result.rows[0].id;
}

function milliseconds(value) {
    return new Date(value).getTime();
}


import {
    updateTicketStatus
} from '../src/services/ticket.service.js';

async function statusCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_status_changed'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_status_changed'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_updated'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'paused'
            ) AS paused,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function prepareAssigned(fixture, subject) {

    const ticket = await makeTicket(
        fixture,
        subject
    );

    const assigned = await assignTicket(
        fixture.adminId,
        ticket.id,
        {
            administratorId: fixture.adminId,
            version: ticket.version
        }
    );

    return assigned.ticket;
}

import {
    resolveTicket
} from '../src/services/ticket.service.js';


async function prepareWorking(fixture, subject) {

    const assigned = await prepareAssigned(
        fixture,
        subject
    );

    const started = await updateTicketStatus(
        fixture.adminId,
        assigned.id,
        {
            status: 'in_progress',
            version: assigned.version
        }
    );

    return started.ticket;
}


async function resolutionCounts(ticketId) {

    const result = await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::integer
                FROM ticket_history
                WHERE ticket_id = $1
                  AND action = 'ticket_resolved'
            ) AS history,

            (
                SELECT COUNT(*)::integer
                FROM audit_logs
                WHERE resource_id = $1
                  AND resource_type = 'ticket'
                  AND action = 'ticket_resolved'
            ) AS audit,

            (
                SELECT COUNT(*)::integer
                FROM notifications
                WHERE ticket_id = $1
                  AND notification_type = 'ticket_resolved'
            ) AS notifications,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'met'
            ) AS met,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'breached'
            ) AS breached,

            (
                SELECT COUNT(*)::integer
                FROM sla_events
                WHERE ticket_id = $1
                  AND event_type = 'resumed'
            ) AS resumed
    `, [ticketId]);

    return result.rows[0];
}


async function resolve(
    fixture,
    ticket,
    actorId = fixture.adminId
) {

    return resolveTicket(
        actorId,
        ticket.id,
        {
            resolution: 'Issue investigated and successfully resolved.',
            version: ticket.version
        }
    );
}




import {
    uploadTicketAttachments,
    listTicketAttachments
} from '../src/services/ticket.service.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

import { randomUUID as listingUUID }
    from 'node:crypto';

const attachmentTicketIds = new Set();

function makeFile(index) {

    return {
        originalname: `listing-${index}.txt`,
        mimetype: 'text/plain',
        buffer: Buffer.from(
            `NiteOps listing test ${index}`
        )
    };
}

async function upload(
    actorId,
    ticketId,
    index,
    visibility = 'public'
) {

    return uploadTicketAttachments(
        actorId,
        ticketId,
        [makeFile(index)],
        { visibility }
    );
}



try {

    assertTestDatabaseEnvironment();

    const admin = await pool.query(`
        SELECT id
        FROM users
        WHERE role = 'super_admin'
          AND status = 'active'
          AND must_change_password = FALSE
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);

    superAdminId = admin.rows[0].id;

    pass('Active Super Admin available');

    const a = await createFixture('A');

    pass('Temporary organization created');

    const ticket = await prepareAssigned(
        a,
        'Additional attachment access test'
    );

    attachmentTicketIds.add(ticket.id);

    await upload(
        a.clientId,
        ticket.id,
        1
    );

    await upload(
        a.adminId,
        ticket.id,
        2,
        'internal'
    );

    pass('Public and internal attachments created');


    console.log('\n===== SAME ORGANIZATION OWNERSHIP =====');

    const staffTicketResult = await createTicket(
        a.adminId,
        {
            subject: 'Administrator owned ticket',
            description: 'Private ownership restriction test.',
            priority: 'medium',
            impact: 'medium'
        }
    );

    const staffTicketAssigned = await assignTicket(
        a.adminId,
        staffTicketResult.ticket.id,
        {
            assigneeId: a.adminId,
            version: staffTicketResult.ticket.version
        }
    );

    const staffTicket = staffTicketAssigned.ticket;

    attachmentTicketIds.add(staffTicket.id);

    await upload(
        a.adminId,
        staffTicket.id,
        3
    );

    pass('Administrator owned ticket created');

    await reject(
        'Client cannot list another owners ticket',
        () => listTicketAttachments(
            a.clientId,
            staffTicket.id
        ),
        'TICKET_NOT_FOUND'
    );

    const staffList = await listTicketAttachments(
        a.adminId,
        staffTicket.id
    );

    assert.equal(staffList.attachments.length, 1);

    pass('Administrator retains organization ticket access');


    console.log('\n===== SUSPENDED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await assert.rejects(
            () => listTicketAttachments(
                actorId,
                ticket.id
            )
        );

        pass(`${role} suspended license access denied`);
    }

    const suspendedPlatform = await listTicketAttachments(
        superAdminId,
        ticket.id
    );

    assert.equal(
        suspendedPlatform.attachments.length,
        2
    );

    pass('Super Admin retains platform oversight');


    console.log('\n===== SCHEDULED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() + INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await assert.rejects(
            () => listTicketAttachments(
                actorId,
                ticket.id
            )
        );

        pass(`${role} scheduled license access denied`);
    }


    console.log('\n===== LICENSE RESTORATION =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '1 day',
            expires_at = NOW() + INTERVAL '30 days',
            is_suspended = FALSE
        WHERE organization_id = $1
    `, [a.id]);

    const restored = await listTicketAttachments(
        a.clientId,
        ticket.id
    );

    assert.equal(restored.attachments.length, 1);

    pass('Restored license permits authorized listing');


    console.log('\n===== INACTIVE USER =====');

    await pool.query(`
        UPDATE users
        SET status = 'inactive'
        WHERE id = $1
    `, [a.clientId]);

    await assert.rejects(
        () => listTicketAttachments(
            a.clientId,
            ticket.id
        )
    );

    pass('Inactive client access denied');

    await pool.query(`
        UPDATE users
        SET status = 'active',
            must_change_password = TRUE
        WHERE id = $1
    `, [a.clientId]);


    console.log('\n===== PASSWORD CHANGE REQUIRED =====');

    await assert.rejects(
        () => listTicketAttachments(
            a.clientId,
            ticket.id
        )
    );

    pass('Client requiring password change denied');

    await pool.query(`
        UPDATE users
        SET must_change_password = FALSE
        WHERE id = $1
    `, [a.clientId]);

    const recovered = await listTicketAttachments(
        a.clientId,
        ticket.id
    );

    assert.equal(recovered.attachments.length, 1);

    pass('Eligible client access restored');


    console.log('\n===== SUSPENDED ORGANIZATION =====');

    await pool.query(`
        UPDATE organizations
        SET status = 'suspended'
        WHERE id = $1
    `, [a.id]);

    for (const [role, actorId] of [
        ['Client', a.clientId],
        ['Administrator', a.adminId]
    ]) {

        await assert.rejects(
            () => listTicketAttachments(
                actorId,
                ticket.id
            )
        );

        pass(`${role} suspended organization access denied`);
    }

    await pool.query(`
        UPDATE organizations
        SET status = 'active'
        WHERE id = $1
    `, [a.id]);


    console.log('\n===== FINAL CONSISTENCY =====');

    const finalClient = await listTicketAttachments(
        a.clientId,
        ticket.id
    );

    const finalAdmin = await listTicketAttachments(
        a.adminId,
        ticket.id
    );

    assert.equal(finalClient.pagination.total, 1);

    pass('Client confidentiality preserved');

    assert.equal(finalAdmin.pagination.total, 2);

    pass('Administrator attachment access preserved');

    const records = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM attachments
        WHERE ticket_id = $1
    `, [ticket.id]);

    assert.equal(records.rows[0].total, 2);

    pass('Access restrictions leave attachments unchanged');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `ADDITIONAL LISTING ACCESS: ${passed} PASSED`
    );

    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        for (const ticketId of attachmentTicketIds) {

            const records = await pool.query(`
                DELETE FROM attachments
                WHERE ticket_id = $1
                RETURNING storage_key
            `, [ticketId]);

            for (const record of records.rows) {

                await attachmentStorage.remove(
                    record.storage_key
                );
            }
        }

        for (const fixture of [...fixtures].reverse()) {

            await cleanup(fixture);
        }

        console.log(
            'Temporary organization, records and files cleaned.'
        );

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}