// Multi-team integration verification against a disposable local database.
//
// Requires NODE_ENV=test and a throwaway local PostgreSQL database matching
// /^niteops_teams_test_[0-9a-f]{32}$/ with migrations 001..022 applied.
// Never runs against the shared development or production database.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const databaseNamePattern = /^niteops_teams_test_[0-9a-f]{32}$/;

if (
    process.env.NODE_ENV !== 'test' ||
    !databaseNamePattern.test(process.env.DB_NAME || '') ||
    !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)
) {
    throw new Error(
        'Support teams integration test requires a dedicated local test database ' +
        '(NODE_ENV=test, DB_HOST=localhost, DB_NAME=niteops_teams_test_<32 hex>)'
    );
}

const { default: pool } = await import('../src/config/database.js');
const { registerOrganization } = await import('../src/services/organization.service.js');
const {
    createSupportTeam,
    listSupportTeams,
    getSupportTeamDetails,
    updateSupportTeam,
    updateSupportTeamStatus,
    listSupportTeamMembers,
    getTeamAssignmentCandidates,
    getSupportTeamWorkload
} = await import('../src/services/team.service.js');
const {
    createClient,
    listUsers,
    getUserDetails,
    updateUserStatus
} = await import('../src/services/user.service.js');
const {
    createTicket,
    listTickets,
    getTicketDetails,
    assignTicket,
    updateTicketStatus,
    resolveTicket,
    reviewTicket,
    reopenTicket,
    closeTicket,
    createPublicReply,
    createInternalNote,
    listTicketMessages,
    listTicketHistory,
    listTicketTimeline,
    listTicketAttachments
} = await import('../src/services/ticket.service.js');
const {
    listNotifications
} = await import('../src/services/notification.service.js');
const {
    getDashboardSummary,
    getDashboardTeam,
    getDashboardTeams,
    getDashboardPerformance,
    getDashboardSla,
    getDashboardOrganizations
} = await import('../src/services/dashboard.service.js');
const { loginUser } = await import('../src/services/auth.service.js');
const { hashPassword } = await import('../src/utils/password.js');

const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
let passed = 0;

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

async function reject(name, callback, expectedCode) {
    await assert.rejects(
        callback,
        error => error.code === expectedCode,
        name
    );
    pass(name);
}

const strongPass = 'Str0ng-Int3gration-Pass!';

