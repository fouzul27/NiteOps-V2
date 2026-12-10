import {
    ROLES,
    TEAM_MEMBER_TARGET_STATUSES
} from './roles.js';

export const TICKET_TRANSITIONS = Object.freeze({
    new: Object.freeze([
        'assigned'
    ]),

    assigned: Object.freeze([
        'in_progress'
    ]),

    in_progress: Object.freeze([
        'resolving',
        'waiting_client',
        'waiting_internal',
        'resolved'
    ]),

    resolving: Object.freeze([
        'in_progress',
        'waiting_client',
        'waiting_internal',
        'resolved'
    ]),

    waiting_client: Object.freeze([
        'in_progress',
        'resolving',
        'resolved'
    ]),

    waiting_internal: Object.freeze([
        'in_progress',
        'resolving',
        'resolved'
    ]),

    resolved: Object.freeze([
        'reopened',
        'closed'
    ]),

    reopened: Object.freeze([
        'in_progress'
    ]),

    closed: Object.freeze([])
});


// Which target statuses each role may request. Roles not listed here
// have no transition rights at all (default deny). Clients may reopen
// resolved tickets before final closure, but may never close tickets.
const CLIENT_TARGETS = Object.freeze([
    'reopened'
]);

function roleMayTransitionTo(role, nextStatus) {

    switch (role) {

        // Team Lead: full workflow control.
        case ROLES.TEAM_LEAD:
            return true;

        // Team Member: progress updates, waiting states, and resolution
        // submission on assigned tickets only. Final closure and reopening
        // remain restricted from Team Members.
        case ROLES.TEAM_MEMBER:
            return TEAM_MEMBER_TARGET_STATUSES
                .includes(nextStatus);

        case ROLES.CLIENT:
            return CLIENT_TARGETS.includes(nextStatus);

        default:
            return false;
    }
}


function lifecycleError(code, message) {

    const error = new Error(message);

    error.code = code;

    return error;
}


export function canTransition(
    currentStatus,
    nextStatus
) {

    if (!Object.hasOwn(
        TICKET_TRANSITIONS,
        currentStatus
    )) {
        return false;
    }

    return TICKET_TRANSITIONS[
        currentStatus
    ].includes(nextStatus);
}


export function assertTicketTransition(
    currentStatus,
    nextStatus,
    role
) {

    if (![
        ROLES.TEAM_LEAD,
        ROLES.TEAM_MEMBER,
        ROLES.CLIENT
    ].includes(role)) {
        throw lifecycleError(
            'ACCESS_DENIED',
            'Invalid ticket management role'
        );
    }

    if (!roleMayTransitionTo(role, nextStatus)) {
        throw lifecycleError(
            'ACCESS_DENIED',
            role === ROLES.CLIENT
                ? 'Client cannot perform this transition'
                : 'This role cannot perform this transition'
        );
    }

    if (!canTransition(
        currentStatus,
        nextStatus
    )) {
        throw lifecycleError(
            'INVALID_TICKET_TRANSITION',
            `Cannot transition from ${currentStatus} to ${nextStatus}`
        );
    }

    return true;
}


export function getAllowedTransitions(
    currentStatus,
    role
) {

    if (!Object.hasOwn(
        TICKET_TRANSITIONS,
        currentStatus
    )) {
        return [];
    }

    const allowed = TICKET_TRANSITIONS[
        currentStatus
    ];

    return allowed.filter(
        status => roleMayTransitionTo(role, status)
    );
}


export function shouldPauseSla(ticket, nextStatus) {

    return Boolean(
        ticket.sla_policy_id &&
        ticket.resolution_due_at &&
        !ticket.resolved_at &&
        ticket.sla_pause_on_waiting_client &&
        !ticket.sla_paused_at &&
        nextStatus === 'waiting_client'
    );
}


export function shouldResumeSla(ticket, nextStatus) {

    return Boolean(
        ticket.sla_paused_at &&
        nextStatus !== 'waiting_client'
    );
}
