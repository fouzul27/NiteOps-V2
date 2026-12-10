import React, { useEffect, useState } from 'react';
import {
    AlertTriangle,
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    Clock,
    Flame,
    Hourglass,
    ShieldAlert,
    UserCheck
} from 'lucide-react';

import { listTickets } from '../../api/tickets.js';
import TicketPriorityBadge from '../../components/tickets/TicketPriorityBadge.jsx';
import TicketStatusBadge from '../../components/tickets/TicketStatusBadge.jsx';
import {
    deriveOverallSlaState,
    formatTicketDate,
    SLA_STATE_LABELS
} from '../../components/tickets/ticketUtils.js';

function HighlightCard({ title, value, detail, icon: Icon, tone = '' }) {
    return (
        <article className={`v2-metric live-metric ${tone}`}>
            <div className="v2-metric-heading">
                <span>{title}</span>
                <Icon size={20} />
            </div>
            <strong className="v2-metric-value">
                {typeof value === 'number' && Number.isFinite(value) ? value : '—'}
            </strong>
            <small>{detail}</small>
        </article>
    );
}

export default function TechnicianWorkspace({
    summaryData = null,
    onNavigate,
    onBack,
    revision = 0
}) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [retryTick, setRetryTick] = useState(0);
    const [assignedTickets, setAssignedTickets] = useState([]);
    const [counts, setCounts] = useState({
        assignedTotal: null,
        highPriorityTotal: null,
        slaAtRiskTotal: null,
        slaBreachedTotal: null,
        pendingUserTotal: null,
        recentlyResolvedTotal: null
    });

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');

        Promise.allSettled([
            listTickets({ page: 1, limit: 8, sortBy: 'updatedAt', sortOrder: 'desc' }, controller.signal),
            listTickets({ page: 1, limit: 1, priority: 'high' }, controller.signal),
            listTickets({ page: 1, limit: 1, priority: 'critical' }, controller.signal),
            listTickets({ page: 1, limit: 1, queue: 'sla_at_risk' }, controller.signal),
            listTickets({ page: 1, limit: 1, queue: 'sla_breached' }, controller.signal),
            listTickets({ page: 1, limit: 1, status: 'waiting_client' }, controller.signal),
            listTickets({ page: 1, limit: 1, status: 'resolved' }, controller.signal)
        ])
            .then(([assignedRes, highRes, criticalRes, atRiskRes, breachedRes, pendingUserRes, resolvedRes]) => {
                if (controller.signal.aborted) return;

                if (assignedRes.status === 'fulfilled') {
                    setAssignedTickets(assignedRes.value?.data?.tickets || []);
                } else {
                    setAssignedTickets([]);
                    setError(assignedRes.reason?.message || 'Unable to load assigned tickets.');
                }

                const highCount = highRes.status === 'fulfilled'
                    ? (highRes.value?.data?.pagination?.total ?? 0)
                    : null;
                const criticalCount = criticalRes.status === 'fulfilled'
                    ? (criticalRes.value?.data?.pagination?.total ?? 0)
                    : null;

                setCounts({
                    assignedTotal: assignedRes.status === 'fulfilled'
                        ? (assignedRes.value?.data?.pagination?.total ?? null)
                        : null,
                    highPriorityTotal: highCount !== null || criticalCount !== null
                        ? (highCount ?? 0) + (criticalCount ?? 0)
                        : null,
                    slaAtRiskTotal: atRiskRes.status === 'fulfilled'
                        ? (atRiskRes.value?.data?.pagination?.total ?? null)
                        : null,
                    slaBreachedTotal: breachedRes.status === 'fulfilled'
                        ? (breachedRes.value?.data?.pagination?.total ?? null)
                        : null,
                    pendingUserTotal: pendingUserRes.status === 'fulfilled'
                        ? (pendingUserRes.value?.data?.pagination?.total ?? null)
                        : null,
                    recentlyResolvedTotal: resolvedRes.status === 'fulfilled'
                        ? (resolvedRes.value?.data?.pagination?.total ?? null)
                        : null
                });
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [revision, retryTick]);

    const summary = summaryData?.summary;
    const reviews = summaryData?.reviews;
    const hasAuthoritativePendingApproval = typeof reviews?.pendingReview === 'number';
    const inProgressCombined = (summary?.inProgress ?? 0) + (summary?.resolving ?? 0);

    const cards = [
        {
            title: 'Assigned to Me',
            value: counts.assignedTotal ?? summary?.total,
            detail: 'Tickets currently assigned to you',
            icon: UserCheck
        },
        {
            title: 'High Priority',
            value: counts.highPriorityTotal,
            detail: 'High and critical priority tickets',
            icon: Flame,
            tone: counts.highPriorityTotal ? 'warning' : ''
        },
        {
            title: 'SLA At Risk',
            value: counts.slaAtRiskTotal,
            detail: 'Approaching response or resolution SLA',
            icon: Clock,
            tone: counts.slaAtRiskTotal ? 'warning' : ''
        },
        {
            title: 'SLA Breached',
            value: counts.slaBreachedTotal,
            detail: 'Requires immediate technician attention',
            icon: ShieldAlert,
            tone: counts.slaBreachedTotal ? 'danger' : ''
        },
        {
            title: 'Pending User',
            value: counts.pendingUserTotal ?? summary?.waitingClient,
            detail: 'Awaiting client response or confirmation',
            icon: Hourglass
        },
        ...(hasAuthoritativePendingApproval ? [{
            title: 'Pending Approval',
            value: reviews.pendingReview,
            detail: 'Awaiting Service Desk Admin closure approval',
            icon: AlertTriangle
        }] : []),
        {
            title: 'Recently Resolved',
            value: counts.recentlyResolvedTotal ?? summary?.resolved,
            detail: 'Resolved work awaiting closure or completed',
            icon: CheckCircle2
        }
    ];

    return (
        <div className="v2-stack">
            {onBack && (
                <div>
                    <button
                        type="button"
                        className="management-button secondary"
                        onClick={onBack}
                    >
                        <ArrowLeft size={16} /> Back to Service Desk
                    </button>
                </div>
            )}

            {error && (
                <div
                    className="live-error"
                    role="alert"
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
                >
                    <span>{error}</span>
                    <button
                        type="button"
                        className="live-secondary-button"
                        onClick={() => setRetryTick(v => v + 1)}
                    >
                        Retry
                    </button>
                </div>
            )}

            {loading ? (
                <div className="v2-metrics" role="status" aria-label="Loading technician highlights">
                    {[1, 2, 3, 4, 5, 6].map(item => (
                        <div key={item} className="v2-metric">
                            <div className="niteops-skeleton niteops-skeleton-line" style={{ width: '55%', marginBottom: 10 }} />
                            <div className="niteops-skeleton niteops-skeleton-line" style={{ height: 28, width: '40%', marginBottom: 8 }} />
                            <div className="niteops-skeleton niteops-skeleton-line" style={{ width: '75%' }} />
                        </div>
                    ))}
                </div>
            ) : (
                <div className="v2-metrics">
                    {cards.map(card => (
                        <HighlightCard key={card.title} {...card} />
                    ))}
                </div>
            )}

            {summary && (
                <section className="v2-panel">
                    <h2>My Workload Visibility</h2>
                    <div className="live-performance">
                        <div>
                            <small>Assigned queue</small>
                            <strong>{summary.assigned ?? 0}</strong>
                        </div>
                        <div>
                            <small>In Progress</small>
                            <strong>{inProgressCombined}</strong>
                        </div>
                        <div>
                            <small>Waiting Internal</small>
                            <strong>{summary.waitingInternal ?? 0}</strong>
                        </div>
                        <div>
                            <small>Reopened / Rework</small>
                            <strong>{summary.reopened ?? 0}</strong>
                        </div>
                    </div>
                </section>
            )}

            <section className="v2-panel">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                    <h2 style={{ margin: 0 }}>My Active Assigned Tickets</h2>
                    {onNavigate && (
                        <button
                            type="button"
                            className="live-secondary-button"
                            onClick={() => onNavigate('tickets')}
                        >
                            Open all assigned tickets <ArrowRight size={15} />
                        </button>
                    )}
                </div>

                {loading ? (
                    <div style={{ display: 'grid', gap: 10 }} role="status" aria-label="Loading assigned tickets">
                        <div className="niteops-skeleton niteops-skeleton-row" />
                        <div className="niteops-skeleton niteops-skeleton-row" />
                        <div className="niteops-skeleton niteops-skeleton-row" />
                    </div>
                ) : assignedTickets.length === 0 ? (
                    <div className="v2-empty-state">
                        <UserCheck size={28} />
                        <p>No tickets are currently assigned to you.</p>
                    </div>
                ) : (
                    <div className="live-table-scroll">
                        <table className="live-table">
                            <thead>
                                <tr>
                                    <th>Ticket ID</th>
                                    <th>Subject</th>
                                    <th>Priority</th>
                                    <th>Status</th>
                                    <th>SLA status</th>
                                    <th>Last update</th>
                                    <th />
                                </tr>
                            </thead>
                            <tbody>
                                {assignedTickets.map(ticket => {
                                    const slaState = deriveOverallSlaState(ticket);
                                    return (
                                        <tr key={ticket.id}>
                                            <td><strong>#{ticket.ticket_number}</strong></td>
                                            <td>{ticket.subject}</td>
                                            <td><TicketPriorityBadge priority={ticket.priority} /></td>
                                            <td>
                                                <TicketStatusBadge
                                                    status={ticket.status}
                                                    reviewStatus={ticket.review_status}
                                                />
                                            </td>
                                            <td>
                                                <span className={`ticket-sla-badge ${slaState}`}>
                                                    {SLA_STATE_LABELS[slaState] || 'On Track'}
                                                </span>
                                            </td>
                                            <td>{formatTicketDate(ticket.updated_at)}</td>
                                            <td>
                                                {onNavigate && (
                                                    <button
                                                        type="button"
                                                        className="live-secondary-button"
                                                        onClick={() => onNavigate('tickets', ticket.id)}
                                                    >
                                                        Open
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
