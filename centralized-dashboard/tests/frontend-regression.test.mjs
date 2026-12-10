import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildStageModel,
    deriveOverallSlaState,
    formatDurationMinutes,
    formatRemainingMs,
    formatTicketError,
    formatTicketStatus,
    getMilestoneState,
    getTicketStatusTone,
    isVersionConflict
} from '../src/components/tickets/ticketUtils.js';
import {
    canAccessRoute,
    getNavigation
} from '../src/config/navigation.js';
import {
    getRoleLabel,
    isManager,
    isSupportStaff,
    isValidRole,
    ROLES
} from '../src/config/roles.js';
import { ApiError, apiRequest } from '../src/api/client.js';

test('Ticket status mapping enforces Phase 3 terminology and legacy edge cases', () => {
    assert.equal(formatTicketStatus('new'), 'Open');
    assert.equal(formatTicketStatus('assigned'), 'Assigned');
    assert.equal(formatTicketStatus('in_progress'), 'In Progress');
    assert.equal(formatTicketStatus('resolving'), 'In Progress');
    assert.equal(formatTicketStatus('waiting_client'), 'Pending User');
    assert.equal(formatTicketStatus('waiting_internal'), 'Waiting Internal');
    assert.equal(formatTicketStatus('resolved', 'pending_review'), 'Pending Approval');
    assert.equal(formatTicketStatus('resolved', null), 'Pending Approval');
    assert.equal(formatTicketStatus('resolved', 'approved'), 'Resolved');
    assert.equal(formatTicketStatus('resolved', 'rework_requested'), 'Rework Requested');
    assert.equal(formatTicketStatus('reopened'), 'Reopened');
    assert.equal(formatTicketStatus('closed'), 'Closed');

    assert.equal(getTicketStatusTone('waiting_client'), 'pending-user');
    assert.equal(getTicketStatusTone('resolved', null), 'warning');
    assert.equal(getTicketStatusTone('resolved', 'approved'), 'success');
});

test('Role-based navigation strictly enforces RBAC boundaries and hides reports', () => {
    assert.equal(getRoleLabel(ROLES.SUPER_ADMIN), 'Super Admin');
    assert.equal(getRoleLabel(ROLES.ADMINISTRATOR), 'Service Desk Admin');
    assert.equal(getRoleLabel(ROLES.TEAM_MEMBER), 'Technician');
    assert.equal(getRoleLabel(ROLES.CLIENT), 'Client');
    assert.equal(isValidRole('unknown'), false);
    assert.equal(isManager('administrator'), true);
    assert.equal(isManager('team_member'), false);
    assert.equal(isSupportStaff('team_member'), true);

    const clientNavIds = getNavigation('client').flatMap(s => s.items.map(i => i.id));
    assert.deepEqual(clientNavIds, ['overview', 'tickets', 'notifications', 'settings']);
    assert.equal(canAccessRoute('client', 'organizations'), false);
    assert.equal(canAccessRoute('client', 'sla'), false);
    assert.equal(canAccessRoute('client', 'reports'), false);

    const techNavIds = getNavigation('team_member').flatMap(s => s.items.map(i => i.id));
    assert.deepEqual(techNavIds, ['overview', 'tickets', 'completed-work', 'notifications', 'settings']);
    assert.equal(canAccessRoute('team_member', 'organizations'), false);
    assert.equal(canAccessRoute('team_member', 'users'), false);
    assert.equal(canAccessRoute('team_member', 'resolution-review'), false);
    assert.equal(canAccessRoute('team_member', 'reports'), false);

    const adminNavIds = getNavigation('administrator').flatMap(s => s.items.map(i => i.id));
    assert.deepEqual(adminNavIds, ['overview', 'tickets', 'organizations', 'teams', 'users', 'sla', 'notifications', 'settings']);
    assert.equal(adminNavIds.includes('reports'), false);
    assert.equal(canAccessRoute('administrator', 'resolution-review'), true);

    const superNavIds = getNavigation('super_admin').flatMap(s => s.items.map(i => i.id));
    assert.ok(superNavIds.includes('licenses'));
    assert.equal(superNavIds.includes('reports'), false);
});

