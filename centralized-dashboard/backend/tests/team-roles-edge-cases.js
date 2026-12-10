// Edge cases for the Team Lead / Team Member workflow that the main
// integration test does not cover: unavailable assignees, a reopened ticket
// returning to the same member, repeated and stale assignments, a member
// racing a reassignment, and actions a Team Member must never have.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import {
    createTicket,
    assignTicket,
    updateTicketStatus,
    resolveTicket,
    reopenTicket,
    closeTicket,
    listTickets
} from '../src/services/ticket.service.js';

const suffix = randomUUID();
const orgs = [];
let passed = 0;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function rejects(name, callback, code) {
    await assert.rejects(
        callback,
        error => code === undefined || error.code === code
    );
    pass(name);
}

async function createOrg(label, roles) {
    const org = { id: randomUUID(), teamId: randomUUID(), licenseId: randomUUID(), users: {} };
    const admin = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin' AND status = 'active' LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);

    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        await db.query(`
            INSERT INTO organizations (id, code, name, email, status)
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            org.id,
            `EDGE-${label}-${suffix.slice(0, 18)}`,
            `Team Edge ${label} ${suffix}`,
            `${org.id}@example.invalid`
        ]);

        await db.query(`
            INSERT INTO support_teams (id, organization_id, name, status)
            VALUES ($1, $2, $3, 'active')
        `, [
            org.teamId,
            org.id,
            `Edge Team ${label}`
        ]);

        for (const [key, [role, status]] of Object.entries(roles)) {
            const id = randomUUID();
            org.users[key] = id;

            await db.query(`
                INSERT INTO users (
                    id, organization_id, team_id, name, username, email,
                    password_hash, role, status, must_change_password
                )
                VALUES ($1, $2, $3, $4, $5, $6, 'TEST_ONLY_INVALID_HASH',
                        $7, $8, FALSE)
            `, [id, org.id, org.teamId, `Edge ${key}`, `edge-${id}`,
                `${id}@example.invalid`, role, status]);
        }

        await db.query(`
            INSERT INTO organization_licenses (
                id, organization_id, starts_at, expires_at, max_users, created_by
            )
            VALUES ($1, $2, NOW() - INTERVAL '1 day',
                    NOW() + INTERVAL '365 days', 100, $3)
        `, [org.licenseId, org.id, admin.rows[0].id]);
        await db.query('COMMIT');
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }

    orgs.push(org);
    return org;
}

async function cleanup(org) {
    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        for (const table of [
            'notifications', 'audit_logs', 'attachments', 'sla_events',
            'ticket_messages', 'ticket_history', 'tickets', 'sla_policies'
        ]) {
            await db.query(
                `DELETE FROM ${table} WHERE organization_id = $1`, [org.id]
            );
        }

        await db.query(
            'DELETE FROM license_history WHERE license_id = $1', [org.licenseId]
        );
        await db.query(
            'DELETE FROM organization_licenses WHERE organization_id = $1',
            [org.id]
        );
        await db.query(`
            DELETE FROM sessions WHERE user_id IN
                (SELECT id FROM users WHERE organization_id = $1)
        `, [org.id]);
        await db.query('DELETE FROM users WHERE organization_id = $1', [org.id]);
        await db.query('DELETE FROM support_teams WHERE organization_id = $1', [org.id]);
        await db.query('DELETE FROM organizations WHERE id = $1', [org.id]);
        await db.query('COMMIT');
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

const row = async id => (await pool.query(
    'SELECT status, assigned_to, version FROM tickets WHERE id = $1', [id]
)).rows[0];

const newTicket = async (clientId, subject) => (await createTicket(clientId, {
    subject,
    description: 'Temporary team roles edge case test.'
})).ticket;

const assign = async (actor, ticketId, assigneeId) =>
    assignTicket(actor, ticketId, {
        assigneeId, version: (await row(ticketId)).version
    });

const setStatus = async (actor, ticketId, status) =>
    updateTicketStatus(actor, ticketId, {
        status, version: (await row(ticketId)).version
    });

const assignedNotifications = async (userId, ticketId) => (await pool.query(`
    SELECT COUNT(*)::int AS total FROM notifications
    WHERE user_id = $1 AND ticket_id = $2
      AND notification_type = 'ticket_assigned'
`, [userId, ticketId])).rows[0].total;

try {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    if (
        !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '') ||
        (
            !(process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2') &&
            !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || ''))
        )
    ) {
        throw new Error('Tests restricted to local isolated test or development database');
    }

    const a = await createOrg('A', {
        lead: ['administrator', 'active'],
        m1: ['team_member', 'active'],
        m2: ['team_member', 'active'],
        gone: ['team_member', 'inactive'],
        suspended: ['team_member', 'suspended'],
        client: ['client', 'active']
    });
    const b = await createOrg('B', {
        lead: ['administrator', 'active'],
        m: ['team_member', 'active']
    });

    const U = a.users;

    console.log('\n===== UNAVAILABLE ASSIGNEES =====');

    const t1 = await newTicket(U.client, 'Edge: assignment targets');

    await rejects('Cannot assign to an inactive team member',
        () => assign(U.lead, t1.id, U.gone), 'INVALID_ASSIGNEE');
    await rejects('Cannot assign to a suspended team member',
        () => assign(U.lead, t1.id, U.suspended), 'INVALID_ASSIGNEE');
    await rejects('Cannot assign to a client',
        () => assign(U.lead, t1.id, U.client), 'INVALID_ASSIGNEE');
    await rejects('Cannot assign to a member of another organization',
        () => assign(U.lead, t1.id, b.users.m), 'INVALID_ASSIGNEE');
    await rejects('Cannot assign to a user that does not exist',
        () => assign(U.lead, t1.id, randomUUID()), 'INVALID_ASSIGNEE');

    assert.equal((await row(t1.id)).assigned_to, null);
    assert.equal((await row(t1.id)).status, 'new');
    pass('A refused assignment leaves the ticket untouched');

    console.log('\n===== REPEATED AND STALE ASSIGNMENT =====');

    await assign(U.lead, t1.id, U.m1);
    const afterFirst = await row(t1.id);

    await assign(U.lead, t1.id, U.m1);

    const afterRepeat = await row(t1.id);

    assert.equal(afterRepeat.version, afterFirst.version);
    assert.equal(await assignedNotifications(U.m1, t1.id), 1);
    pass('Assigning the same member again changes nothing and notifies once');

    await rejects('A stale version cannot reassign a ticket',
        () => assignTicket(U.lead, t1.id, {
            assigneeId: U.m2, version: afterFirst.version - 1
        }), 'VERSION_CONFLICT');

    assert.equal((await row(t1.id)).assigned_to, U.m1);
    pass('A rejected stale assignment keeps the current assignee');

    console.log('\n===== WHAT A TEAM MEMBER MUST NEVER DO =====');

    const before = (await pool.query(
        'SELECT COUNT(*)::int AS total FROM tickets WHERE organization_id = $1',
        [a.id]
    )).rows[0].total;

    await rejects('A Team Member cannot raise tickets',
        () => createTicket(U.m1, {
            subject: 'Member raised ticket',
            description: 'Members must not raise tickets.'
        }));

    assert.equal((await pool.query(
        'SELECT COUNT(*)::int AS total FROM tickets WHERE organization_id = $1',
        [a.id]
    )).rows[0].total, before);
    pass('No ticket was created by the refused request');

    await rejects('A Team Member cannot assign a ticket to themselves',
        () => assign(U.m2, t1.id, U.m2));

    await setStatus(U.m1, t1.id, 'in_progress');

    await rejects('Completing needs resolution details',
        async () => resolveTicket(U.m1, t1.id, {
            resolution: '   ', version: (await row(t1.id)).version
        }));

    await rejects('A Team Member cannot jump to Closed',
        () => setStatus(U.m1, t1.id, 'closed'));

    assert.equal((await row(t1.id)).status, 'in_progress');
    pass('Refused actions leave the status unchanged');

    console.log('\n===== REOPENED TICKET RETURNS TO THE SAME MEMBER =====');

    await resolveTicket(U.m1, t1.id, {
        resolution: 'Replaced the cable.',
        version: (await row(t1.id)).version
    });

    await reopenTicket(U.client, t1.id, {
        reason: 'The problem is back.',
        version: (await row(t1.id)).version
    });

    let current = await row(t1.id);

    assert.equal(current.status, 'reopened');
    assert.equal(current.assigned_to, U.m1);
    pass('A reopened ticket stays with its Team Member');

    assert.deepEqual(
        (await listTickets(U.m1, {})).tickets.map(t => t.id),
        [t1.id]
    );
    pass('The Team Member still sees the reopened ticket');

    await setStatus(U.m1, t1.id, 'in_progress');
    await resolveTicket(U.m1, t1.id, {
        resolution: 'Fixed the root cause.',
        version: (await row(t1.id)).version
    });
    await closeTicket(U.lead, t1.id, { version: (await row(t1.id)).version });

    assert.equal((await row(t1.id)).status, 'closed');
    pass('The second round completes and the Team Lead closes it');

    await rejects('A closed ticket cannot be changed by its former assignee',
        () => setStatus(U.m1, t1.id, 'in_progress'));

    console.log('\n===== MEMBER RACING A REASSIGNMENT =====');

    const t2 = await newTicket(U.client, 'Edge: reassignment race');

    await assign(U.lead, t2.id, U.m1);
    await setStatus(U.m1, t2.id, 'in_progress');

    const { version } = await row(t2.id);

    const [reassign, update] = await Promise.allSettled([
        assignTicket(U.lead, t2.id, { assigneeId: U.m2, version }),
        updateTicketStatus(U.m1, t2.id, { status: 'resolving', version })
    ]);

    // Both carry the same version, so exactly one can win.
    assert.equal(
        [reassign, update].filter(r => r.status === 'fulfilled').length,
        1,
        `expected one winner, got ${reassign.status}/${update.status}`
    );
    pass('Racing with the same version lets exactly one of them win');

    // Whatever happened, the ticket is coherent and the old assignee has
    // no way back in once the ticket moved.
    if (reassign.status === 'fulfilled') {
        assert.equal((await row(t2.id)).assigned_to, U.m2);
        await rejects('The former assignee is locked out after the reassignment',
            () => setStatus(U.m1, t2.id, 'resolving'), 'TICKET_NOT_FOUND');
    } else {
        assert.equal((await row(t2.id)).status, 'resolving');
        assert.equal((await row(t2.id)).assigned_to, U.m1);
        await assign(U.lead, t2.id, U.m2);
        await rejects('The former assignee is locked out after the reassignment',
            () => setStatus(U.m1, t2.id, 'in_progress'), 'TICKET_NOT_FOUND');
    }

    assert.equal((await row(t2.id)).assigned_to, U.m2);
    await setStatus(U.m2, t2.id, 'in_progress').catch(() => {});
    pass('The new assignee owns the ticket afterwards');

    console.log('\n===== RESIDUAL STATE =====');

    const orphans = await pool.query(`
        SELECT COUNT(*)::int AS total FROM tickets
        WHERE organization_id = $1
          AND assigned_to IS NOT NULL
          AND assigned_to NOT IN (
              SELECT id FROM users WHERE organization_id = $1
          )
    `, [a.id]);

    assert.equal(orphans.rows[0].total, 0);
    pass('No ticket points at a user outside its organization');

    assert.equal(pool.waitingCount, 0);
    pass('No database connection is left waiting');

    console.log('====================================');
    console.log(`TEAM ROLES EDGE CASES: ${passed} PASSED`);
    console.log('====================================');

} finally {

    for (const org of orgs.reverse()) {
        try {
            await cleanup(org);
        } catch (error) {
            console.error('Cleanup failed:', org.id, error.message);
            process.exitCode = 1;
        }
    }

    await pool.end();
}
