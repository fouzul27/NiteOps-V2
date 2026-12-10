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
            `SLA Test Team ${label} ${suffix.slice(0, 8)}`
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
    initializeDefaultSlaPolicies,
    listSlaPolicies,
    updateSlaPolicy
} from '../src/services/sla-policy.service.js';

try {

    const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST);
    const isDevTarget = process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2';
    const isIsolatedTestTarget = process.env.NODE_ENV === 'test' && /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/.test(process.env.DB_NAME || '');
    if (!isLocalHost || (!isDevTarget && !isIsolatedTestTarget)) {
        throw new Error('Local development or isolated test database required');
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

    const a = await createFixture('A');
    const b = await createFixture('B');

    pass('Isolated organizations created');

    const db = await pool.connect();

    try {

        await db.query('BEGIN');

        await initializeDefaultSlaPolicies(db, a.id);
        await initializeDefaultSlaPolicies(db, b.id);

        await db.query('COMMIT');

    } catch (error) {

        await db.query('ROLLBACK');
        throw error;

    } finally {

        db.release();
    }

    pass('Default policies initialized');

    const initial = await listSlaPolicies(
        a.adminId,
        a.id
    );

    assert.equal(initial.policies.length, 4);

    pass('Administrator can list own policies');

    const platform = await listSlaPolicies(
        superAdminId,
        a.id
    );

    assert.deepEqual(
        platform.policies,
        initial.policies
    );

    pass('Super Admin can inspect policies');

    const input = {
        firstResponseMinutes: 60,
        resolutionMinutes: 720,
        warningPercentage: 75,
        pauseOnWaitingClient: true,
        isActive: true
    };

    await reject(
        'Client policy listing denied',
        () => listSlaPolicies(a.clientId, a.id),
        'ACCESS_DENIED'
    );

    await reject(
        'Foreign administrator listing denied',
        () => listSlaPolicies(b.adminId, a.id),
        'ACCESS_DENIED'
    );

    await reject(
        'Client policy update denied',
        () => updateSlaPolicy(
            a.clientId, a.id, 'medium', input
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Foreign administrator update denied',
        () => updateSlaPolicy(
            b.adminId, a.id, 'medium', input
        ),
        'ACCESS_DENIED'
    );

    const ticket = await makeTicket(
        a,
        'SLA snapshot preservation test'
    );

    const before = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    const updated = await updateSlaPolicy(
        a.adminId,
        a.id,
        'medium',
        input
    );

    assert.equal(updated.changed, true);

    pass('Administrator policy update successful');

    assert.equal(
        updated.policy.first_response_minutes,
        60
    );

    assert.equal(
        updated.policy.resolution_minutes,
        720
    );

    assert.equal(
        updated.policy.warning_percentage,
        75
    );

    pass('Updated policy values verified');

    const after = await getTicketDetails(
        a.adminId,
        ticket.id
    );

    assert.deepEqual(after.ticket, before.ticket);

    pass('Existing ticket SLA snapshot preserved');

    const repeated = await updateSlaPolicy(
        a.adminId,
        a.id,
        'medium',
        input
    );

    assert.equal(repeated.changed, false);

    pass('Unchanged update treated as no-op');

    const audit = await pool.query(`
        SELECT *
        FROM audit_logs
        WHERE organization_id = $1
          AND action = 'sla_policy_updated'
    `, [a.id]);

    assert.equal(audit.rowCount, 1);

    pass('Exactly one policy update audit recorded');

    const platformUpdate = await updateSlaPolicy(
        superAdminId,
        a.id,
        'medium',
        {
            ...input,
            warningPercentage: 85
        }
    );

    assert.equal(platformUpdate.changed, true);

    pass('Super Admin policy update successful');

    const foreign = await listSlaPolicies(
        b.adminId,
        b.id
    );

    assert.equal(
        foreign.policies.find(
            item => item.priority === 'medium'
        ).warning_percentage,
        80
    );

    pass('Foreign organization policy unchanged');

    for (const invalid of [
        { firstResponseMinutes: 0 },
        { resolutionMinutes: 1 },
        { warningPercentage: 100 },
        { isActive: 'true' },
        { organizationId: b.id }
    ]) {

        await assert.rejects(
            () => updateSlaPolicy(
                a.adminId,
                a.id,
                'medium',
                { ...input, ...invalid }
            ),
            error => error.name === 'ZodError'
        );

        pass('Invalid policy update rejected');
    }

    await pool.query(`
        UPDATE organization_licenses
        SET starts_at = NOW() - INTERVAL '30 days',
            expires_at = NOW() - INTERVAL '1 day'
        WHERE organization_id = $1
    `, [a.id]);

    const expired = await listSlaPolicies(
        a.adminId,
        a.id
    );

    assert.equal(expired.access.readOnly, true);

    pass('Expired license permits policy viewing');

    for (const actorId of [
        a.adminId,
        superAdminId
    ]) {

        await reject(
            'Expired license policy update blocked',
            () => updateSlaPolicy(
                actorId, a.id, 'medium', input
            ),
            'LICENSE_EXPIRED'
        );
    }

    await pool.query(`
        UPDATE organization_licenses
        SET is_suspended = TRUE
        WHERE organization_id = $1
    `, [a.id]);

    await reject(
        'Suspended license listing blocked',
        () => listSlaPolicies(a.adminId, a.id),
        'LICENSE_SUSPENDED'
    );

    const oversight = await listSlaPolicies(
        superAdminId,
        a.id
    );

    assert.equal(oversight.policies.length, 4);

    pass('Super Admin oversight preserved');

    assert.equal(pool.waitingCount, 0);

    assert.equal(
        pool.totalCount,
        pool.idleCount
    );

    pass('Database connections released');

    console.log(
        `\nSLA POLICY MANAGEMENT: ${passed} PASSED`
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