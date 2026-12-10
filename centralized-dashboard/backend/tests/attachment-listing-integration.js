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
    const b = await createFixture('B');

    pass('Two isolated organizations created');

    const ticketA = await prepareAssigned(
        a,
        'Attachment listing test A'
    );

    attachmentTicketIds.add(ticketA.id);

    const ticketB = await makeTicket(
        b,
        'Attachment listing test B'
    );

    attachmentTicketIds.add(ticketB.id);

    const emptyTicket = await makeTicket(
        a,
        'Empty attachment listing test'
    );

    attachmentTicketIds.add(emptyTicket.id);

    pass('Independent test tickets created');


    console.log('\n===== EMPTY ATTACHMENT LIST =====');

    const empty = await listTicketAttachments(
        a.clientId,
        emptyTicket.id
    );

    assert.deepEqual(empty.attachments, []);

    pass('Empty ticket returns empty attachment list');

    assert.equal(empty.pagination.total, 0);

    assert.equal(empty.pagination.totalPages, 0);

    pass('Empty pagination metadata correct');


    console.log('\n===== ATTACHMENT PREPARATION =====');

    const publicIds = [];
    const internalIds = [];

    for (let index = 1; index <= 6; index++) {

        const result = await upload(
            a.clientId,
            ticketA.id,
            index
        );

        publicIds.push(
            result.attachments[0].id
        );
    }

    pass('Six public attachments created');

    for (let index = 7; index <= 10; index++) {

        const result = await upload(
            a.adminId,
            ticketA.id,
            index,
            'internal'
        );

        internalIds.push(
            result.attachments[0].id
        );
    }

    pass('Four internal attachments created');

    await upload(
        b.clientId,
        ticketB.id,
        11
    );

    pass('Foreign organization attachment created');


    console.log('\n===== ROLE-BASED LISTING =====');

    const client = await listTicketAttachments(
        a.clientId,
        ticketA.id
    );

    assert.equal(client.attachments.length, 6);

    pass('Client receives six public attachments');

    assert.equal(client.pagination.total, 6);

    pass('Client total excludes internal attachments');

    assert.ok(
        client.attachments.every(
            item => item.visibility === 'public'
        )
    );

    pass('Client listing contains public visibility only');

    assert.deepEqual(
        client.attachments.map(
            item => item.id
        ).sort(),
        [...publicIds].sort()
    );

    pass('Client receives exactly authorized attachment IDs');

    assert.ok(
        client.attachments.every(
            item => !internalIds.includes(item.id)
        )
    );

    pass('Internal attachment identifiers hidden');

    const administrator = await listTicketAttachments(
        a.adminId,
        ticketA.id
    );

    assert.equal(
        administrator.attachments.length,
        10
    );

    pass('Administrator receives all ten attachments');

    assert.equal(
        administrator.pagination.total,
        10
    );

    pass('Administrator pagination total correct');

    const platform = await listTicketAttachments(
        superAdminId,
        ticketA.id
    );

    assert.equal(platform.attachments.length, 10);

    pass('Super Admin receives all authorized attachments');

    const platformForeign = await listTicketAttachments(
        superAdminId,
        ticketB.id
    );

    assert.equal(
        platformForeign.attachments.length,
        1
    );

    pass('Super Admin can access another organization');


    console.log('\n===== TENANT ISOLATION =====');

    await reject(
        'Foreign client listing blocked',
        () => listTicketAttachments(
            b.clientId,
            ticketA.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign administrator listing blocked',
        () => listTicketAttachments(
            b.adminId,
            ticketA.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Reverse cross-organization listing blocked',
        () => listTicketAttachments(
            a.adminId,
            ticketB.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Nonexistent ticket listing blocked',
        () => listTicketAttachments(
            a.clientId,
            listingUUID()
        ),
        'TICKET_NOT_FOUND'
    );


    console.log('\n===== PAGINATION =====');

    const first = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            page: 1,
            limit: 3,
            sortOrder: 'asc'
        }
    );

    const second = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            page: 2,
            limit: 3,
            sortOrder: 'asc'
        }
    );

    const third = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            page: 3,
            limit: 3,
            sortOrder: 'asc'
        }
    );

    const fourth = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            page: 4,
            limit: 3,
            sortOrder: 'asc'
        }
    );

    assert.equal(first.attachments.length, 3);

    pass('First page contains three records');

    assert.equal(second.attachments.length, 3);

    pass('Second page contains three records');

    assert.equal(third.attachments.length, 3);

    pass('Third page contains three records');

    assert.equal(fourth.attachments.length, 1);

    pass('Final page contains one record');

    assert.equal(first.pagination.totalPages, 4);

    pass('Total page count calculated correctly');

    const combined = [
        ...first.attachments,
        ...second.attachments,
        ...third.attachments,
        ...fourth.attachments
    ];

    assert.equal(
        new Set(
            combined.map(item => item.id)
        ).size,
        10
    );

    pass('No duplicate attachments across pages');

    const beyond = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            page: 5,
            limit: 3
        }
    );

    assert.equal(beyond.attachments.length, 0);

    assert.equal(beyond.pagination.total, 10);

    pass('Out-of-range page returns empty list');

    const clientPage = await listTicketAttachments(
        a.clientId,
        ticketA.id,
        {
            page: 1,
            limit: 2
        }
    );

    assert.equal(clientPage.attachments.length, 2);

    assert.equal(clientPage.pagination.total, 6);

    assert.equal(clientPage.pagination.totalPages, 3);

    pass('Client pagination excludes internal attachments');


    console.log('\n===== SORTING =====');

    const ascending = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            limit: 20,
            sortOrder: 'asc'
        }
    );

    const descending = await listTicketAttachments(
        a.adminId,
        ticketA.id,
        {
            limit: 20,
            sortOrder: 'desc'
        }
    );

    assert.deepEqual(
        descending.attachments.map(
            item => item.id
        ),
        ascending.attachments.map(
            item => item.id
        ).reverse()
    );

    pass('Ascending and descending sorting consistent');

    assert.deepEqual(
        combined.map(item => item.id),
        ascending.attachments.map(item => item.id)
    );

    pass('Paginated ordering matches complete listing');


    console.log('\n===== RESPONSE CONFIDENTIALITY =====');

    const allowedFields = [
        'id',
        'ticket_id',
        'message_id',
        'uploaded_by',
        'uploader_name',
        'uploader_role',
        'original_filename',
        'mime_type',
        'size_bytes',
        'visibility',
        'created_at'
    ].sort();

    for (const item of [
        ...client.attachments,
        ...administrator.attachments,
        ...platform.attachments
    ]) {

        assert.deepEqual(
            Object.keys(item).sort(),
            allowedFields
        );
    }

    pass('All responses use explicit safe field projection');

    const serialized = JSON.stringify([
        client,
        administrator,
        platform
    ]);

    for (const forbidden of [
        'storage_key',
        'checksum_sha256',
        'password_hash',
        'physical_path'
    ]) {

        assert.ok(
            !serialized.includes(forbidden)
        );
    }

    pass('Private storage and credential metadata excluded');

    const details = await getTicketDetails(
        a.clientId,
        ticketA.id
    );

    assert.equal(
        details.activity.attachmentCount,
        client.pagination.total
    );

    pass('Client listing matches ticket attachment count');


    console.log('\n===== INVALID FILTERS =====');

    for (const filters of [
        { page: 0 },
        { limit: 0 },
        { limit: 101 },
        { sortOrder: 'invalid' },
        { visibility: 'internal' }
    ]) {

        await assert.rejects(
            () => listTicketAttachments(
                a.clientId,
                ticketA.id,
                filters
            ),
            error => error.name === 'ZodError'
        );

        pass(
            `Invalid filters rejected: ${JSON.stringify(filters)}`
        );
    }


    console.log('\n===== EXPIRED LICENSE =====');

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '30 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE organization_id = $1
    `, [a.id]);

    const expiredClient = await listTicketAttachments(
        a.clientId,
        ticketA.id
    );

    assert.equal(
        expiredClient.attachments.length,
        6
    );

    pass('Expired license preserves client read access');

    assert.equal(
        expiredClient.access.licenseStatus,
        'expired'
    );

    assert.equal(
        expiredClient.access.readOnly,
        true
    );

    pass('Expired client access correctly marked read-only');

    const expiredAdmin = await listTicketAttachments(
        a.adminId,
        ticketA.id
    );

    assert.equal(
        expiredAdmin.attachments.length,
        10
    );

    assert.equal(
        expiredAdmin.access.readOnly,
        true
    );

    pass('Expired administrator retains authorized read access');


    console.log('\n===== CONNECTION RELIABILITY =====');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `ATTACHMENT LISTING SECURITY: ${passed} PASSED`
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
            'Temporary organizations, records and files cleaned.'
        );

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}