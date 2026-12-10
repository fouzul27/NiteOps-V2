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
    uploadTicketAttachments
} from '../src/services/ticket.service.js';

import {
    attachmentStorage
} from '../src/services/storage.service.js';

const attachmentTicketIds = new Set();

function makeAttachment() {

    return {
        originalname: 'access-test.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from(
            'NiteOps attachment access test.'
        )
    };
}

async function upload(
    actorId,
    ticket,
    visibility = 'public'
) {

    return uploadTicketAttachments(
        actorId,
        ticket.id,
        [makeAttachment()],
        { visibility }
    );
}

async function attachmentState(ticketId) {

    const records = await pool.query(`
        SELECT *
        FROM attachments
        WHERE ticket_id = $1
        ORDER BY id
    `, [ticketId]);

    const counter = await pool.query(`
        SELECT attachment_count, version, updated_at
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    return {
        records: records.rows,
        ticket: counter.rows[0]
    };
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
        'Attachment access test A'
    );

    attachmentTicketIds.add(ticketA.id);

    const ticketB = await makeTicket(
        b,
        'Attachment access test B'
    );

    attachmentTicketIds.add(ticketB.id);

    pass('Separate organization tickets created');


    console.log('\n===== AUTHORIZED UPLOADS =====');

    const clientUpload = await upload(
        a.clientId,
        ticketA
    );

    assert.equal(clientUpload.uploadedCount, 1);

    pass('Client can upload to own ticket');

    assert.equal(
        clientUpload.attachments[0].visibility,
        'public'
    );

    pass('Client attachment is public');

    const adminUpload = await upload(
        a.adminId,
        ticketA
    );

    assert.equal(adminUpload.uploadedCount, 1);

    pass('Administrator can upload to own organization');

    const internal = await upload(
        a.adminId,
        ticketA,
        'internal'
    );

    assert.equal(internal.uploadedCount, 1);

    pass('Administrator can upload internal attachment');

    assert.equal(
        internal.attachments[0].visibility,
        'internal'
    );

    pass('Internal visibility preserved');

    const beforeSuperAdminUploads = await attachmentState(ticketA.id);
    await reject(
        'Super Admin cannot upload attachments',
        () => upload(superAdminId, ticketA),
        'ACCESS_DENIED'
    );
    assert.deepEqual(
        await attachmentState(ticketA.id),
        beforeSuperAdminUploads
    );


    console.log('\n===== UNAUTHORIZED UPLOADS =====');

    const beforeA = await attachmentState(ticketA.id);

    const beforeB = await attachmentState(ticketB.id);

    await reject(
        'Client internal attachment blocked',
        () => upload(
            a.clientId,
            ticketA,
            'internal'
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Foreign administrator upload blocked',
        () => upload(b.adminId, ticketA),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client upload blocked',
        () => upload(b.clientId, ticketA),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Reverse cross-organization upload blocked',
        () => upload(a.adminId, ticketB),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Reverse cross-organization client blocked',
        () => upload(a.clientId, ticketB),
        'TICKET_NOT_FOUND'
    );

    assert.deepEqual(
        await attachmentState(ticketA.id),
        beforeA
    );

    pass('Denied uploads leave organization A unchanged');

    assert.deepEqual(
        await attachmentState(ticketB.id),
        beforeB
    );

    pass('Denied uploads leave organization B unchanged');


    console.log('\n===== INTERNAL CONFIDENTIALITY =====');

    const clientDetails = await getTicketDetails(
        a.clientId,
        ticketA.id
    );

    const adminDetails = await getTicketDetails(
        a.adminId,
        ticketA.id
    );

    assert.equal(
        clientDetails.activity.attachmentCount,
        2
    );

    pass('Client sees only public attachment count');

    assert.equal(
        adminDetails.activity.attachmentCount,
        3
    );

    pass('Administrator sees all authorized attachments');

    const history = await pool.query(`
        SELECT new_values
        FROM ticket_history
        WHERE ticket_id = $1
          AND action = 'ticket_attachments_uploaded'
    `, [ticketA.id]);

    assert.equal(history.rowCount, 2);

    pass('Internal upload excluded from public history');

    assert.ok(
        history.rows.every(
            row =>
                row.new_values.visibility === 'public'
        )
    );

    pass('Public history contains only public uploads');

    assert.ok(
        !JSON.stringify(history.rows).includes(
            internal.attachments[0].id
        )
    );

    pass('Internal attachment identifier absent from history');

    const audit = await pool.query(`
        SELECT metadata
        FROM audit_logs
        WHERE resource_id = $1
          AND resource_type = 'ticket'
          AND action = 'ticket_attachments_uploaded'
    `, [ticketA.id]);

    assert.equal(audit.rowCount, 3);

    pass('All authorized uploads audited');

    assert.ok(
        audit.rows.some(
            row =>
                row.metadata.visibility === 'internal'
        )
    );

    pass('Internal attachment audit retained');


    console.log('\n===== RESPONSE CONFIDENTIALITY =====');

    for (const result of [
        clientUpload,
        adminUpload,
        internal
    ]) {

        assert.ok(
            result.attachments.every(
                item =>
                    !Object.hasOwn(item, 'storage_key') &&
                    !Object.hasOwn(item, 'checksum_sha256')
            )
        );
    }

    pass('Private storage metadata never returned');

    assert.equal(pool.waitingCount, 0);

    pass('No waiting database connections');

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log('\n====================================');

    console.log(
        `ATTACHMENT ACCESS SECURITY: ${passed} PASSED`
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