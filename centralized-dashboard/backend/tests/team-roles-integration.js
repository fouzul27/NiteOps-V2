// Team Lead / Team Member access control.
//
// Exercises the whole stack below the HTTP layer (services plus the
// database triggers and constraints) with two organizations:
//
//   A: Team Lead, Team Member 1, Team Member 2, Client
//   B: Team Lead, Team Member, Client
//
// The properties that matter most are negative ones: a Team Member
// must never read or change a ticket that is not assigned to them,
// and must lose access the moment the ticket is reassigned.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';

import {
    createTicket,
    getTicketDetails,
    assignTicket,
    updateTicket,
    updateTicketStatus,
    resolveTicket,
    reopenTicket,
    closeTicket,
    createPublicReply,
    createInternalNote,
    listTickets,
    listTicketMessages,
    listTicketHistory,
    listTicketTimeline,
    listTicketAttachments
} from '../src/services/ticket.service.js';

import {
    createClient,
    listUsers,
    getUserDetails,
    updateUserStatus
} from '../src/services/user.service.js';

import {
    listNotifications
} from '../src/services/notification.service.js';

import {
    getDashboardSummary,
    getDashboardSla,
    getDashboardPerformance,
    getDashboardTeam
} from '../src/services/dashboard.service.js';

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

async function rejectDatabase(name, query, params, code) {
    await assert.rejects(
        () => pool.query(query, params),
        error => error.code === code
    );

    pass(name);
}

