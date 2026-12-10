import React from 'react';
import DataTable from '../management/DataTable.jsx';
import TicketPriorityBadge from './TicketPriorityBadge.jsx';
import TicketSLA from './TicketSLA.jsx';
import TicketStatusBadge from './TicketStatusBadge.jsx';
import { formatTicketDate } from './ticketUtils.js';

const sortableColumns = [
    ['ticketNumber', 'Ticket ID'],
    ['subject', 'Subject'],
    ['priority', 'Priority'],
    ['status', 'Status'],
    ['updatedAt', 'Last update']
];

export default function TicketTable({
    tickets,
    loading,
    sortBy,
    sortOrder,
    onSort,
    onOpen,
    user,
    onQuickAssign
}) {
    const isAdmin = user?.role === 'administrator';
    const isStaff = user?.role === 'super_admin' || isAdmin;
    const isClient = user?.role === 'client';

    function heading(key, label) {
        const active = sortBy === key;

        return (
            <button
                type="button"
                className="ticket-sort-button"
                onClick={() => onSort(key)}
                aria-label={`Sort by ${label}${active ? `, currently ${sortOrder === 'asc' ? 'ascending' : 'descending'}` : ''}`}
                aria-pressed={active}
            >
                {label}
                {active && <span aria-hidden="true">{sortOrder === 'asc' ? ' ↑' : ' ↓'}</span>}
            </button>
        );
    }

    const labels = Object.fromEntries(sortableColumns);
    const columns = [
        {
            key: 'ticket_number',
            label: heading('ticketNumber', labels.ticketNumber),
            render: row => (
                <span className="ticket-number">#{row.ticket_number}</span>
            )
        },
        {
            key: 'subject',
            label: heading('subject', labels.subject),
            render: row => (
                <button
                    type="button"
                    className="ticket-subject-button"
                    onClick={event => {
                        event.stopPropagation();
                        onOpen(row.id);
                    }}
                >
                    {row.subject}
                </button>
            )
        },
        ...(!isClient ? [{
            key: 'creator_name',
            label: 'Requester',
            render: row => row.creator_name || '—'
        }] : []),
        ...(isStaff ? [{
            key: 'organization_name',
            label: 'Organization',
            render: row => (
                <span>
                    {row.organization_name || '—'}
                    {row.organization_code && (
                        <small className="ticket-table-secondary">
                            {row.organization_code}
                        </small>
                    )}
                </span>
            )
        }] : []),
        {
            key: 'priority',
            label: heading('priority', labels.priority),
            render: row => <TicketPriorityBadge priority={row.priority} />
        },
        {
            key: 'status',
            label: heading('status', labels.status),
            render: row => <TicketStatusBadge status={row.status} reviewStatus={row.review_status} />
        },
        {
            key: 'team_name',
            label: 'Support team',
            render: row => row.team_name
                || (isClient ? 'Pending assignment' : 'Unassigned (Shared)')
        },
        ...(!isClient ? [{
            key: 'assignee_name',
            label: 'Assigned technician',
            render: row => row.assignee_name || 'Unassigned'
        }] : []),
        {
            key: 'sla_status',
            label: 'SLA',
            render: row => <TicketSLA ticket={row} compact />
        },
        {
            key: 'updated_at',
            label: heading('updatedAt', labels.updatedAt),
            render: row => formatTicketDate(row.updated_at)
        },
        {
            key: 'view',
            label: 'Action',
            render: row => {
                const isUnassigned = !row.team_id && !row.assigned_to;
                const isOtherTeam = isAdmin && row.team_id && row.team_id !== user?.teamId;
                const canQuickAssign = isAdmin && isUnassigned &&
                    !['resolved', 'closed'].includes(row.status) && onQuickAssign;

                return (
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                        {canQuickAssign && (
                            <button
                                type="button"
                                className="management-button primary compact"
                                onClick={event => {
                                    event.stopPropagation();
                                    onQuickAssign(row);
                                }}
                            >
                                Assign
                            </button>
                        )}
                        {isOtherTeam && (
                            <span className="ticket-table-secondary" title={`Owned by ${row.team_name || 'another team'}`}>
                                Read-only
                            </span>
                        )}
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={event => {
                                event.stopPropagation();
                                onOpen(row.id);
                            }}
                            aria-label={`View ticket ${row.ticket_number}`}
                        >
                            View
                        </button>
                    </div>
                );
            }
        }
    ];

    return (
        <DataTable
            columns={columns}
            rows={tickets}
            loading={loading}
            emptyMessage="No tickets match the current filters."
            onRowClick={row => onOpen(row.id)}
            getRowLabel={row => `Open ticket ${row.ticket_number}: ${row.subject}`}
        />
    );
}
