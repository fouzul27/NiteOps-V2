import { getRoleLabel, isValidRole } from '../../config/roles.js';

export function formatTicketError(error) {
    if (Array.isArray(error?.errors) && error.errors.length > 0) {
        return error.errors.map(item => {
            const path = Array.isArray(item.path)
                ? item.path.join('.')
                : item.path;
            return path
                ? `${path}: ${item.message}`
                : item.message;
        }).filter(Boolean).join(' ');
    }

    if (
        error?.message &&
        error.message !== 'Request failed.'
    ) {
        return error.message;
    }

    if (error?.code) {
        return error.code.replaceAll('_', ' ').toLowerCase();
    }

    return 'The request could not be completed.';
}

export function isVersionConflict(error) {
    return error?.code === 'VERSION_CONFLICT' ||
        error?.code === 'TICKET_ALREADY_ASSIGNED';
}

export function formatTicketDate(value) {
    if (!value) return '—';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    return new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date);
}

// Centralized frontend presentation mapping matching Phase 3 UI/UX guidelines
// while preserving canonical backend values on all API requests.
export const TICKET_STATUS_LABELS = Object.freeze({
    new: 'Open',
    assigned: 'Assigned',
    in_progress: 'In Progress',
    resolving: 'In Progress',
    waiting_client: 'Pending User',
    waiting_internal: 'Waiting Internal',
    resolved: 'Pending Approval',
    reopened: 'Reopened',
    closed: 'Closed'
});

export function formatTicketStatus(status, reviewStatus = null) {
    if (status === 'resolved') {
        if (reviewStatus === 'approved') {
            return 'Resolved';
        }
        if (reviewStatus === 'rework_requested') {
            return 'Rework Requested';
        }
        // Backend treats null or 'pending_review' on resolved tickets identically as awaiting review.
        return 'Pending Approval';
    }
    return TICKET_STATUS_LABELS[status] || formatTicketLabel(status);
}

export function getTicketStatusTone(status, reviewStatus = null) {
    switch (status) {
        case 'new':
            return 'info';
        case 'assigned':
            return 'cyan';
        case 'in_progress':
        case 'resolving':
            return 'primary';
        case 'waiting_client':
            return 'pending-user';
        case 'waiting_internal':
            return 'muted';
        case 'resolved':
            return reviewStatus === 'approved' ? 'success' : 'warning';
        case 'reopened':
            return 'danger';
        case 'closed':
            return 'muted';
        default:
            return 'muted';
    }
}

export function formatTicketLabel(value) {
    if (!value) return '—';
    const label = String(value).replaceAll('_', ' ');
    return label.charAt(0).toUpperCase() + label.slice(1);
}

export function formatRoleLabel(role) {
    return isValidRole(role) ? getRoleLabel(role) : formatTicketLabel(role);
}

export function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) {
        return `${(value / 1024).toFixed(1)} KiB`;
    }
    return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