async function createFixture(label, roles) {

    const fixture = {
        id: randomUUID(),
        teamId: randomUUID(),
        licenseId: randomUUID(),
        name: `Team Roles Test ${label} ${suffix}`,
        users: {}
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
            `TEAM-${label}-${suffix.slice(0, 20)}`,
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
            `Team ${label} Support`
        ]);

        for (const [key, role] of Object.entries(roles)) {

            const id = randomUUID();

            fixture.users[key] = id;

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
                id,
                fixture.id,
                fixture.teamId,
                `Team Roles ${key}`,
                `team-${id}`,
                `${id}@example.invalid`,
                role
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


// Direct database reads keep the assertions independent of the
// shape of the service return values.

async function ticketRow(ticketId) {

    const result = await pool.query(`
        SELECT status, assigned_to, resolved_by, version
        FROM tickets
        WHERE id = $1
    `, [ticketId]);

    return result.rows[0];
}

async function makeTicket(clientId, subject) {

    const result = await createTicket(clientId, {
        subject,
        description: 'Temporary team roles integration test.'
    });

    return result.ticket;
}

async function assign(actorId, ticketId, assigneeId) {

    const { version } = await ticketRow(ticketId);

    return assignTicket(actorId, ticketId, {
        assigneeId,
        version
    });
}

async function setStatus(actorId, ticketId, status) {

    const { version } = await ticketRow(ticketId);

    return updateTicketStatus(actorId, ticketId, {
        status,
        version
    });
}

async function notificationCount(userId, ticketId, type) {

    const result = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM notifications
        WHERE user_id = $1
          AND ticket_id = $2
          AND notification_type = $3
    `, [userId, ticketId, type]);

    return result.rows[0].total;
}

function ids(result) {
    return result.tickets.map(ticket => ticket.id).sort();
}


try {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    if (
        !['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST || '') ||
        (
            !(process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2') &&
            !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || ''))
        )
    ) {
        throw new Error(
            'Tests restricted to local isolated test or development database'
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

    const a = await createFixture('A', {
        lead: 'administrator',
        member1: 'team_member',
        member2: 'team_member',
        client: 'client'
    });

    const b = await createFixture('B', {
        lead: 'administrator',
        member: 'team_member',
        client: 'client'
    });

    const A = a.users;
    const B = b.users;

    const t1 = await makeTicket(A.client, 'Printer offline');
    const t2 = await makeTicket(A.client, 'VPN drops hourly');
    const t3 = await makeTicket(A.client, 'Request new laptop');
    const tb = await makeTicket(B.client, 'Other company ticket');


    console.log('\n===== DATABASE ROLE CONSTRAINTS =====');

    await rejectDatabase(
        'Unknown role rejected by the database',
        `INSERT INTO users (
            organization_id, name, username, email,
            password_hash, role, status, must_change_password
         )
         VALUES ($1, 'x', $2, $3, 'h', 'root', 'active', FALSE)`,
        [a.id, `bogus-${suffix}`, `bogus-${suffix}@example.invalid`],
        '23514'
    );

    await rejectDatabase(
        'Team Member without an organization rejected',
        `INSERT INTO users (
            organization_id, name, username, email,
            password_hash, role, status, must_change_password
         )
         VALUES (NULL, 'x', $1, $2, 'h', 'team_member', 'active', FALSE)`,
        [`orphan-${suffix}`, `orphan-${suffix}@example.invalid`],
        '23514'
    );

    await rejectDatabase(
        'Unknown ticket status rejected by the database',
        `UPDATE tickets SET status = 'archived' WHERE id = $1`,
        [t3.id],
        '23514'
    );


    console.log('\n===== ASSIGNMENT =====');

    await assign(A.lead, t1.id, A.member1);

    let row = await ticketRow(t1.id);

    assert.equal(row.assigned_to, A.member1);
    assert.equal(row.status, 'assigned');

    pass('Team Lead assigns a ticket to Team Member 1');

    await assign(A.lead, t2.id, A.member2);

    assert.equal(
        (await ticketRow(t2.id)).assigned_to,
        A.member2
    );

    pass('Team Lead assigns a ticket to Team Member 2');

    assert.equal(
        await notificationCount(A.member1, t1.id, 'ticket_assigned'),
        1
    );

    pass('Assigned Team Member is notified');

    await reject(
        'Cannot assign to a member of another organization',
        () => assign(A.lead, t3.id, B.member),
        'INVALID_ASSIGNEE'
    );

    await reject(
        'Cannot assign to a client',
        () => assign(A.lead, t3.id, A.client),
        'INVALID_ASSIGNEE'
    );

    await reject(
        'Team Member cannot assign tickets',
        () => assign(A.member1, t3.id, A.member1),
        'ACCESS_DENIED'
    );

    await reject(
        'Client cannot assign tickets',
        () => assign(A.client, t3.id, A.member1),
        'ACCESS_DENIED'
    );

    await reject(
        'Another organization cannot assign this ticket',
        () => assign(B.lead, t3.id, B.member),
        'TICKET_NOT_FOUND'
    );

    await assert.rejects(
        () => assignTicket(A.lead, t3.id, {
            assigneeId: A.member1,
            administratorId: A.lead,
            version: 1
        }),
        error => error.name === 'ZodError'
    );

    pass('Assignment needs exactly one assignee field');

    await rejectDatabase(
        'Database refuses a client as assignee',
        `UPDATE tickets SET assigned_to = $1 WHERE id = $2`,
        [A.client, t3.id],
        '23514'
    );

    await rejectDatabase(
        'Database refuses an assignee from another organization',
        `UPDATE tickets SET assigned_to = $1 WHERE id = $2`,
        [B.member, t3.id],
        '23514'
    );


    console.log('\n===== TEAM MEMBER VISIBILITY =====');

    assert.deepEqual(
        ids(await listTickets(A.member1, {})),
        [t1.id]
    );

    pass('Team Member 1 lists only the ticket assigned to them');

    assert.deepEqual(
        ids(await listTickets(A.member2, {})),
        [t2.id]
    );

    pass('Team Member 2 lists only the ticket assigned to them');

    assert.deepEqual(
        ids(await listTickets(A.lead, {})),
        [t1.id, t2.id, t3.id].sort()
    );

    pass('Team Lead lists every ticket of the team');

    assert.deepEqual(
        ids(await listTickets(A.client, {})),
        [t1.id, t2.id, t3.id].sort()
    );

    pass('Client lists the tickets they raised');

    assert.deepEqual(
        ids(await listTickets(B.member, {})),
        []
    );

    pass('A member with no assignments sees no tickets');

    await reject(
        'Team Member cannot browse the unassigned queue',
        () => listTickets(A.member1, { queue: 'unassigned' }),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot filter by another assignee',
        () => listTickets(A.member1, { assignedTo: A.member2 }),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot filter by creator',
        () => listTickets(A.member1, { createdBy: A.client }),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot list another organization',
        () => listTickets(A.member1, {}, b.id),
        'ORGANIZATION_ACCESS_DENIED'
    );

    for (const [name, ticket] of [
        ['a ticket assigned to another member', t2],
        ['an unassigned ticket', t3],
        ['a ticket of another organization', tb]
    ]) {

        await reject(
            `Team Member cannot read details of ${name}`,
            () => getTicketDetails(A.member1, ticket.id),
            'TICKET_NOT_FOUND'
        );

        await reject(
            `Team Member cannot read messages of ${name}`,
            () => listTicketMessages(A.member1, ticket.id),
            'TICKET_NOT_FOUND'
        );

        await reject(
            `Team Member cannot read history of ${name}`,
            () => listTicketHistory(A.member1, ticket.id),
            'TICKET_NOT_FOUND'
        );

        await reject(
            `Team Member cannot list attachments of ${name}`,
            () => listTicketAttachments(A.member1, ticket.id),
            'TICKET_NOT_FOUND'
        );
    }

    await getTicketDetails(A.member1, t1.id);
    await listTicketMessages(A.member1, t1.id);
    await listTicketHistory(A.member1, t1.id);
    await listTicketAttachments(A.member1, t1.id);

    pass('Team Member reaches every part of their own ticket');


    console.log('\n===== TEAM MEMBER WORKFLOW =====');

    await reject(
        'Team Member cannot start work on an unassigned ticket',
        () => setStatus(A.member1, t3.id, 'in_progress'),
        'TICKET_NOT_FOUND'
    );

    await reject(
        "Team Member cannot change another member's ticket status",
        () => setStatus(A.member2, t1.id, 'in_progress'),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Team Member cannot skip straight to Resolving',
        () => setStatus(A.member1, t1.id, 'resolving'),
        'INVALID_TICKET_TRANSITION'
    );

    await setStatus(A.member1, t1.id, 'in_progress');

    assert.equal((await ticketRow(t1.id)).status, 'in_progress');

    pass('Assigned -> In Progress');

    await setStatus(A.member1, t1.id, 'waiting_client');
    assert.equal((await ticketRow(t1.id)).status, 'waiting_client');
    await setStatus(A.member1, t1.id, 'in_progress');
    await setStatus(A.member1, t1.id, 'waiting_internal');
    assert.equal((await ticketRow(t1.id)).status, 'waiting_internal');
    pass('Team Member can update assigned ticket to waiting_client and waiting_internal');

    await reject(
        'Team Member cannot edit ticket priority',
        async () => updateTicket(A.member1, t1.id, {
            priority: 'critical',
            version: (await ticketRow(t1.id)).version
        }),
        'ACCESS_DENIED'
    );

    await setStatus(A.member1, t1.id, 'resolving');

    assert.equal((await ticketRow(t1.id)).status, 'resolving');

    pass('In Progress -> Resolving');

    assert.ok(
        await notificationCount(A.lead, t1.id, 'ticket_updated') >= 1
    );

    pass('Team Lead is told about the Team Member progress update');


    console.log('\n===== CONVERSATION =====');

    await createPublicReply(A.member1, t1.id, {
        message: 'We are replacing the print server.'
    });

    await createInternalNote(A.member1, t1.id, {
        message: 'Spare unit is in the cupboard.'
    });

    const leadView = await listTicketMessages(A.lead, t1.id);
    const memberView = await listTicketMessages(A.member1, t1.id);
    const clientView = await listTicketMessages(A.client, t1.id);

    assert.equal(leadView.messages.length, 2);
    assert.equal(memberView.messages.length, 2);

    pass('Team Lead and Team Member see the whole conversation');

    assert.deepEqual(
        clientView.messages.map(message => message.visibility),
        ['public']
    );

    pass('Client never sees the internal note');

    assert.ok(
        await notificationCount(A.lead, t1.id, 'ticket_reply') >= 1
    );

    assert.ok(
        await notificationCount(A.client, t1.id, 'ticket_reply') >= 1
    );

    pass('Team Lead and Client are told about the reply');

    assert.ok(
        await notificationCount(
            A.lead, t1.id, 'ticket_internal_note'
        ) >= 1
    );

    assert.equal(
        await notificationCount(
            A.client, t1.id, 'ticket_internal_note'
        ),
        0
    );

    pass('Internal note reaches the Team Lead but not the Client');

    await reject(
        "Team Member cannot reply on another member's ticket",
        () => createPublicReply(A.member2, t1.id, { message: 'hi' }),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Team Member cannot add a note to an unassigned ticket',
        () => createInternalNote(A.member1, t3.id, { message: 'hi' }),
        'TICKET_NOT_FOUND'
    );

    await rejectDatabase(
        'Database refuses a message from an unassigned member',
        `INSERT INTO ticket_messages (
            organization_id, ticket_id, author_id, message, visibility
         )
         VALUES ($1, $2, $3, 'sneaky', 'public')`,
        [a.id, t1.id, A.member2],
        '23514'
    );


    console.log('\n===== COMPLETION AND CLOSURE =====');

    const { version: resolveVersion } = await ticketRow(t1.id);

    await resolveTicket(A.member1, t1.id, {
        resolution: 'Replaced the print server and tested printing.',
        publicRemark: 'The service has been restored and verified.',
        internalNote: 'Confirmed spare unit inventory with operations.',
        version: resolveVersion
    });

    assert.equal((await ticketRow(t1.id)).status, 'resolved');

    pass('Resolving -> Completed (resolved)');

    const [leadTimeline, clientTimeline] = await Promise.all([
        listTicketTimeline(A.lead, t1.id),
        listTicketTimeline(A.client, t1.id)
    ]);
    const leadResolution = leadTimeline.timeline.find(item => item.action === 'ticket_resolved');
    const clientResolution = clientTimeline.timeline.find(item => item.action === 'ticket_resolved');
    assert.equal(leadResolution.public_remark, 'The service has been restored and verified.');
    assert.equal(leadResolution.internal_note, 'Confirmed spare unit inventory with operations.');
    assert.equal(clientResolution.public_remark, 'The service has been restored and verified.');
    assert.equal(clientResolution.internal_note, undefined);

    pass('Resolution timeline preserves public remarks and keeps internal notes private');

    assert.ok(
        await notificationCount(A.lead, t1.id, 'ticket_resolved') >= 1
    );

    pass('Team Lead is told the work is completed');

    await reject(
        'Team Member cannot close a ticket',
        async () => closeTicket(A.member1, t1.id, {
            version: (await ticketRow(t1.id)).version
        }),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot reopen a ticket',
        async () => reopenTicket(A.member1, t1.id, {
            reason: 'Because I can',
            version: (await ticketRow(t1.id)).version
        }),
        'ACCESS_DENIED'
    );

    await closeTicket(A.lead, t1.id, {
        version: (await ticketRow(t1.id)).version
    });

    assert.equal((await ticketRow(t1.id)).status, 'closed');

    pass('Team Lead reviews the resolution and closes the ticket');


    console.log('\n===== REASSIGNMENT REVOKES ACCESS =====');

    await createPublicReply(A.member2, t2.id, {
        message: 'Looking at the VPN logs.'
    });

    const earlier = await pool.query(`
        SELECT id
        FROM ticket_messages
        WHERE ticket_id = $1 AND author_id = $2
    `, [t2.id, A.member2]);

    assert.equal(earlier.rowCount, 1);

    assert.equal(
        await notificationCount(A.member2, t2.id, 'ticket_assigned'),
        1
    );

    await assign(A.lead, t2.id, A.member1);

    assert.equal(
        (await ticketRow(t2.id)).assigned_to,
        A.member1
    );

    pass('Team Lead reassigns a ticket');

    await getTicketDetails(A.member1, t2.id);

    pass('New assignee can open the ticket');

    await reject(
        'Previous assignee can no longer read the ticket',
        () => getTicketDetails(A.member2, t2.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Previous assignee can no longer read its messages',
        () => listTicketMessages(A.member2, t2.id),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Previous assignee can no longer reply',
        () => createPublicReply(A.member2, t2.id, { message: 'hi' }),
        'TICKET_NOT_FOUND'
    );

    await reject(
        'Previous assignee can no longer change status',
        () => setStatus(A.member2, t2.id, 'in_progress'),
        'TICKET_NOT_FOUND'
    );

    assert.deepEqual(
        ids(await listTickets(A.member2, {})),
        []
    );

    pass('Previous assignee no longer lists the ticket');

    const staleNotifications = await listNotifications(
        {
            id: A.member2,
            role: 'team_member',
            organizationId: a.id
        },
        {}
    );

    assert.equal(
        staleNotifications.notifications
            .filter(item => item.ticket_id === t2.id)
            .length,
        0
    );

    pass('Previous assignee no longer sees notifications for it');

    const currentNotifications = await listNotifications(
        {
            id: A.member1,
            role: 'team_member',
            organizationId: a.id
        },
        {}
    );

    assert.ok(
        currentNotifications.notifications
            .some(item => item.ticket_id === t2.id)
    );

    pass('New assignee sees the notification for it');

    await pool.query(`
        UPDATE ticket_messages
        SET organization_id = organization_id
        WHERE id = $1
    `, [earlier.rows[0].id]);

    pass('Earlier messages stay updatable after reassignment');


    console.log('\n===== DASHBOARDS =====');

    const memberSummary = await getDashboardSummary(A.member1);

    const owned = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM tickets
        WHERE assigned_to = $1
    `, [A.member1]);

    assert.equal(memberSummary.summary.total, owned.rows[0].total);
    assert.equal(memberSummary.summary.unassigned, undefined);
    assert.equal(memberSummary.management, undefined);

    pass('Team Member dashboard counts only their own tickets');

    const leadSummary = await getDashboardSummary(A.lead);

    assert.equal(leadSummary.summary.total, 3);
    assert.equal(leadSummary.summary.unassigned, 1);
    assert.ok(leadSummary.management);

    pass('Team Lead dashboard covers the whole team');

    for (const [who, actor] of [
        ['Team Member', A.member1],
        ['Client', A.client]
    ]) {

        await reject(
            `${who} cannot open the SLA report`,
            () => getDashboardSla(actor),
            'ACCESS_DENIED'
        );

        await reject(
            `${who} cannot open the performance report`,
            () => getDashboardPerformance(actor),
            'ACCESS_DENIED'
        );

        await reject(
            `${who} cannot open the team workload report`,
            () => getDashboardTeam(actor),
            'ACCESS_DENIED'
        );
    }

    const team = await getDashboardTeam(A.lead);

    assert.deepEqual(
        team.members.map(member => member.id).sort(),
        [A.lead, A.member1, A.member2].sort()
    );

    assert.equal(team.unassigned, 1);

    const member1Row = team.members
        .find(member => member.id === A.member1);

    assert.equal(member1Row.open, 1);
    assert.equal(member1Row.completed, 1);

    pass('Team Lead sees every member with their workload');

    console.log('\n===== TEAM LEAD DIRECT RESOLUTION =====');

    await assign(A.lead, t3.id, A.member2);
    await setStatus(A.lead, t3.id, 'in_progress');
    await setStatus(A.lead, t3.id, 'resolving');
    await resolveTicket(A.lead, t3.id, {
        resolution: 'The Team Lead resolved this assigned ticket directly.',
        version: (await ticketRow(t3.id)).version
    });

    const directlyResolved = await ticketRow(t3.id);
    assert.equal(directlyResolved.status, 'resolved');
    assert.equal(directlyResolved.resolved_by, A.lead);
    assert.ok(
        await notificationCount(A.client, t3.id, 'ticket_resolved') >= 1
    );

    pass('Owning Team Lead resolves a ticket assigned to a Team Member');

    const otherTeam = await getDashboardTeam(B.lead);

    assert.deepEqual(
        otherTeam.members.map(member => member.id).sort(),
        [B.lead, B.member].sort()
    );

    pass('Team workload never crosses organizations');


    console.log('\n===== ACCOUNT MANAGEMENT =====');

    const memberInput = {
        name: 'New Support Engineer',
        username: `new-${suffix.slice(0, 12)}`,
        email: `new-${suffix.slice(0, 12)}@example.invalid`,
        password: 'Temporary-Pass-2026!'
    };

    const created = await createClient(
        A.lead,
        a.id,
        memberInput,
        'team_member'
    );

    assert.equal(created.user.role, 'team_member');
    assert.equal(created.user.must_change_password, true);
    assert.equal(created.user.organization_id, a.id);

    pass('Team Lead creates a Team Member who must change password');

    const audit = await pool.query(`
        SELECT COUNT(*)::integer AS total
        FROM audit_logs
        WHERE resource_id = $1
          AND action = 'team_member_created'
    `, [created.user.id]);

    assert.equal(audit.rows[0].total, 1);

    pass('Team Member creation is audited');

    await reject(
        'Team Lead cannot create another Team Lead',
        () => createClient(
            A.lead,
            a.id,
            { ...memberInput, username: `x-${suffix.slice(0, 12)}`, email: `x-${suffix.slice(0, 12)}@example.invalid` },
            'administrator'
        ),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot create accounts',
        () => createClient(A.member1, a.id, memberInput, 'client'),
        'ACCESS_DENIED'
    );

    await reject(
        "Another organization's Team Lead cannot create members here",
        () => createClient(B.lead, a.id, memberInput, 'team_member'),
        'ORGANIZATION_ACCESS_DENIED'
    );

    await reject(
        'Team Member cannot browse the user directory',
        () => listUsers(A.member1, {}),
        'ACCESS_DENIED'
    );

    await reject(
        "Team Member cannot read someone else's profile",
        () => getUserDetails(A.member1, A.lead),
        'ACCESS_DENIED'
    );

    await getUserDetails(A.member1, A.member1);

    pass('Team Member can read their own profile');

    const deactivated = await updateUserStatus(
        A.lead,
        created.user.id,
        { status: 'inactive', reason: 'Left the support team' }
    );

    assert.equal(deactivated.user.status, 'inactive');

    pass('Team Lead can deactivate a Team Member');

    await reject(
        'Team Member cannot deactivate colleagues',
        () => updateUserStatus(
            A.member1,
            A.member2,
            { status: 'inactive', reason: 'Not allowed' }
        ),
        'ACCESS_DENIED'
    );


    console.log('\n===== DATABASE CONNECTIONS =====');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);

    pass('All database connections released');

    console.log('\n====================================');
    console.log(`TEAM ROLES INTEGRATION TESTS: ${passed} PASSED`);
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