test('SLA display calculations align with backend effective clock, pause, and completion semantics', () => {
    const baseNow = Date.parse('2026-12-10T12:00:00.000Z');
    const dueSoon = '2026-12-10T12:15:00.000Z';
    const dueLater = '2026-12-10T16:00:00.000Z';
    const pastDue = '2026-12-10T11:45:00.000Z';

    assert.equal(
        getMilestoneState({}, dueSoon, null, 60, baseNow).state,
        'not_configured'
    );

    const onTrack = getMilestoneState(
        { sla_policy_id: 'p1', sla_warning_percentage: 80, status: 'in_progress' },
        dueLater,
        null,
        300,
        baseNow
    );
    assert.equal(onTrack.state, 'on_track');

    const atRisk = getMilestoneState(
        { sla_policy_id: 'p1', sla_warning_percentage: 75, status: 'in_progress' },
        dueSoon,
        null,
        120,
        baseNow
    );
    assert.equal(atRisk.state, 'at_risk');
    assert.equal(formatRemainingMs(atRisk.remainingMs), '15m remaining');

    // Paused BEFORE breach remains paused with frozen remaining ms
    const pausedBefore = getMilestoneState(
        { sla_policy_id: 'p1', status: 'waiting_client', sla_paused_at: '2026-12-10T11:30:00.000Z' },
        dueSoon,
        null,
        120,
        baseNow + 90 * 60000
    );
    assert.equal(pausedBefore.state, 'paused');
    assert.equal(pausedBefore.remainingMs, 45 * 60000);

    // Paused AFTER breach still reports breached matching backend COALESCE(sla_paused_at, NOW()) >= due_at
    const pausedAfterBreach = getMilestoneState(
        { sla_policy_id: 'p1', status: 'waiting_client', sla_paused_at: '2026-12-10T11:50:00.000Z' },
        pastDue,
        null,
        120,
        baseNow
    );
    assert.equal(pausedAfterBreach.state, 'breached');

    // Completed milestones classify met vs late
    assert.equal(
        getMilestoneState(
            { sla_policy_id: 'p1', status: 'resolved' },
            dueLater,
            '2026-12-10T11:55:00.000Z',
            120,
            baseNow
        ).state,
        'completed_on_time'
    );
    assert.equal(
        getMilestoneState(
            { sla_policy_id: 'p1', status: 'resolved' },
            pastDue,
            '2026-12-10T11:55:00.000Z',
            120,
            baseNow
        ).state,
        'completed_overdue'
    );

    // Authoritative list sla_status normalizes overdue -> breached
    assert.equal(deriveOverallSlaState({ sla_status: 'overdue' }), 'breached');
    assert.equal(formatDurationMinutes(150), '2h 30m');
});

test('Ticket progress tracker uses history and distinguishes skipped optional stages from completed', () => {
    const directClosedTicket = {
        status: 'closed',
        review_status: 'approved',
        created_at: '2026-12-10T10:00:00.000Z',
        assigned_to: 'u1',
        assigned_at: '2026-12-10T10:05:00.000Z',
        resolved_at: '2026-12-10T11:00:00.000Z',
        closed_at: '2026-12-10T11:10:00.000Z'
    };
    const timelineNoPendingUser = [
        { action: 'ticket_created', created_at: '2026-12-10T10:00:00.000Z' },
        { action: 'ticket_assigned', created_at: '2026-12-10T10:05:00.000Z' },
        { action: 'ticket_status_changed', status: 'in_progress', created_at: '2026-12-10T10:10:00.000Z' },
        { action: 'ticket_resolved', status: 'resolved', created_at: '2026-12-10T11:00:00.000Z' },
        { action: 'ticket_review_approved', created_at: '2026-12-10T11:05:00.000Z' },
        { action: 'ticket_closed', status: 'closed', created_at: '2026-12-10T11:10:00.000Z' }
    ];

    const stages = buildStageModel(directClosedTicket, timelineNoPendingUser);
    assert.equal(stages[0].state, 'completed');
    assert.equal(stages[1].state, 'completed');
    assert.equal(stages[2].state, 'completed');
    assert.equal(stages[3].state, 'skipped');
    assert.equal(stages[3].subLabel, 'Not needed');
    assert.equal(stages[3].timestamp, null);
    assert.equal(stages[4].state, 'completed');
    assert.equal(stages[5].state, 'completed');
    assert.equal(stages[6].state, 'completed');

    const reworkStages = buildStageModel(
        { status: 'reopened', review_status: 'rework_requested', assigned_to: 'u1', created_at: '2026-12-10T10:00:00.000Z' },
        []
    );
    assert.equal(reworkStages[2].state, 'rework');
    assert.equal(reworkStages[2].subLabel, 'Rework requested');
});

test('API error handling formats validation arrays, detects conflicts, and dispatches session expiry', async () => {
    assert.equal(
        formatTicketError({ errors: [{ path: ['priority'], message: 'Invalid option' }] }),
        'priority: Invalid option'
    );
    assert.equal(isVersionConflict({ code: 'VERSION_CONFLICT' }), true);
    assert.equal(isVersionConflict({ code: 'TICKET_ALREADY_ASSIGNED' }), true);
    assert.equal(isVersionConflict({ code: 'ACCESS_DENIED' }), false);

    const events = [];
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    const originalCustomEvent = globalThis.CustomEvent;

    globalThis.CustomEvent = class MockCustomEvent {
        constructor(type) { this.type = type; }
    };
    globalThis.window = {
        location: { origin: 'http://127.0.0.1:3030' },
        dispatchEvent: ev => events.push(ev.type)
    };
    globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ success: false, code: 'SESSION_EXPIRED', message: 'Expired' })
    });

    try {
        await assert.rejects(
            () => apiRequest('/tickets'),
            err => err instanceof ApiError && err.status === 401 && err.code === 'SESSION_EXPIRED'
        );
        assert.deepEqual(events, ['niteops:session-expired']);
    } finally {
        globalThis.window = originalWindow;
        globalThis.fetch = originalFetch;
        globalThis.CustomEvent = originalCustomEvent;
    }
});

