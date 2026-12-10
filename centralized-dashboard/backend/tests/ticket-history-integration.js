import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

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
        teamId: randomUUID(),
        adminId: randomUUID(),
        clientId: randomUUID(),
        licenseId: randomUUID(),
        name: `Ticket Update Test ${label} ${suffix}`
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
            fixture.teamId,
            fixture.id,
            `History Team ${label}`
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
                fixture.teamId,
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
    listTicketHistory,
    createPublicReply,
    createInternalNote
} from '../src/services/ticket.service.js';

import {
    randomUUID as historyUUID
} from 'node:crypto';

try {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    if (
        !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '') ||
        (
            !(process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2') &&
            !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || ''))
        )
    ) {
        throw new Error(
            'Local development or isolated test database required'
        );
    }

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

    pass('Super Admin available');

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Isolated organizations created');

    const ticket = await makeTicket(
        a,
        'Secure history integration test'
    );

    pass('Ticket created');

    const initial = await listTicketHistory(
        a.clientId,
        ticket.id
    );

    assert.equal(initial.history.length, 1);

    assert.equal(
        initial.history[0].action,
        'ticket_created'
    );

    pass('Ticket creation history available');

    const current = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    await assignTicket(
        a.adminId,
        ticket.id,
        {
            administratorId: a.adminId,
            version: current.ticket.version
        }
    );

    await createPublicReply(
        a.adminId,
        ticket.id,
        {
            message: 'Public support response'
        }
    );

    await createInternalNote(
        a.adminId,
        ticket.id,
        {
            message: 'CONFIDENTIAL_INTERNAL_NOTE'
        }
    );

    pass('Public reply and internal note created');

    const latestAfterReply = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    const working = await updateTicketStatus(
        a.adminId,
        ticket.id,
        {
            status: 'in_progress',
            version: latestAfterReply.ticket.version
        }
    );

    await updateTicketStatus(
        a.adminId,
        ticket.id,
        {
            status: 'waiting_internal',
            reason: 'CONFIDENTIAL_STAFF_REASON',
            version: working.ticket.version
        }
    );

    pass('Ticket assignment and status history generated');

    // Insert synthetic staff-only events to verify
    // default-deny behavior for future history types.

    for (const [action, visibility] of [
        ['internal_test_event', 'internal'],
        ['future_unknown_event', 'public'],
        ['ticket_updated', 'internal']
    ]) {

        await pool.query(`
            INSERT INTO ticket_history (
                organization_id,
                ticket_id,
                performed_by,
                action,
                new_values
            )
            VALUES ($1, $2, $3, $4, $5::jsonb)
        `, [
            a.id,
            ticket.id,
            a.adminId,
            action,
            JSON.stringify({
                visibility,
                secret: 'CONFIDENTIAL_HISTORY_PAYLOAD'
            })
        ]);
    }

    pass('Confidential history fixtures created');

    const staff = await listTicketHistory(
        a.adminId,
        ticket.id
    );

    const platform = await listTicketHistory(
        superAdminId,
        ticket.id
    );

    const client = await listTicketHistory(
        a.clientId,
        ticket.id
    );

    assert.deepEqual(
        platform.history,
        staff.history
    );

    pass('Super Admin and Administrator receive the same permitted history');

    assert.ok(
        staff.history.some(
            item => item.action === 'internal_test_event'
        )
    );

    pass('Staff can inspect internal history');

    assert.ok(
        staff.history.some(
            item => item.action === 'future_unknown_event'
        )
    );

    pass('Staff can inspect new history types');

    const safeStaffFields = [
        'id',
        'ticket_id',
        'action',
        'created_at',
        'actor_name',
        'actor_role'
    ].sort();

    for (const item of staff.history) {
        assert.deepEqual(
            Object.keys(item).sort(),
            safeStaffFields
        );
    }

    pass('Staff history omits raw audit values and actor identifiers');

    assert.equal(
        staff.pagination.total,
        client.pagination.total + 3
    );

    pass('Client count excludes all restricted events');

    const safeFields = [
        'id',
        'ticket_id',
        'action',
        'created_at',
        'actor_role'
    ].sort();

    for (const item of client.history) {

        assert.deepEqual(
            Object.keys(item).sort(),
            safeFields
        );
    }

    pass('Client receives strict safe-field projection');

    const serializedStaff = JSON.stringify(staff);
    for (const secret of [
        'CONFIDENTIAL_INTERNAL_NOTE',
        'CONFIDENTIAL_STAFF_REASON',
        'CONFIDENTIAL_HISTORY_PAYLOAD',
        'previous_values',
        'new_values',
        'performed_by'
    ]) {
        assert.ok(!serializedStaff.includes(secret));
    }

    pass('Staff history response contains no sensitive audit payload');

    const serialized = JSON.stringify(client);

    for (const secret of [
        'CONFIDENTIAL_INTERNAL_NOTE',
        'CONFIDENTIAL_STAFF_REASON',
        'CONFIDENTIAL_HISTORY_PAYLOAD',
        'internal_test_event',
        'future_unknown_event',
        'previous_values',
        'new_values',
        'performed_by'
    ]) {

        assert.ok(
            !serialized.includes(secret)
        );
    }

    pass('Internal content and raw metadata protected');

    assert.ok(
        client.history.some(
            item => item.action === 'ticket_public_reply'
        )
    );

    pass('Public reply activity visible');

    assert.ok(
        client.history.some(
            item => item.action === 'ticket_assigned'
        )
    );

    pass('Assignment activity visible');

    assert.ok(
        client.history.some(
            item => item.action === 'ticket_status_changed'
        )
    );

    pass('Status activity visible');

    await reject(
        'Foreign Administrator blocked',
        () => listTicketHistory(
            b.adminId,
            ticket.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Foreign client blocked',
        () => listTicketHistory(
            b.clientId,
            ticket.id
        ),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Missing ticket rejected',
        () => listTicketHistory(
            a.clientId,
            historyUUID()
        ),
        'TICKET_NOT_FOUND'
    );

    const staffOwned = await createTicket(
        a.adminId,
        {
            subject: 'Staff owned history test',
            description: 'Ticket ownership security test.'
        }
    );

    await reject(
        'Same organization non-owner blocked',
        () => listTicketHistory(
            a.clientId,
            staffOwned.ticket.id
        ),
        'TICKET_NOT_FOUND'
    );

    const ascending = await listTicketHistory(
        a.adminId,
        ticket.id,
        { limit: 100, sortOrder: 'asc' }
    );

    const descending = await listTicketHistory(
        a.adminId,
        ticket.id,
        { limit: 100, sortOrder: 'desc' }
    );

    assert.deepEqual(
        ascending.history.map(item => item.id),
        descending.history.map(item => item.id).reverse()
    );

    pass('Deterministic sorting verified');

    const page1 = await listTicketHistory(
        a.clientId,
        ticket.id,
        { page: 1, limit: 2 }
    );

    const page2 = await listTicketHistory(
        a.clientId,
        ticket.id,
        { page: 2, limit: 2 }
    );

    assert.equal(page1.history.length, 2);

    assert.equal(page2.history.length, 2);

    assert.ok(
        page1.history.every(
            item => !page2.history.some(
                other => other.id === item.id
            )
        )
    );

    pass('Pagination contains no duplicate records');

    assert.equal(
        page1.pagination.total,
        client.pagination.total
    );

    pass('Pagination totals preserve confidentiality');

    for (const filters of [
        { page: 0 },
        { limit: 101 },
        { sortOrder: 'invalid' },
        { visibility: 'internal' }
    ]) {

        await assert.rejects(
            () => listTicketHistory(
                a.clientId,
                ticket.id,
                filters
            ),
            error => error.name === 'ZodError'
        );

        pass('Invalid history filter rejected');
    }

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '30 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE organization_id = $1
    `, [a.id]);

    const expired = await listTicketHistory(
        a.clientId,
        ticket.id
    );

    assert.equal(expired.access.readOnly, true);

    assert.equal(
        expired.access.licenseStatus,
        'expired'
    );

    assert.deepEqual(
        expired.history,
        client.history
    );

    pass('Expired license preserves authorized history');

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    await reject(
        'Suspended client license blocked',
        () => listTicketHistory(
            a.clientId,
            ticket.id
        ),
        'LICENSE_SUSPENDED'
    );

    await reject(
        'Suspended Administrator license blocked',
        () => listTicketHistory(
            a.adminId,
            ticket.id
        ),
        'LICENSE_SUSPENDED'
    );

    const oversight = await listTicketHistory(
        superAdminId,
        ticket.id
    );

    assert.deepEqual(
        oversight.history,
        staff.history
    );

    pass('Platform oversight preserved');

    assert.equal(pool.waitingCount, 0);

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('All database connections released');

    console.log(
        `\nTICKET HISTORY SECURITY: ${passed} PASSED`
    );

} catch (error) {

    console.error('TEST FAILED:', error);

    process.exitCode = 1;

} finally {

    try {

        for (const fixture of [...fixtures].reverse()) {

            await cleanup(fixture);
        }

        console.log('Temporary fixtures cleaned.');

    } catch (error) {

        console.error('CLEANUP FAILED:', error);

        process.exitCode = 1;

    } finally {

        await pool.end();
    }
}