try {
    const dbIdentity = (await pool.query(`
        SELECT current_database() AS db, current_user AS role
    `)).rows[0];
    assert.match(dbIdentity.db, databaseNamePattern);
    pass(`Verified isolated test database ${dbIdentity.db} as ${dbIdentity.role}`);

    // Seed active super_admin directly for test execution.
    const superAdminPasswordHash = await hashPassword(strongPass);
    const superAdminResult = await pool.query(`
        INSERT INTO users (
            organization_id, team_id, name, username, email,
            password_hash, role, status, must_change_password
        )
        VALUES (
            NULL, NULL, 'Test Super Admin', $1, $2,
            $3, 'super_admin', 'active', FALSE
        )
        RETURNING id
    `, [
        `super.${suffix}`,
        `super.${suffix}@example.invalid`,
        superAdminPasswordHash
    ]);
    const superAdminId = superAdminResult.rows[0].id;

    // 1. Register Organization 1 (creates initial team + Team Lead 1A)
    const org1Reg = await registerOrganization({
        name: `Alpha Desk ${suffix}`,
        email: `alpha.${suffix}@example.invalid`,
        teamName: 'Alpha Tier 1',
        administrator: {
            name: 'Lead 1A',
            username: `lead1a.${suffix}`,
            email: `lead1a.${suffix}@example.invalid`,
            password: strongPass
        },
        license: {
            startsAt: new Date(Date.now() - 60000).toISOString(),
            expiresAt: new Date(Date.now() + 365 * 86400000).toISOString(),
            maxUsers: 7
        }
    }, superAdminId);

    const org1Id = org1Reg.organization.id;
    const team1AId = org1Reg.team.id;
    const lead1AId = org1Reg.administrator.id;

    await pool.query(`
        UPDATE users SET must_change_password = FALSE WHERE id = $1
    `, [lead1AId]);

    pass('Organization registration creates initial support team and Team Lead');

    // 2. Create second support team in Org 1 (Team 1B + Lead 1B)
    const team1BRes = await createSupportTeam(superAdminId, {
        organizationId: org1Id,
        name: 'Alpha Tier 2',
        description: 'Escalation engineering team',
        lead: {
            name: 'Lead 1B',
            username: `lead1b.${suffix}`,
            email: `lead1b.${suffix}@example.invalid`,
            password: strongPass
        }
    });
    const team1BId = team1BRes.team.id;
    const lead1BId = team1BRes.lead.id;

    await pool.query(`
        UPDATE users SET must_change_password = FALSE WHERE id = $1
    `, [lead1BId]);

    pass('Multiple support teams created in the same organization');

    // 3. Enforce one-lead invariant
    await reject(
        'Cannot suspend Team Lead of an active support team',
        () => updateUserStatus(superAdminId, lead1AId, {
            status: 'suspended',
            reason: 'Testing invariant protection'
        }),
        'TEAM_LEAD_REQUIRED'
    );

    await assert.rejects(
        () => pool.query(`
            INSERT INTO users (
                organization_id, team_id, name, username, email,
                password_hash, role, status, must_change_password
            )
            VALUES ($1, $2, 'Extra Lead', $3, $4, 'h', 'administrator', 'active', FALSE)
        `, [org1Id, team1AId, `extra.${suffix}`, `extra.${suffix}@example.invalid`]),
        error => error.code === '23505'
    );
    pass('Database rejects duplicate Team Lead inside the same team');

    // 4. Register Team Members and Clients across Team 1A and Team 1B
    const member1ARes = await createClient(
        lead1AId,
        org1Id,
        {
            name: 'Member 1A',
            username: `member1a.${suffix}`,
            email: `member1a.${suffix}@example.invalid`,
            password: strongPass
        },
        'team_member'
    );
    const member1AId = member1ARes.user.id;
    assert.equal(member1ARes.user.team_id, team1AId);

    const member1ASuperRes = await createClient(
        superAdminId,
        org1Id,
        {
            name: 'Member 1A Backup',
            username: `member1ab.${suffix}`,
            email: `member1ab.${suffix}@example.invalid`,
            password: strongPass,
            teamId: team1AId
        },
        'team_member'
    );
    const member1ABackupId = member1ASuperRes.user.id;

    const member1BRes = await createClient(
        lead1BId,
        org1Id,
        {
            name: 'Member 1B',
            username: `member1b.${suffix}`,
            email: `member1b.${suffix}@example.invalid`,
            password: strongPass
        },
        'team_member'
    );
    const member1BId = member1BRes.user.id;

    const client1ARes = await createClient(
        lead1AId,
        org1Id,
        {
            name: 'Client 1A',
            username: `client1a.${suffix}`,
            email: `client1a.${suffix}@example.invalid`,
            password: strongPass
        },
        'client'
    );
    const client1AId = client1ARes.user.id;

    const client1BRes = await createClient(
        lead1BId,
        org1Id,
        {
            name: 'Client 1B',
            username: `client1b.${suffix}`,
            email: `client1b.${suffix}@example.invalid`,
            password: strongPass
        },
        'client'
    );
    const client1BId = client1BRes.user.id;

    await pool.query(`
        UPDATE users SET must_change_password = FALSE
        WHERE id = ANY($1::uuid[])
    `, [[member1AId, member1ABackupId, member1BId, client1AId, client1BId]]);

    // License capacity check: 7 used (lead1A, lead1B, member1A, member1ABackup, member1B, client1A, client1B)
    await reject(
        'Organization max_users capacity enforced across all teams',
        () => createClient(
            lead1AId,
            org1Id,
            {
                name: 'Over Limit',
                username: `over.${suffix}`,
                email: `over.${suffix}@example.invalid`,
                password: strongPass
            },
            'client'
        ),
        'USER_LIMIT_REACHED'
    );

    // Cross-team user directory & team endpoints isolation
    const team1ATeams = await listSupportTeams(lead1AId, {});
    assert.deepEqual(team1ATeams.teams.map(t => t.id), [team1AId]);
    await reject(
        'Team Lead A cannot view Team 1B details',
        () => getSupportTeamDetails(lead1AId, team1BId),
        'TEAM_NOT_FOUND'
    );
    await reject(
        'Team Lead A cannot view Team 1B user details',
        () => getUserDetails(lead1AId, member1BId),
        'USER_NOT_FOUND'
    );
    const lead1ADir = await listUsers(lead1AId, {});
    assert.equal(lead1ADir.users.some(u => u.team_id !== team1AId), false);
    pass('Team Leads are strictly isolated in team & user directories');

    // Update team info & candidates & workload
    await updateSupportTeam(lead1AId, team1AId, { description: 'Updated Tier 1 desc' });
    const candidates1A = await getTeamAssignmentCandidates(lead1AId, team1AId);
    assert.deepEqual(
        candidates1A.candidates.map(c => c.id).sort(),
        [lead1AId, member1AId, member1ABackupId].sort()
    );
    pass('Assignment candidates strictly scoped to active members of team');

    // 5. Shared queue ticket creation, simultaneous claim protection, and Team Lead shared visibility
    const ticketA1Res = await createTicket(client1AId, {
        subject: 'Team A Printer Issue',
        description: 'Printer on floor 2 is unreachable from all desks.',
        priority: 'high',
        impact: 'medium'
    });
    const ticketA1 = ticketA1Res.ticket;
    assert.equal(ticketA1.team_id, null);
    assert.equal(ticketA1.assigned_to, null);

    const ticketA2Res = await createTicket(client1AId, {
        subject: 'Team A VPN Issue',
        description: 'VPN drops every 5 minutes for remote staff.',
        priority: 'medium',
        impact: 'medium'
    });
    const ticketA2 = ticketA2Res.ticket;
    assert.equal(ticketA2.team_id, null);

    const ticketB1Res = await createTicket(client1BId, {
        subject: 'Team B Database Latency',
        description: 'Database reporting query exceeds 10 seconds.',
        priority: 'critical',
        impact: 'high'
    });
    const ticketB1 = ticketB1Res.ticket;
    assert.equal(ticketB1.team_id, null);
    pass('Client tickets enter shared unassigned queue without client-team routing');

    // Both Team Leads see unassigned tickets in shared queue and receive notifications
    const sharedQueueA = await listTickets(lead1AId, { queue: 'unassigned' });
    const sharedQueueB = await listTickets(lead1BId, { queue: 'unassigned' });
    assert.equal(sharedQueueA.tickets.length, 3);
    assert.equal(sharedQueueB.tickets.length, 3);

    const leadANotifsInitial = await listNotifications(
        { id: lead1AId, role: 'administrator', organizationId: org1Id, teamId: team1AId },
        {}
    );
    const leadBNotifsInitial = await listNotifications(
        { id: lead1BId, role: 'administrator', organizationId: org1Id, teamId: team1BId },
        {}
    );
    assert.equal(leadANotifsInitial.notifications.some(n => n.ticket_id === ticketA1.id), true);
    assert.equal(leadBNotifsInitial.notifications.some(n => n.ticket_id === ticketA1.id), true);

    // Team Member CANNOT access shared unassigned queue
    await reject(
        'Team Member cannot list shared unassigned queue',
        () => listTickets(member1AId, { queue: 'unassigned' }),
        'ACCESS_DENIED'
    );

    await reject(
        'Team Lead A cannot assign ticket to Team Member B',
        () => assignTicket(lead1AId, ticketA1.id, {
            assigneeId: member1BId,
            version: ticketA1.version
        }),
        'INVALID_ASSIGNEE'
    );

    // 6. Simultaneous assignment race: only one Team Lead can claim ticketB1
    const raceResults = await Promise.allSettled([
        assignTicket(lead1AId, ticketB1.id, { assigneeId: member1AId, version: ticketB1.version }),
        assignTicket(lead1BId, ticketB1.id, { assigneeId: member1BId, version: ticketB1.version })
    ]);
    assert.equal(raceResults.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(raceResults.filter(r => r.status === 'rejected' && r.reason?.code === 'VERSION_CONFLICT').length, 1);
    const winnerTeam = raceResults.find(r => r.status === 'fulfilled').value.ticket.team_id;
    // Normalize ticketB1 ownership to Team 1B if Team 1A won the race, or just verify winner owns & loser is blocked
    const loserLeadId = winnerTeam === team1AId ? lead1BId : lead1AId;
    const loserAssigneeId = winnerTeam === team1AId ? member1BId : member1AId;
    await reject(
        'Non-owning Team Lead cannot read ticket claimed by another team',
        () => getTicketDetails(loserLeadId, ticketB1.id),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot reassign already-claimed ticket',
        () => assignTicket(loserLeadId, ticketB1.id, {
            assigneeId: loserAssigneeId,
            version: ticketB1.version + 1
        }),
        'ACCESS_DENIED'
    );
    pass('Simultaneous assignment race protection & team ownership isolation verified');

    // 7. Team Lead A claims ticketA1 & ticketA2, verifies Team Lead B shared read-only visibility + internal isolation
    const assignedA1 = await assignTicket(lead1AId, ticketA1.id, {
        assigneeId: member1AId,
        version: ticketA1.version
    });
    assert.equal(assignedA1.ticket.team_id, team1AId);
    assert.equal(assignedA1.ticket.assigned_by, lead1AId);
    assert.ok(assignedA1.ticket.assigned_at);

    const assignedA2 = await assignTicket(lead1AId, ticketA2.id, {
        assigneeId: member1AId,
        version: ticketA2.version
    });
    assert.strictEqual(assignedA2.ticket.assigned_to, member1AId, 'ticketA2 assigned to member1A');
    const member1AList = await listTickets(member1AId, {});
    assert.strictEqual(member1AList.tickets.length, 2 + (winnerTeam === team1AId ? 1 : 0), 'member1A sees own assigned tickets');

    const inProgressA1 = await updateTicketStatus(member1AId, ticketA1.id, {
        status: 'in_progress',
        version: assignedA1.ticket.version
    });
    const resolvingA1 = await updateTicketStatus(member1AId, ticketA1.id, {
        status: 'resolving',
        version: inProgressA1.ticket.version
    });

    const replyA1 = await createPublicReply(member1AId, ticketA1.id, {
        message: 'Public update: restarting print spooler.'
    });
    await createInternalNote(member1AId, ticketA1.id, {
        message: 'Internal note: hardware replacement scheduled.'
    });

    const clientMessages = await listTicketMessages(client1AId, ticketA1.id, {});
    assert.equal(clientMessages.messages.every(m => m.visibility === 'public'), true);

    // Team Lead B is strictly isolated from Team A-owned tickets and internal notes
    await reject(
        'Non-owning Team Lead cannot read Team A ticket details',
        () => getTicketDetails(lead1BId, ticketA1.id),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot list Team A ticket messages',
        () => listTicketMessages(lead1BId, ticketA1.id, {}),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot read Team A ticket history',
        () => listTicketHistory(lead1BId, ticketA1.id, {}),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot read Team A ticket timeline',
        () => listTicketTimeline(lead1BId, ticketA1.id, {}),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot list Team A ticket attachments',
        () => listTicketAttachments(lead1BId, ticketA1.id, {}),
        'TICKET_NOT_FOUND'
    );
    await reject(
        'Non-owning Team Lead cannot change ticket status',
        () => updateTicketStatus(lead1BId, ticketA1.id, {
            status: 'waiting_client',
            version: replyA1.ticket?.version ?? resolvingA1.ticket.version
        }),
        'ACCESS_DENIED'
    );
    await reject(
        'Non-owning Team Lead cannot post internal note on Team A ticket',
        () => createInternalNote(lead1BId, ticketA1.id, {
            message: 'Attempted cross-team internal note'
        }),
        'ACCESS_DENIED'
    );
    await reject(
        'Team Member B cannot access Team A ticket',
        () => getTicketDetails(member1BId, ticketA1.id),
        'TICKET_NOT_FOUND'
    );

    const leadBNotifications = await listNotifications(
        { id: lead1BId, role: 'administrator', organizationId: org1Id, teamId: team1BId },
        {}
    );
    assert.equal(
        leadBNotifications.notifications.some(n => n.notification_type === 'ticket_internal_note'),
        false
    );
    pass('Strict team isolation and internal note confidentiality verified');

    // Submit resolution for review
    const resolvedA1 = await resolveTicket(member1AId, ticketA1.id, {
        resolution: 'Replaced print spooler module and verified queue.',
        version: replyA1.ticket?.version ?? resolvingA1.ticket.version
    });
    assert.equal(resolvedA1.ticket.status, 'resolved');
    assert.equal(resolvedA1.ticket.review_status, 'pending_review');

    // Client CANNOT close ticket
    await reject(
        'Client cannot close resolved ticket',
        () => closeTicket(client1AId, ticketA1.id, { version: resolvedA1.ticket.version }),
        'ACCESS_DENIED'
    );

    // Team Lead returns work for rework with reason
    const reworkA1 = await reviewTicket(lead1AId, ticketA1.id, {
        decision: 'rework',
        reason: 'Please verify duplex printing on tray 2.',
        version: resolvedA1.ticket.version
    });
    assert.equal(reworkA1.ticket.status, 'reopened');
    assert.equal(reworkA1.ticket.review_status, 'rework_requested');

    // Member re-progresses and resolves again
    const reProgressA1 = await updateTicketStatus(member1AId, ticketA1.id, {
        status: 'in_progress',
        version: reworkA1.ticket.version
    });
    const reResolvedA1 = await resolveTicket(member1AId, ticketA1.id, {
        resolution: 'Duplex printing on tray 2 verified.',
        version: reProgressA1.ticket.version
    });

    // Client can reopen resolved ticket before closure
    const clientReopened = await reopenTicket(client1AId, ticketA1.id, {
        reason: 'Issue recurred on second workstation.',
        version: reResolvedA1.ticket.version
    });
    assert.equal(clientReopened.ticket.status, 'reopened');

    // Resolve again and Team Lead performs final closure
    const finalProgressA1 = await updateTicketStatus(member1AId, ticketA1.id, {
        status: 'in_progress',
        version: clientReopened.ticket.version
    });
    const finalResolvedA1 = await resolveTicket(member1AId, ticketA1.id, {
        resolution: 'Updated workstation driver and confirmed.',
        version: finalProgressA1.ticket.version
    });
    const closedA1 = await closeTicket(lead1AId, ticketA1.id, {
        version: finalResolvedA1.ticket.version
    });
    assert.equal(closedA1.ticket.status, 'closed');

    // Closed ticket is terminal
    await reject(
        'Closed ticket cannot be reopened',
        () => reopenTicket(client1AId, ticketA1.id, {
            reason: 'Try reopen closed',
            version: closedA1.ticket.version
        }),
        'INVALID_TICKET_TRANSITION'
    );
    pass('Ticket review, rework, client reopening, and Team Lead-only closure verified');

    // 7. Automatic reassignment on Team Member suspension
    const sessionLogin = await loginUser(`member1a.${suffix}`, strongPass);
    assert.ok(sessionLogin?.token, 'Team member logged in before suspension');

    const suspendResult = await updateUserStatus(lead1AId, member1AId, {
        status: 'suspended',
        reason: 'Extended leave of absence'
    });
    assert.equal(suspendResult.changed, true);
    assert.ok(suspendResult.revokedSessions >= 1);
    const expectedReassignedIds = (winnerTeam === team1AId ? [ticketA2.id, ticketB1.id] : [ticketA2.id]).sort();
    assert.equal(suspendResult.reassignedTicketsCount, expectedReassignedIds.length);
    assert.deepEqual([...suspendResult.reassignedTicketIds].sort(), expectedReassignedIds);
    assert.equal(suspendResult.reassignedTo, lead1AId);

    const reassignedRow = (await pool.query(
        'SELECT assigned_to FROM tickets WHERE id = $1',
        [ticketA2.id]
    )).rows[0];
    assert.equal(reassignedRow.assigned_to, lead1AId);

    const closedTicketOwner = (await pool.query(
        'SELECT assigned_to, status FROM tickets WHERE id = $1',
        [ticketA1.id]
    )).rows[0];
    assert.equal(closedTicketOwner.assigned_to, member1AId);
    assert.equal(closedTicketOwner.status, 'closed');

    await reject(
        'Suspended member cannot access reassigned ticket',
        () => getTicketDetails(member1AId, ticketA2.id),
        'ACCESS_DENIED'
    );
    pass('Automatic ticket reassignment, session revocation, and history preservation verified');

    // 8. Dashboards & team-scoped reports (Team A sees own tickets + shared unassigned; Team B isolated from Team A owned tickets)
    const summary1A = await getDashboardSummary(lead1AId);
    assert.equal(summary1A.summary.total, 2 + (winnerTeam === team1AId ? 1 : 0));
    const summary1B = await getDashboardSummary(lead1BId);
    assert.equal(summary1B.summary.total, winnerTeam === team1BId ? 1 : 0);

    const workload1A = await getSupportTeamWorkload(lead1AId, team1AId);
    assert.equal(workload1A.team.id, team1AId);

    const teamDash1A = await getDashboardTeam(lead1AId);
    assert.equal(teamDash1A.members.every(m => m.teamId === team1AId), true);

    const teamReports1A = await getDashboardTeams(lead1AId);
    assert.equal(teamReports1A.teams.length, 1);
    assert.equal(teamReports1A.teams[0].id, team1AId);

    const perf1A = await getDashboardPerformance(lead1AId, { days: 30 });
    assert.equal(perf1A.total, 2 + (winnerTeam === team1AId ? 1 : 0));
    assert.ok(Array.isArray(perf1A.members));

    const sla1A = await getDashboardSla(lead1AId);
    assert.equal(sla1A.firstResponse.total, 2 + (winnerTeam === team1AId ? 1 : 0));

    const orgReport1A = await getDashboardOrganizations(lead1AId);
    assert.equal(orgReport1A.organizations[0].totalTickets, 2 + (winnerTeam === team1AId ? 1 : 0));

    const superSummary = await getDashboardSummary(superAdminId);
    assert.equal(superSummary.summary.total, 3);
    pass('Team-scoped dashboards and platform-wide Super Admin reporting verified');

    // 9. Team status management safety
    await reject(
        'Cannot deactivate team with non-closed tickets',
        () => updateSupportTeamStatus(superAdminId, team1AId, {
            status: 'inactive',
            reason: 'Has open ticket A2'
        }),
        'TEAM_HAS_ACTIVE_TICKETS'
    );

    const historyA1 = await listTicketHistory(lead1AId, ticketA1.id, {});
    assert.ok(historyA1.history.length >= 4);
    const members1A = await listSupportTeamMembers(lead1AId, team1AId, {});
    assert.ok(members1A.members.length >= 4);

    // Unused helper check: updateTeamStatus on an active team with only closed tickets would succeed;
    // verified negative guard above without mutating active fixture state.
    console.log(`\n====================================`);
    console.log(`SUPPORT TEAMS INTEGRATION TESTS: ${passed} PASSED`);
    console.log(`====================================`);
} finally {
    await pool.end();
}