export function formatDurationMinutes(minutes) {
    if (!Number.isFinite(minutes) || minutes <= 0) return '—';
    if (minutes < 60) return `${Math.round(minutes)}m`;
    const hours = Math.floor(minutes / 60);
    const remMinutes = Math.round(minutes % 60);
    if (hours < 24) {
        return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
    }
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatRemainingMs(diffMs) {
    if (!Number.isFinite(diffMs)) return '—';
    const absMinutes = Math.max(1, Math.round(Math.abs(diffMs) / 60000));
    const formatted = formatDurationMinutes(absMinutes);
    return diffMs < 0 ? `Breached by ${formatted}` : `${formatted} remaining`;
}

export function getMilestoneState(ticket, deadline, completedAt, targetMinutes, now = Date.now()) {
    if (!ticket?.sla_policy_id || !deadline) {
        return { state: 'not_configured', remainingMs: null };
    }

    const deadlineMs = new Date(deadline).getTime();
    if (Number.isNaN(deadlineMs)) {
        return { state: 'not_configured', remainingMs: null };
    }

    if (completedAt) {
        const completedMs = new Date(completedAt).getTime();
        if (Number.isNaN(completedMs)) {
            return { state: 'completed', remainingMs: null };
        }
        return {
            state: completedMs <= deadlineMs ? 'completed_on_time' : 'completed_overdue',
            remainingMs: null
        };
    }

    if (['resolved', 'closed'].includes(ticket.status)) {
        return { state: 'completed', remainingMs: null };
    }

    const pausedMs = ticket.sla_paused_at ? new Date(ticket.sla_paused_at).getTime() : NaN;
    const isPaused = !Number.isNaN(pausedMs);
    const effectiveNow = isPaused ? pausedMs : now;
    const remainingMs = deadlineMs - effectiveNow;

    if (remainingMs <= 0) {
        return { state: 'breached', remainingMs };
    }

    if (isPaused) {
        return { state: 'paused', remainingMs };
    }

    const warningPct = Number(ticket.sla_warning_percentage);
    if (
        Number.isFinite(targetMinutes) &&
        targetMinutes > 0 &&
        Number.isFinite(warningPct) &&
        warningPct > 0 &&
        warningPct < 100
    ) {
        const totalMs = targetMinutes * 60000;
        const warningThresholdRemainingMs = totalMs * (1 - warningPct / 100);
        if (remainingMs <= warningThresholdRemainingMs) {
            return { state: 'at_risk', remainingMs };
        }
    }

    return { state: 'on_track', remainingMs };
}

export function deriveOverallSlaState(ticket, now = Date.now()) {
    if (!ticket) return 'not_configured';
    if (ticket.sla_status) {
        return ticket.sla_status === 'overdue' ? 'breached' : ticket.sla_status;
    }
    if (['resolved', 'closed'].includes(ticket.status)) return 'completed';
    if (!ticket.sla_policy_id) return 'not_configured';

    const firstResp = getMilestoneState(
        ticket,
        ticket.first_response_due_at,
        ticket.first_response_at,
        Number(ticket.sla_first_response_minutes),
        now
    );
    const resolution = getMilestoneState(
        ticket,
        ticket.resolution_due_at,
        ticket.resolved_at,
        Number(ticket.sla_resolution_minutes),
        now
    );

    const states = [firstResp.state, resolution.state];
    if (states.includes('breached') || states.includes('overdue')) return 'breached';
    if (states.includes('paused')) return 'paused';
    if (states.includes('at_risk')) return 'at_risk';
    if (states.includes('on_track')) return 'on_track';
    if (states.every(s => s === 'completed_on_time' || s === 'completed_overdue' || s === 'completed')) {
        return states.includes('completed_overdue') ? 'breached' : 'completed';
    }
    return 'not_configured';
}

export const SLA_STATE_LABELS = Object.freeze({
    completed: 'Completed',
    not_configured: 'Not configured',
    breached: 'Breached',
    paused: 'Paused',
    at_risk: 'At Risk',
    on_track: 'On Track',
    overdue: 'Breached',
    completed_on_time: 'Met Target',
    completed_overdue: 'Completed Late'
});

export const TRACKER_STAGES = Object.freeze([
    { key: 'new', label: 'Open' },
    { key: 'assigned', label: 'Assigned' },
    { key: 'in_progress', label: 'In Progress' },
    { key: 'waiting_client', label: 'Pending User' },
    { key: 'pending_approval', label: 'Pending Approval' },
    { key: 'resolved', label: 'Resolved' },
    { key: 'closed', label: 'Closed' }
]);

export function buildStageModel(ticket, timeline) {
    const events = Array.isArray(timeline) ? timeline : [];
    let lastReopenIndex = -1;
    for (let index = events.length - 1; index >= 0; index--) {
        if (events[index]?.action === 'ticket_reopened') {
            lastReopenIndex = index;
            break;
        }
    }

    const currentCycle = lastReopenIndex >= 0
        ? events.slice(lastReopenIndex + 1)
        : events;

    const hasTimeline = events.length > 0;
    const assignedEvent = events.find(event => event.action === 'ticket_assigned');
    const inProgressEvent = currentCycle.find(
        event => event.status === 'in_progress' || event.status === 'resolving'
    );
    const pendingUserEvent = currentCycle.find(event => event.status === 'waiting_client');
    const resolvedEvent = currentCycle.find(
        event => event.action === 'ticket_resolved' || event.status === 'resolved'
    );
    const reviewApprovedEvent = currentCycle.find(event => event.action === 'ticket_review_approved');

    const hasAssigned = Boolean(
        ticket.assigned_at || ticket.assigned_to || ticket.team_id || assignedEvent
    );
    const hadInProgress = Boolean(
        inProgressEvent ||
        ticket.status === 'in_progress' ||
        ticket.status === 'resolving' ||
        (!hasTimeline && ticket.first_response_at)
    );
    const hadPendingUser = Boolean(pendingUserEvent || ticket.status === 'waiting_client');
    const hadPendingApproval = Boolean(
        ticket.resolved_at || resolvedEvent || ticket.reviewed_at || ticket.status === 'resolved'
    );
    const hadApprovedResolution = Boolean(
        ticket.review_status === 'approved' || reviewApprovedEvent
    );

    const timestamps = {
        new: ticket.created_at || null,
        assigned: ticket.assigned_at || assignedEvent?.created_at || null,
        in_progress: inProgressEvent?.created_at || null,
        waiting_client: pendingUserEvent?.created_at || null,
        pending_approval: resolvedEvent?.created_at || ticket.resolved_at || null,
        resolved: hadApprovedResolution
            ? (reviewApprovedEvent?.created_at || ticket.reviewed_at || ticket.resolved_at || null)
            : null,
        closed: ticket.closed_at || null
    };

    const status = ticket.status;
    let activeIndex = 0;
    let mode = 'normal';

    if (status === 'new') {
        activeIndex = 0;
    } else if (status === 'assigned') {
        activeIndex = 1;
    } else if (status === 'in_progress' || status === 'resolving') {
        activeIndex = 2;
    } else if (status === 'waiting_internal') {
        mode = 'paused';
        activeIndex = 2;
    } else if (status === 'waiting_client') {
        mode = 'paused';
        activeIndex = 3;
    } else if (status === 'reopened') {
        mode = 'rework';
        activeIndex = 2;
    } else if (status === 'resolved') {
        activeIndex = ticket.review_status === 'approved' ? 5 : 4;
    } else if (status === 'closed') {
        activeIndex = 6;
    }

    const stageOccurred = [
        true,
        hasAssigned,
        hadInProgress,
        hadPendingUser,
        hadPendingApproval,
        hadApprovedResolution,
        status === 'closed'
    ];

    return TRACKER_STAGES.map((stage, index) => {
        let state = 'pending';
        let subLabel = 'Pending';

        if (status === 'closed') {
            if (index === 6) {
                state = 'completed';
                subLabel = 'Finalized';
            } else if (stageOccurred[index]) {
                state = 'completed';
                subLabel = 'Completed';
            } else {
                state = 'skipped';
                subLabel = index === 3 ? 'Not needed' : 'Skipped';
            }
        } else if (mode === 'rework') {
            if (index === 0 || (index === 1 && hasAssigned)) {
                state = 'completed';
                subLabel = 'Completed';
            } else if (index === 1) {
                state = 'skipped';
                subLabel = 'Skipped';
            } else if (index === 2) {
                state = 'rework';
                subLabel = ticket.review_status === 'rework_requested'
                    ? 'Rework requested'
                    : 'Reopened';
            }
        } else if (mode === 'paused') {
            if (index < activeIndex) {
                if (stageOccurred[index]) {
                    state = 'completed';
                    subLabel = 'Completed';
                } else {
                    state = 'skipped';
                    subLabel = index === 3 ? 'Not needed' : 'Skipped';
                }
            } else if (index === activeIndex) {
                state = 'paused';
                subLabel = formatTicketStatus(status, ticket.review_status);
            }
        } else if (index < activeIndex) {
            if (stageOccurred[index]) {
                state = 'completed';
                subLabel = 'Completed';
            } else {
                state = 'skipped';
                subLabel = index === 3 ? 'Not needed' : 'Skipped';
            }
        } else if (index === activeIndex) {
            state = 'current';
            subLabel = index === 4
                ? 'Awaiting approval'
                : index === 5
                    ? 'Approved'
                    : 'Current stage';
        }

        const timestamp = (state === 'pending' || state === 'skipped')
            ? null
            : timestamps[stage.key];

        return {
            ...stage,
            index,
            state,
            subLabel,
            timestamp
        };
    });
}
