import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { getTicket } from '../../api/tickets.js';
import { NOTIFICATIONS_CHANGED_EVENT } from '../../api/notifications.js';
import TicketActions from './TicketActions.jsx';
import TicketAttachments from './TicketAttachments.jsx';
import TicketConversation from './TicketConversation.jsx';
import TicketHistory from './TicketHistory.jsx';
import TicketPriorityBadge from './TicketPriorityBadge.jsx';
import TicketProgressTracker from './TicketProgressTracker.jsx';
import TicketSLA from './TicketSLA.jsx';
import TicketStatusBadge from './TicketStatusBadge.jsx';
import {
    formatTicketDate,
    formatTicketError,
    formatTicketLabel,
    formatTicketStatus
} from './ticketUtils.js';

export default function TicketDetails({
    ticketId,
    user,
    onBack,
    onMutation,
    notice
}) {
    const [ticket, setTicket] = useState(null);
    const [activity, setActivity] = useState(null);
    const [timeline, setTimeline] = useState([]);
    const [readOnly, setReadOnly] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [refreshKey, setRefreshKey] = useState(0);
    const [syncKey, setSyncKey] = useState(0);
    const latestTicketRef = useRef(null);
    const onMutationRef = useRef(onMutation);

    useEffect(() => {
        onMutationRef.current = onMutation;
    }, [onMutation]);

    const handleTimelineLoaded = useCallback(items => {
        setTimeline(items);
    }, []);

    useEffect(() => {
        setTimeline([]);
        latestTicketRef.current = null;
    }, [ticketId]);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');

        getTicket(ticketId, controller.signal)
            .then(response => {
                const data = response?.data;
                if (
                    !data?.ticket?.id ||
                    typeof data.ticket.version !== 'number' ||
                    typeof data?.activity?.messageCount !== 'number' ||
                    typeof data?.activity?.attachmentCount !== 'number' ||
                    typeof data?.access?.readOnly !== 'boolean'
                ) {
                    throw new Error('Ticket details were not returned by the service.');
                }
                latestTicketRef.current = data.ticket;
                setTicket(data.ticket);
                setActivity(data.activity);
                setReadOnly(data.access.readOnly);
            })
            .catch(requestError => {
                if (requestError.name !== 'AbortError') {
                    setError(formatTicketError(requestError));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [ticketId, refreshKey]);

    // Lightweight background sync for open non-terminal tickets so Clients and
    // peer Team Leads see progress updates without manual browser refreshes.
    useEffect(() => {
        if (!ticketId || ticket?.status === 'closed') return undefined;

        let activeController = null;

        const poll = () => {
            if (document.visibilityState !== 'visible') return;
            activeController?.abort();
            const controller = new AbortController();
            activeController = controller;

            getTicket(ticketId, controller.signal)
                .then(response => {
                    const data = response?.data;
                    if (!data?.ticket?.id || controller.signal.aborted) return;

                    const previous = latestTicketRef.current;
                    const changed = !previous ||
                        previous.version !== data.ticket.version ||
                        previous.updated_at !== data.ticket.updated_at ||
                        previous.status !== data.ticket.status;

                    if (changed) {
                        latestTicketRef.current = data.ticket;
                        setTicket(data.ticket);
                        setActivity(data.activity);
                        setReadOnly(Boolean(data.access?.readOnly));
                        setSyncKey(value => value + 1);
                        window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
                        onMutationRef.current?.();
                    }
                })
                .catch(() => {
                    // Silent background sync ignores transient abort/network errors.
                });
        };

        const intervalId = window.setInterval(poll, 8000);
        const onVisible = () => {
            if (document.visibilityState === 'visible') poll();
        };
        document.addEventListener('visibilitychange', onVisible);

        return () => {
            window.clearInterval(intervalId);
            document.removeEventListener('visibilitychange', onVisible);
            activeController?.abort();
        };
    }, [ticketId, ticket?.status]);

    function refreshAfterMutation() {
        setRefreshKey(value => value + 1);
        setSyncKey(value => value + 1);
        onMutation();
    }

    if (loading && !ticket) {
        return (
            <div className="tickets-page">
                <button type="button" className="management-button secondary compact" onClick={onBack}>
                    <ArrowLeft size={16} /> Back to tickets
                </button>
                <p className="ticket-inline-status" role="status">Loading ticket workspace…</p>
            </div>
        );
    }

    if (!ticket) {
        return (
            <div className="tickets-page">
                <div className="ticket-heading-actions">
                    <button type="button" className="management-button secondary compact" onClick={onBack}>
                        <ArrowLeft size={16} /> Back to tickets
                    </button>
                    <button
                        type="button"
                        className="management-button secondary compact"
                        onClick={() => setRefreshKey(value => value + 1)}
                    >
                        <RefreshCw size={15} /> Retry
                    </button>
                </div>
                <p className="ticket-error" role="alert">
                    {error || 'Ticket details are unavailable.'}
                </p>
            </div>
        );
    }

    const workspaceBusy = loading || Boolean(error);
    const isOtherTeamLead = user.role === 'administrator' &&
        Boolean(ticket.team_id && ticket.team_id !== user.teamId);

    return (
        <div className="tickets-page">
            <div className="ticket-heading-actions">
                <button type="button" className="management-button secondary compact" onClick={onBack}>
                    <ArrowLeft size={16} /> Back to tickets
                </button>
                {activity && (
                    <span className="ticket-activity-counts">
                        {activity.messageCount} messages · {activity.attachmentCount} attachments
                    </span>
                )}
            </div>

            {loading && (
                <p className="ticket-inline-status" role="status">
                    Refreshing ticket details…
                </p>
            )}
            {error && (
                <div className="ticket-detail-load-error">
                    <p className="ticket-error" role="alert">
                        {error} The displayed ticket data may be out of date.
                    </p>
                    <button
                        type="button"
                        className="management-button secondary compact"
                        onClick={() => setRefreshKey(value => value + 1)}
                    >
                        <RefreshCw size={15} /> Reload ticket
                    </button>
                </div>
            )}
            {notice && <p className="ticket-success" role="status">{notice}</p>}
            {isOtherTeamLead && (
                <p className="ticket-readonly-banner" role="status">
                    Read-only shared visibility: This ticket is owned by <strong>{ticket.team_name || 'another support team'}</strong>. Only the owning Team Lead and assigned staff can perform operational actions or access private internal notes.
                </p>
            )}

            <header className="ticket-detail-heading">
                <div>
                    <span className="ticket-detail-number">Ticket #{ticket.ticket_number}</span>
                    <h1>{ticket.subject}</h1>
                    <div className="ticket-detail-badges">
                        <TicketStatusBadge status={ticket.status} reviewStatus={ticket.review_status} />
                        <TicketPriorityBadge priority={ticket.priority} />
                    </div>
                </div>
            </header>

            <TicketProgressTracker ticket={ticket} timeline={timeline} />

            <div className="ticket-detail-layout">
                <div className="ticket-detail-main">
                    <section className="ticket-panel" aria-labelledby="ticket-overview-heading">
                        <h2 id="ticket-overview-heading">Ticket overview</h2>
                        <dl className="ticket-detail-meta">
                            <Meta label="Organization">
                                {ticket.organization_name || '—'}
                                {ticket.organization_code ? ` (${ticket.organization_code})` : ''}
                            </Meta>
                            <Meta label="Assigned team">
                                {ticket.team_name || (user.role === 'client' ? 'Pending team assignment' : 'Unassigned (Shared Queue)')}
                            </Meta>
                            <Meta label="Requester">{ticket.creator_name || '—'}</Meta>
                            <Meta label="Assigned staff">{ticket.assignee_name || 'Unassigned'}</Meta>
                            {ticket.assigned_by_name && (
                                <Meta label="Assigned by">{ticket.assigned_by_name}</Meta>
                            )}
                            {ticket.assigned_at && (
                                <Meta label="Assigned at">{formatTicketDate(ticket.assigned_at)}</Meta>
                            )}
                            <Meta label="Category">{ticket.category || '—'}</Meta>
                            <Meta label="Impact">{formatTicketLabel(ticket.impact)}</Meta>
                            <Meta label="Status">{formatTicketStatus(ticket.status, ticket.review_status)}</Meta>
                            {ticket.review_status && (
                                <Meta label="Review status">{formatTicketLabel(ticket.review_status)}</Meta>
                            )}
                            <Meta label="Created">{formatTicketDate(ticket.created_at)}</Meta>
                            <Meta label="Last updated">{formatTicketDate(ticket.updated_at)}</Meta>
                            {ticket.first_response_at && (
                                <Meta label="First response">{formatTicketDate(ticket.first_response_at)}</Meta>
                            )}
                            {ticket.resolved_at && (
                                <Meta label="Resolved">{formatTicketDate(ticket.resolved_at)}</Meta>
                            )}
                            {ticket.closed_at && (
                                <Meta label="Closed">{formatTicketDate(ticket.closed_at)}</Meta>
                            )}
                        </dl>
                        <h3 className="ticket-description-heading">Description</h3>
                        <p className="ticket-description">{ticket.description}</p>
                        {ticket.resolution && (
                            <>
                                <h3 className="ticket-description-heading">Resolution details</h3>
                                <p className="ticket-description">{ticket.resolution}</p>
                            </>
                        )}
                        {ticket.review_reason && (
                            <>
                                <h3 className="ticket-description-heading">Team Lead review feedback</h3>
                                <p className="ticket-description">{ticket.review_reason}</p>
                            </>
                        )}
                    </section>
                    <TicketConversation
                        ticket={ticket}
                        user={user}
                        readOnly={readOnly}
                        busy={workspaceBusy}
                        refreshKey={syncKey}
                        onMutation={refreshAfterMutation}
                    />
                    <TicketAttachments
                        ticket={ticket}
                        user={user}
                        readOnly={readOnly}
                        busy={workspaceBusy}
                        refreshKey={syncKey}
                        onMutation={refreshAfterMutation}
                    />
                    <TicketHistory
                        ticketId={ticket.id}
                        refreshKey={syncKey}
                        onTimelineLoaded={handleTimelineLoaded}
                    />
                </div>
                <aside className="ticket-detail-sidebar" aria-label="Ticket controls and service levels">
                    <TicketActions
                        ticket={ticket}
                        user={user}
                        readOnly={readOnly}
                        busy={workspaceBusy}
                        onMutation={refreshAfterMutation}
                    />
                    <TicketSLA ticket={ticket} />
                </aside>
            </div>
        </div>
    );
}

function Meta({ label, children }) {
    return (
        <div>
            <dt>{label}</dt>
            <dd>{children}</dd>
        </div>
    );
}
