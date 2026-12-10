import React from 'react';

import { TICKET_STATUS_LABELS, formatTicketLabel } from './ticketUtils.js';

const statuses = [
    'new',
    'assigned',
    'in_progress',
    'waiting_client',
    'waiting_internal',
    'resolved',
    'reopened',
    'closed'
];

const queues = [
    'unassigned',
    'my_team',
    'other_teams',
    'assigned',
    'my_tickets',
    'pending_review',
    'in_progress',
    'waiting_client',
    'waiting_internal',
    'resolved',
    'reopened',
    'closed',
    'sla_at_risk',
    'sla_breached'
];

const queueLabels = {
    unassigned: 'Unassigned Tickets',
    my_team: 'My Team Tickets',
    other_teams: 'Assigned to Other Teams',
    assigned: 'Assigned',
    my_tickets: 'My Tickets',
    pending_review: 'Pending Approval',
    in_progress: 'In Progress',
    waiting_client: 'Pending User',
    waiting_internal: 'Waiting Internal',
    resolved: 'Resolved / Approval Queue',
    reopened: 'Reopened',
    closed: 'Closed',
    sla_at_risk: 'SLA At Risk',
    sla_breached: 'SLA Breached'
};

const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

export default function TicketFilters({
    filters,
    onChange,
    role,
    organizations = [],
    teams = [],
    organizationSearch = '',
    onOrganizationSearch,
    onOrganizationChange,
    onTeamChange,
    organizationsLoading = false,
    organizationsError = '',
    teamsLoading = false
}) {
    const isStaff = role === 'super_admin' ||
        role === 'administrator';
    const isTeamMember = role === 'team_member';
    const isSuperAdmin = role === 'super_admin';

    // Team members work a personal queue; Team Leads get shared/team queues.
    const queueOptions = isTeamMember
        ? queues.filter(queue => !['unassigned', 'my_tickets', 'my_team', 'other_teams', 'pending_review'].includes(queue))
        : isSuperAdmin
            ? queues.filter(queue => !['my_team', 'other_teams'].includes(queue))
            : queues.filter(queue => queue !== 'other_teams');

    function update(key, value) {
        onChange({ ...filters, [key]: value, page: 1 });
    }

    return (
        <div className="ticket-filters">
            <label className="management-search ticket-search">
                <span className="management-visually-hidden">Search tickets</span>
                <input
                    value={filters.search}
                    onChange={event => update('search', event.target.value)}
                    maxLength={250}
                    placeholder="Search ticket number, subject or requester"
                />
            </label>
            <label className="management-filter">
                <span>Status</span>
                <select value={filters.status} onChange={event => update('status', event.target.value)}>
                    <option value="all">All statuses</option>
                    {statuses.map(status => (
                        <option key={status} value={status}>
                            {TICKET_STATUS_LABELS[status] || formatTicketLabel(status)}
                        </option>
                    ))}
                </select>
            </label>
            <label className="management-filter">
                <span>Priority</span>
                <select value={filters.priority} onChange={event => update('priority', event.target.value)}>
                    <option value="all">All priorities</option>
                    {['low', 'medium', 'high', 'critical'].map(value => (
                        <option key={value} value={value}>{formatTicketLabel(value)}</option>
                    ))}
                </select>
            </label>
            <label className="management-filter">
                <span>Impact</span>
                <select value={filters.impact} onChange={event => update('impact', event.target.value)}>
                    <option value="all">All impacts</option>
                    {['low', 'medium', 'high'].map(value => (
                        <option key={value} value={value}>{formatTicketLabel(value)}</option>
                    ))}
                </select>
            </label>
            {(isStaff || isTeamMember) && (
                <label className="management-filter">
                    <span>Queue</span>
                    <select value={filters.queue} onChange={event => update('queue', event.target.value)}>
                        <option value="all">All queues</option>
                        {queueOptions.map(queue => (
                            <option key={queue} value={queue}>
                                {queueLabels[queue] || formatTicketLabel(queue)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <label className="management-field ticket-filter-text">
                <span>Category</span>
                <input
                    value={filters.category}
                    onChange={event => update('category', event.target.value)}
                    maxLength={100}
                    placeholder="Any category"
                />
            </label>
            {isStaff && (
                <>
                    <label className="management-field ticket-filter-text">
                        <span>Assigned to (user ID)</span>
                        <input
                            value={filters.assignedTo}
                            onChange={event => update('assignedTo', event.target.value)}
                            pattern={uuidPattern}
                            title="Enter a valid user ID"
                            placeholder="Optional UUID"
                        />
                    </label>
                    <label className="management-field ticket-filter-text">
                        <span>Requester ID</span>
                        <input
                            value={filters.createdBy}
                            onChange={event => update('createdBy', event.target.value)}
                            pattern={uuidPattern}
                            title="Enter a valid user ID"
                            placeholder="Optional UUID"
                        />
                    </label>
                </>
            )}
            {isSuperAdmin && (
                <>
                    <label className="management-field ticket-filter-text">
                        <span>Search organizations</span>
                        <input
                            type="search"
                            value={organizationSearch}
                            onChange={event => onOrganizationSearch(event.target.value)}
                            maxLength={200}
                            placeholder="Search by name or code"
                        />
                    </label>
                    <label className="management-filter">
                        <span>Organization</span>
                        <select
                            value={filters.organizationId}
                            onChange={event => onOrganizationChange(event.target.value)}
                            disabled={organizationsLoading}
                        >
                            <option value="">All organizations</option>
                            {organizations.map(organization => (
                                <option key={organization.id} value={organization.id}>
                                    {organization.name} ({organization.code})
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Support team</span>
                        <select
                            value={filters.teamId || ''}
                            onChange={event => onTeamChange?.(event.target.value)}
                            disabled={teamsLoading}
                        >
                            <option value="">All teams</option>
                            {teams.map(team => (
                                <option key={team.id} value={team.id}>
                                    {team.name}{filters.organizationId ? '' : ` — ${team.organization_name}`}
                                </option>
                            ))}
                        </select>
                    </label>
                    {organizationsError && (
                        <p className="ticket-error ticket-filter-error" role="alert">
                            {organizationsError}
                        </p>
                    )}
                    {organizationsLoading && (
                        <p className="ticket-inline-status ticket-filter-status" role="status">
                            Searching organizations…
                        </p>
                    )}
                </>
            )}
            <label className="management-filter">
                <span>Sort by</span>
                <select value={filters.sortBy} onChange={event => update('sortBy', event.target.value)}>
                    <option value="createdAt">Created date</option>
                    <option value="updatedAt">Last updated</option>
                    <option value="ticketNumber">Ticket number</option>
                    <option value="subject">Subject</option>
                    <option value="priority">Priority</option>
                    <option value="impact">Impact</option>
                    <option value="status">Status</option>
                </select>
            </label>
            <label className="management-filter">
                <span>Order</span>
                <select value={filters.sortOrder} onChange={event => update('sortOrder', event.target.value)}>
                    <option value="desc">Newest first</option>
                    <option value="asc">Oldest first</option>
                </select>
            </label>
            <label className="management-filter">
                <span>Page size</span>
                <select value={filters.limit} onChange={event => update('limit', Number(event.target.value))}>
                    {[10, 20, 50, 100].map(limit => <option key={limit} value={limit}>{limit}</option>)}
                </select>
            </label>
        </div>
    );
}
