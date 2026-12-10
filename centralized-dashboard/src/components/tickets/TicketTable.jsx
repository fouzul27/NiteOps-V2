import React from 'react';
import DataTable from '../management/DataTable.jsx';
import TicketPriorityBadge from './TicketPriorityBadge.jsx';
import TicketSLA from './TicketSLA.jsx';
import TicketStatusBadge from './TicketStatusBadge.jsx';
import {
    formatTicketDate,
    formatTicketLabel
} from './ticketUtils.js';

const sortableColumns = [
    ['ticketNumber', 'Ticket'],
    ['subject', 'Subject'],
    ['priority', 'Priority'],
    ['impact', 'Impact'],
    ['status', 'Status'],
    ['createdAt', 'Created'],
    ['updatedAt', 'Last updated']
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
    const isTeamLead = user?.role === 'administrator';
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
        ...(user?.role === 'super_admin' ? [{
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
        ...(!isClient ? [{
            key: 'creator_name',
            label: 'Client',
            render: row => row.creator_name || '—'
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
            label: 'Assigned team',
            render: row => row.team_name
                || (isClient ? 'Pending team assignment' : 'Unassigned (Shared)')
        },
        ...(!isClient ? [{
            key: 'assignee_name',
            label: 'Assigned staff',
            render: row => row.assignee_name || 'Unassigned'
        }] : []),
        {
            key: 'created_at',
            label: heading('createdAt', labels.createdAt),
            render: row => formatTicketDate(row.created_at)
        },
        {
            key: 'updated_at',
            label: heading('updatedAt', labels.updatedAt),
            render: row => formatTicketDate(row.updated_at)
        },
        ...(!isClient ? [{
            key: 'sla_status',
            label: 'SLA',
            render: row => <TicketSLA ticket={row} compact />
        }] : []),
        {
            key: 'view',
            label: 'Action',
            render: row => {
                const isUnassigned = !row.team_id && !row.assigned_to;
                const isOtherTeam = isTeamLead && row.team_id && row.team_id !== user?.teamId;
                const canQuickAssign = isTeamLead && isUnassigned &&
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
                            {canQuickAssign || isOtherTeam ? 'View' : 'View ticket'}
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
            emptyMessage="No tickets match these filters."
            onRowClick={row => onOpen(row.id)}
            getRowLabel={row => `View ticket ${row.ticket_number}: ${row.subject}`}
        />
    );
}
