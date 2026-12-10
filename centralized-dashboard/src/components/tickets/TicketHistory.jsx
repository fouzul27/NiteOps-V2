import React, { useEffect, useState } from 'react';
import Pagination from '../management/Pagination.jsx';
import { listTicketTimeline } from '../../api/tickets.js';
import {
    formatRoleLabel,
    formatTicketDate,
    formatTicketError,
    formatTicketLabel,
    formatTicketStatus
} from './ticketUtils.js';

const pageSize = 25;

function describeTimelineEvent(item) {
    switch (item.action) {
        case 'ticket_created':
            return 'Ticket created (Open)';

        case 'ticket_assigned': {
            const parts = [];
            if (item.assignee_name) parts.push(`to ${item.assignee_name}`);
            if (item.assigned_team_name) parts.push(`(${item.assigned_team_name})`);
            return parts.length > 0
                ? `Assigned ${parts.join(' ')}`
                : 'Ticket assigned';
        }

        case 'ticket_status_changed':
            if (item.previous_status && item.status) {
                return `Status changed from ${formatTicketStatus(item.previous_status)} to ${formatTicketStatus(item.status)}`;
            }
            return item.status
                ? `Status updated to ${formatTicketStatus(item.status)}`
                : 'Status updated';

        case 'ticket_resolved':
            return 'Resolution submitted (Pending Approval)';

        case 'ticket_review_approved':
            return 'Resolution approved by Service Desk Admin';

        case 'ticket_reopened':
            return item.review_status === 'rework_requested'
                ? 'Returned for rework (Reopened)'
                : 'Ticket reopened';

        case 'ticket_closed':
            return 'Ticket closed (final)';

        case 'ticket_public_reply':
            return 'Public reply posted';

        case 'ticket_attachments_uploaded':
            return 'Attachments uploaded';

        case 'ticket_updated':
            return 'Ticket details updated';

        default:
            return formatTicketLabel(item.action);
    }
}

export default function TicketHistory({
    ticketId,
    refreshKey,
    onTimelineLoaded
}) {
    const [page, setPage] = useState(1);
    const [timeline, setTimeline] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');

        listTicketTimeline(
            ticketId,
            { page, limit: pageSize, sortOrder: 'asc' },
            controller.signal
        ).then(response => {
            const data = response?.data;
            if (!Array.isArray(data?.timeline) || !data.pagination) {
                throw new Error('The ticket timeline service returned an invalid response.');
            }
            setTimeline(data.timeline);
            setPagination(data.pagination);
            if (page === 1 && onTimelineLoaded) {
                onTimelineLoaded(data.timeline);
            }
        }).catch(requestError => {
            if (requestError.name !== 'AbortError') {
                setError(formatTicketError(requestError));
            }
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });

        return () => controller.abort();
    }, [ticketId, page, refreshKey, onTimelineLoaded]);

    return (
        <section className="ticket-panel" aria-labelledby="ticket-history-heading">
            <div className="ticket-section-heading">
                <div>
                    <h2 id="ticket-history-heading">Ticket activity timeline</h2>
                    <p className="ticket-panel-description">
                        Chronological status updates, assignment changes, public remarks, and lifecycle events.
                    </p>
                </div>
            </div>
            {error && <p className="ticket-error" role="alert">{error}</p>}
            {loading && timeline.length === 0 ? (
                <div className="niteops-skeleton-group" role="status" aria-label="Loading activity timeline" style={{ marginTop: '14px' }}>
                    <span className="niteops-skeleton h-md w-70" />
                    <span className="niteops-skeleton h-md w-90" />
                    <span className="niteops-skeleton h-md w-50" />
                </div>
            ) : timeline.length === 0 ? (
                <p className="ticket-empty">No activity history is available.</p>
            ) : (
                <ol className="ticket-timeline-list">
                    {timeline.map(item => (
                        <li className="ticket-timeline-item" key={item.id}>
                            <span className="ticket-timeline-dot" aria-hidden="true" />
                            <div className="ticket-timeline-body">
                                <div className="ticket-timeline-row">
                                    <strong>{describeTimelineEvent(item)}</strong>
                                    <time dateTime={item.created_at}>
                                        {formatTicketDate(item.created_at)}
                                    </time>
                                </div>
                                <div className="ticket-timeline-actor">
                                    <span>
                                        {item.actor_name
                                            ? `${item.actor_name} (${formatRoleLabel(item.actor_role)})`
                                            : formatRoleLabel(item.actor_role)}
                                    </span>
                                </div>
                                {item.public_remark && (
                                    <p className="ticket-timeline-remark public">
                                        <span className="ticket-visibility-label">Public update</span>
                                        <span>{item.public_remark}</span>
                                    </p>
                                )}
                                {item.internal_note && (
                                    <p className="ticket-timeline-remark internal">
                                        <span className="ticket-visibility-label">Internal note</span>
                                        <span>{item.internal_note}</span>
                                    </p>
                                )}
                            </div>
                        </li>
                    ))}
                </ol>
            )}
            {!loading && pagination && pagination.totalPages > 1 && (
                <Pagination
                    pagination={pagination}
                    onPageChange={setPage}
                />
            )}
        </section>
    );
}
