// Role-based access policy.
//
// Four roles exist. The stored value 'administrator' is presented to
// users as "Team Lead"; it is kept as the stored value so existing
// data, tokens and integrations keep working.
//
//   super_admin   platform operator, spans every organization
//   administrator Team Lead: runs one support team (an organization)
//   team_member   works only the tickets its Team Lead assigns
//   client        raises and follows its own tickets
//
// Every decision in this file is default-deny: an unknown role gets
// no access. Services must use these helpers instead of writing
// "client, else staff" branches, which would silently grant a new
// role staff-level access.

export const ROLES = Object.freeze({
    SUPER_ADMIN: 'super_admin',
    TEAM_LEAD: 'administrator',
    TEAM_MEMBER: 'team_member',
    CLIENT: 'client'
});

export const ROLE_LABELS = Object.freeze({
    super_admin: 'Super Admin',
    administrator: 'Team Lead',
    team_member: 'Team Member',
    client: 'Client'
});

export const ALL_ROLES = Object.freeze(
    Object.values(ROLES)
);

// Roles that belong to one organization's support team.
export const TEAM_ROLES = Object.freeze([
    ROLES.TEAM_LEAD,
    ROLES.TEAM_MEMBER
]);

// Roles that may be assigned a ticket.
export const ASSIGNABLE_ROLES = TEAM_ROLES;

// Roles that can read internal (staff-only) ticket content.
const INTERNAL_CONTENT_ROLES = Object.freeze([
    ROLES.SUPER_ADMIN,
    ROLES.TEAM_LEAD,
    ROLES.TEAM_MEMBER
]);


export function isKnownRole(role) {
    return ALL_ROLES.includes(role);
}

export function isTeamMember(role) {
    return role === ROLES.TEAM_MEMBER;
}

export function isClient(role) {
    return role === ROLES.CLIENT;
}

export function canReadInternalContent(role) {
    return INTERNAL_CONTENT_ROLES.includes(role);
}


function accessError(message) {
    const error = new Error(message);
    error.code = 'ACCESS_DENIED';
    return error;
}


function actorTeamId(actor) {
    return actor?.team_id ?? actor?.teamId ?? null;
}

// SQL condition restricting which ticket rows a role may read.
//
//   Super Admin              null (optional org/team filters applied by caller)
//   Team Lead                organization shared queue + own-team tickets
//                            (caller applies t.organization_id = scope.organizationId)
//   Client                   only tickets they created inside their organization
//   Team Member              only tickets assigned to them in their support team
//   anything else            access denied
//
// `parameter` registers a value and returns its placeholder.
export function ticketAccessCondition(
    actor,
    parameter,
    alias = 't'
) {
    const teamId = actorTeamId(actor);

    switch (actor?.role) {

        case ROLES.SUPER_ADMIN:
            return null;

        case ROLES.TEAM_LEAD:
            if (!actor?.organization_id || !teamId) {
                throw accessError('Ticket access denied');
            }
            return `${alias}.organization_id = ${parameter(actor.organization_id)} AND (${alias}.team_id IS NULL OR ${alias}.team_id = ${parameter(teamId)})`;

        case ROLES.CLIENT:
            if (!actor?.organization_id) {
                throw accessError('Ticket access denied');
            }
            return `${alias}.organization_id = ${parameter(actor.organization_id)} AND ${alias}.created_by = ${parameter(actor.id)}`;

        case ROLES.TEAM_MEMBER:
            if (!teamId) {
                throw accessError('Ticket access denied');
            }
            return `${alias}.team_id = ${parameter(teamId)} AND ${alias}.assigned_to = ${parameter(actor.id)}`;

        default:
            throw accessError('Ticket access denied');
    }
}


// In-memory twin of operational write ownership for rows that are already
// loaded, such as a ticket locked FOR UPDATE inside a transaction.
// Note: initial shared-queue assignment (ticket.team_id === null) is handled
// explicitly in assignTicket with allowSharedClaim.
export function actorOwnsTicket(actor, ticket) {
    const teamId = actorTeamId(actor);

    switch (actor?.role) {

        case ROLES.SUPER_ADMIN:
            return true;

        case ROLES.TEAM_LEAD:
            return Boolean(teamId && ticket?.team_id && teamId === ticket.team_id);

        case ROLES.CLIENT:
            return Boolean(
                actor?.organization_id &&
                ticket?.organization_id === actor.organization_id &&
                ticket.created_by === actor.id
            );

        case ROLES.TEAM_MEMBER:
            return Boolean(
                teamId &&
                ticket?.team_id &&
                teamId === ticket.team_id &&
                ticket.assigned_to === actor.id
            );

        default:
            return false;
    }
}

export function actorCanReadInternalTicketContent(actor, ticket) {
    const teamId = actorTeamId(actor);

    switch (actor?.role) {
        case ROLES.SUPER_ADMIN:
            return true;

        case ROLES.TEAM_LEAD:
            return Boolean(
                actor?.organization_id &&
                ticket?.organization_id === actor.organization_id &&
                teamId &&
                ticket?.team_id &&
                teamId === ticket.team_id
            );

        case ROLES.TEAM_MEMBER:
            return Boolean(
                actor?.organization_id &&
                ticket?.organization_id === actor.organization_id &&
                teamId &&
                ticket?.team_id &&
                teamId === ticket.team_id &&
                ticket.assigned_to === actor.id
            );

        default:
            return false;
    }
}


// Statuses a Team Member may move a ticket to.
//
//   Assigned          the starting state, set by the Team Lead
//   In Progress       work has started
//   Resolving         the issue is being investigated or fixed
//   Waiting Client    awaiting additional details from the requester
//   Waiting Internal  awaiting internal dependency or escalation
//   Completed         stored as 'resolved'; the Team Lead reviews it
//                     and manages final closure
export const TEAM_MEMBER_TARGET_STATUSES = Object.freeze([
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'resolved'
]);
