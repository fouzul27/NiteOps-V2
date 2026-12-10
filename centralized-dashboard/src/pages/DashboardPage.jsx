import React, { useEffect, useState } from 'react';

import {
    Building2,
    Users,
    UsersRound,
    Ticket,
    Clock,
    CheckCircle2,
    ShieldCheck,
    KeyRound,
    AlertTriangle,
    RefreshCw,
    ArrowRight,
    Activity,
    Plus,
    Bell,
    ChevronLeft,
    ChevronRight
} from 'lucide-react';

import { getDashboard } from '../api/dashboard.js';
import { listNotifications } from '../api/notifications.js';
import { listTickets } from '../api/tickets.js';
import TeamWorkloadTable from '../components/team/TeamWorkloadTable.jsx';
import TicketStatusBadge from '../components/tickets/TicketStatusBadge.jsx';
import { formatTicketDate, formatTicketStatus } from '../components/tickets/ticketUtils.js';
import TechnicianWorkspace from '../modules/service-desk/TechnicianWorkspace.jsx';
import '../styles/live-dashboard.css';

const numberFormat = new Intl.NumberFormat();

const formatNumber = value =>
    typeof value === 'number' && Number.isFinite(value)
        ? numberFormat.format(value)
        : 'Unavailable';

const percentage = value =>
    typeof value === 'number'
        ? `${value}%`
        : 'No completed samples';

const duration = value =>
    typeof value === 'number'
        ? `${numberFormat.format(value)} min`
        : 'No samples';

const label = value =>
    String(value).replaceAll('_', ' ')
        .replace(/\b\w/g, char => char.toUpperCase());

function Metric({ title, value, detail, icon: Icon, tone }) {
    return (
        <article className={`v2-metric live-metric ${tone || ''}`}>
            <div className="v2-metric-heading">
                <span>{title}</span>
                <Icon size={21} />
            </div>
            <strong className="v2-metric-value">
                {formatNumber(value)}
            </strong>
            <small>{detail}</small>
        </article>
    );
}

function Panel({ title, error, children }) {
    return (
        <section className="v2-panel">
            <h2>{title}</h2>
            {error ? (
                <div className="live-error" role="alert">
                    {error}
                </div>
            ) : children}
        </section>
    );
}

function Distribution({ values, isStatus = false }) {
    if (!values) {
        return <p className="v2-muted">Information unavailable.</p>;
    }

    const mergedEntries = isStatus
        ? Object.entries(values).reduce((acc, [key, count]) => {
            const normalizedKey = key === 'resolving' ? 'in_progress' : key;
            acc[normalizedKey] = (acc[normalizedKey] || 0) + (Number(count) || 0);
            return acc;
        }, {})
        : values;

    const entries = Object.entries(mergedEntries);
    const total = entries.reduce((sum, [, count]) => sum + count, 0);

    return (
        <div className="live-distribution">
            {entries.map(([key, count]) => (
                <div key={key}>
                    <div className="live-bar-label">
                        <span>{isStatus ? (key === 'resolved' ? 'Resolved / Pending Approval' : formatTicketStatus(key)) : label(key)}</span>
                        <strong>{formatNumber(count)}</strong>
                    </div>
                    <div className="live-bar-track">
                        <div
                            className={`live-bar-fill tone-${key}`}
                            style={{
                                width: `${total ? count / total * 100 : 0}%`
                            }}
                        />
                    </div>
                </div>
            ))}
            {total === 0 && (
                <p className="v2-muted">No tickets recorded.</p>
            )}
        </div>
    );
}

function Trends({ report }) {
    if (!report?.trends?.length) {
        return <p className="v2-muted">No trend information available.</p>;
    }

    const rows = report.trends;
    const series = ['created', 'resolved', 'closed', 'reopened'];

    const colors = {
        created: '#2B6777',
        resolved: '#16A34A',
        closed: '#2563EB',
        reopened: '#D97706'
    };

    const max = Math.max(
        1,
        ...rows.flatMap(row => series.map(key => row[key]))
    );

    const x = index =>
        46 + index * 630 / Math.max(1, rows.length - 1);

    const y = value => 180 - value / max * 150;

    return (
        <>
            <div className="live-trend-totals">
                {series.map(key => (
                    <div key={key}>
                        <small>{label(key)}</small>
                        <strong>{formatNumber(report.totals[key])}</strong>
                    </div>
                ))}
            </div>

            <div className="live-chart">
                <svg
                    viewBox="0 0 700 215"
                    role="img"
                    aria-label={`Ticket activity for ${report.days} days`}
                >
                    {[0, 1, 2, 3].map(index => {
                        const value = max * index / 3;
                        return (
                            <g key={index}>
                                <line
                                    x1="46"
                                    x2="676"
                                    y1={y(value)}
                                    y2={y(value)}
                                    stroke="#E2E8F0"
                                    strokeDasharray="4 4"
                                />
                                <text
                                    x="35"
                                    y={y(value) + 4}
                                    textAnchor="end"
                                    fill="#64748B"
                                    fontSize="11"
                                >
                                    {Number(value.toFixed(1))}
                                </text>
                            </g>
                        );
                    })}

                    {series.map(key => (
                        <g key={key}>
                            <polyline
                                fill="none"
                                stroke={colors[key]}
                                strokeWidth="2.5"
                                strokeLinejoin="round"
                                points={rows.map((row, index) =>
                                    `${x(index)},${y(row[key])}`
                                ).join(' ')}
                            />
                            {rows.map((row, index) => (
                                <circle
                                    key={row.date}
                                    cx={x(index)}
                                    cy={y(row[key])}
                                    r="2.5"
                                    fill={colors[key]}
                                >
                                    <title>
                                        {row.date}: {label(key)} {row[key]}
                                    </title>
                                </circle>
                            ))}
                        </g>
                    ))}

                    {rows.map((row, index) =>
                        index === 0 ||
                        index === rows.length - 1 ||
                        index % Math.ceil(rows.length / 5) === 0
                            ? (
                                <text
                                    key={row.date}
                                    x={x(index)}
                                    y="204"
                                    fill="#64748B"
                                    fontSize="10"
                                    textAnchor="middle"
                                >
                                    {row.date.slice(5)}
                                </text>
                            )
                            : null
                    )}
                </svg>
            </div>

            <div className="live-legend">
                {series.map(key => (
                    <span key={key}>
                        <i style={{ background: colors[key] }} />
                        {label(key)}
                    </span>
                ))}
            </div>

            <details className="live-chart-details">
                <summary>View daily activity data (UTC)</summary>
                <div className="live-table-scroll">
                    <table className="live-table">
                        <thead>
                            <tr>
                                <th>Date</th>
                                {series.map(key => (
                                    <th key={key}>{label(key)}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map(row => (
                                <tr key={row.date}>
                                    <td>{row.date}</td>
                                    {series.map(key => (
                                        <td key={key}>{row[key]}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </>
    );
}

function SLAReport({ report }) {
    if (!report) return null;

    return (
        <div className="live-sla-grid">
            {[
                ['First response', report.firstResponse],
                ['Resolution', report.resolution]
            ].map(([name, item]) => (
                <div className="live-sla-item" key={name}>
                    <h3>{name}</h3>
                    <strong>{percentage(item.compliancePercentage)}</strong>
                    <dl className="live-stat-list">
                        <dt>Met</dt><dd>{item.met}</dd>
                        <dt>Completed late</dt><dd>{item.completed_late}</dd>
                        <dt>Overdue</dt><dd>{item.overdue}</dd>
                        <dt>At risk</dt><dd>{item.at_risk}</dd>
                        <dt>Paused</dt><dd>{item.paused}</dd>
                        <dt>On track</dt><dd>{item.on_track}</dd>
                        <dt>Not configured</dt><dd>{item.not_configured}</dd>
                        <dt>Inconsistent</dt><dd>{item.inconsistent}</dd>
                    </dl>
                </div>
            ))}
        </div>
    );
}

function OrganizationTable({ report, page, setPage, loading }) {
    if (!report) return null;

    const { organizations, pagination } = report;

    return (
        <>
            {!organizations.length ? (
                <div className="v2-empty-state">
                    <Building2 size={30} />
                    <p>No organizations found.</p>
                </div>
            ) : (
                <div className="live-table-scroll">
                    <table className="live-table">
                        <thead>
                            <tr>
                                <th>Organization</th>
                                <th>Status</th>
                                <th>Total tickets</th>
                                <th>Open</th>
                                <th>Completed</th>
                                <th>Critical open</th>
                                <th>Unassigned open</th>
                            </tr>
                        </thead>
                        <tbody>
                            {organizations.map(org => (
                                <tr key={org.id}>
                                    <td>
                                        <strong>{org.name}</strong>
                                        <small>{org.code}</small>
                                    </td>
                                    <td>
                                        <span className={`live-status status-${org.status}`}>
                                            {label(org.status)}
                                        </span>
                                    </td>
                                    <td>{org.totalTickets}</td>
                                    <td>{org.openTickets}</td>
                                    <td>{org.completedTickets}</td>
                                    <td>{org.criticalOpenTickets}</td>
                                    <td>{org.unassignedOpenTickets}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <div className="live-pagination">
                <span>
                    {pagination.total} organizations
                    {pagination.totalPages > 0 &&
                        ` | Page ${pagination.page} of ${pagination.totalPages}`}
                </span>
                <div>
                    <button
                        className="live-secondary-button"
                        aria-label="Previous page"
                        disabled={loading || page <= 1}
                        onClick={() => setPage(value => value - 1)}
                    >
                        <ChevronLeft size={17} />
                    </button>
                    <button
                        className="live-secondary-button"
                        aria-label="Next page"
                        disabled={loading || page >= pagination.totalPages}
                        onClick={() => setPage(value => value + 1)}
                    >
                        <ChevronRight size={17} />
                    </button>
                </div>
            </div>
        </>
    );
}

export default function DashboardPage({ user, onNavigate, onCreateTicket }) {
    const [days, setDays] = useState(30);
    const [page, setPage] = useState(1);
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState(null);
    const [clientFeed, setClientFeed] = useState({ tickets: [], notifications: [], error: '' });
    const [loading, setLoading] = useState(true);

    const superAdmin = user.role === 'super_admin';
    const teamLead = user.role === 'administrator';
    const teamMember = user.role === 'team_member';
    const isClient = user.role === 'client';
    // Organization-wide data is for managers only. Team members and
    // clients see just their own tickets.
    const staff = superAdmin || teamLead;

    useEffect(() => {
        const controller = new AbortController();

        setLoading(true);
        setResult(null);

        const requests = [
            getDashboard(user.role, {
                days,
                page,
                signal: controller.signal
            })
        ];

        if (isClient) {
            requests.push(
                listTickets({
                    page: 1,
                    limit: 5,
                    sortBy: 'updatedAt',
                    sortOrder: 'desc'
                }, controller.signal).catch(error => ({ error })),
                listNotifications({
                    page: 1,
                    limit: 5
                }, controller.signal).catch(error => ({ error }))
            );
        }

        Promise.all(requests).then(([response, recentTicketsResp, notifResp]) => {
            if (controller.signal.aborted) return;
            setResult(response);
            if (isClient) {
                setClientFeed({
                    tickets: recentTicketsResp?.data?.tickets || [],
                    notifications: notifResp?.data?.notifications || [],
                    error: recentTicketsResp?.error?.message || notifResp?.error?.message || ''
                });
            }
            setLoading(false);
        }).catch(error => {
            if (!controller.signal.aborted) {
                setResult({
                    data: {},
                    errors: { summary: error.message }
                });
                setLoading(false);
            }
        });

        return () => controller.abort();
    }, [user.id, user.role, isClient, days, page, revision]);

    const data = result?.data || {};
    const errors = result?.errors || {};

    const summary = data.summary?.summary;
    const reviews = data.summary?.reviews;
    const management = data.summary?.management;
    const org = management?.organizations;
    const teamsMeta = management?.teams;
    const users = management?.users;
    const licenses = management?.licenses;
    const queues = management?.queues;
    const waitingTotal = (summary?.waitingClient ?? 0) + (summary?.waitingInternal ?? 0);

    const inProgressCombined = (summary?.inProgress ?? 0) + (summary?.resolving ?? 0);
    const resolvedOrClosedClient = (summary?.resolved ?? 0) + (summary?.closed ?? 0);

    const metrics = [
        ...(superAdmin ? [
            ['Organizations', org?.total,
                org ? `${org.active} active | ${org.suspended} suspended` : '',
                Building2],
            ['Support teams', teamsMeta?.total,
                teamsMeta ? `${teamsMeta.active} active | ${teamsMeta.suspended} suspended` : '',
                UsersRound],
            ['Service Desk Admins', users?.administrators,
                'Designated operational administrators', Users],
            ['Technicians', users?.team_members,
                'Assigned support specialists', Users],
            ['Clients', users?.clients,
                'Registered requester accounts', Users],
        ] : []),

        ...(staff ? [
            ['Active licenses', licenses?.active,
                'Valid for more than 7 days', KeyRound],
            ['Expiring licenses', licenses?.expiring_soon,
                'Expiring within 7 days', Clock, 'warning'],
            ['Expired licenses', licenses?.expired,
                'Expired license records', ShieldCheck, 'danger']
        ] : []),

        ...(teamMember ? [] : teamLead ? [
            ['Team tickets', summary?.total,
                user.teamName ? `Team: ${user.teamName}` : 'Assigned to your team', Ticket],
            ['Unassigned queue', summary?.unassigned,
                'Awaiting Service Desk Admin assignment', AlertTriangle, summary?.unassigned ? 'warning' : ''],
            ['Assigned tickets', summary?.assigned,
                'Assigned inside your team', UsersRound],
            ['In Progress', inProgressCombined,
                'Active technician work', Activity],
            ['Waiting', waitingTotal,
                `${summary?.waitingClient ?? 0} Pending User | ${summary?.waitingInternal ?? 0} Waiting Internal`, Clock],
            ['Pending Approval', reviews?.pendingReview,
                'Resolved work pending closure approval', CheckCircle2],
            ['Reopened / Rework', summary?.reopened,
                'Returned for rework or client reopened', AlertTriangle, summary?.reopened ? 'warning' : ''],
            ['Closed tickets', summary?.closed,
                'Final Service Desk Admin closures', ShieldCheck]
        ] : superAdmin ? [
            ['Total tickets', summary?.total, 'All ticket records', Ticket],
            ['Open tickets', summary?.open, 'Awaiting completion', Activity],
            ['In Progress', inProgressCombined, 'Active team work', Activity],
            ['Completed tickets', summary?.completed, 'Resolved or closed', CheckCircle2],
            ['Closed tickets', summary?.closed, 'Completed and closed', ShieldCheck]
        ] : [
            ['Open Tickets', summary?.open,
                'Active support requests', Ticket],
            ['In Progress', inProgressCombined,
                'Currently being worked on by support', Activity],
            ['Pending Your Action', summary?.waitingClient,
                'Awaiting your reply or confirmation', Clock, summary?.waitingClient ? 'warning' : ''],
            ['Resolved Tickets', resolvedOrClosedClient,
                'Completed and closed requests', CheckCircle2]
        ]),

        ...(staff ? [
            ['SLA breaches', queues?.sla_breached,
                'Open tickets with breached deadlines',
                AlertTriangle, 'danger'],
            ['SLA at risk', queues?.sla_at_risk,
                'Open tickets approaching deadlines',
                Clock, 'warning']
        ] : [])
    ];

    return (
        <div className="v2-page live-dashboard">
            <div className="v2-page-heading">
                <div>
                    <div className="live-eyebrow">NITEOPS SERVICE DESK</div>
                    <h1>
                        {superAdmin ? 'Platform overview' :
                            teamLead ? 'Service Desk Admin dashboard' :
                                teamMember ? 'Technician dashboard' :
                                    'Client support overview'}
                    </h1>
                    <p>
                        {teamMember
                            ? 'Monitor assigned work, SLA risks, and active customer updates.'
                            : teamLead
                                ? `${user.teamName ? `${user.teamName} — ` : ''}Team queues, workload, pending approvals, and SLA compliance.`
                                : isClient
                                    ? 'Create support tickets, follow progress, and reply directly to your support team.'
                                    : 'Monitor service desk activity and operational performance.'}
                    </p>
                </div>

                <div className="live-actions">
                    <button
                        className="live-secondary-button"
                        disabled={loading}
                        onClick={() => setRevision(value => value + 1)}
                    >
                        <RefreshCw size={16} /> Refresh
                    </button>

                    {isClient && !data.summary?.access?.readOnly && (
                        <button
                            className="v2-primary-button"
                            onClick={() => (onCreateTicket ? onCreateTicket() : onNavigate('tickets'))}
                        >
                            <Plus size={17} /> Create Ticket
                        </button>
                    )}

                    <button
                        className={isClient && !data.summary?.access?.readOnly ? 'live-secondary-button' : 'v2-primary-button'}
                        onClick={() => onNavigate(
                            superAdmin ? 'organizations' : 'tickets'
                        )}
                    >
                        {superAdmin ? <Building2 size={17} /> :
                            <ArrowRight size={17} />}
                        {superAdmin ? 'Organizations' :
                            isClient || teamMember ? 'My Tickets' : 'Service Desk'}
                    </button>
                </div>
            </div>

            {loading ? (
                <div className="v2-stack" role="status" aria-label="Loading live dashboard">
                    <div className="v2-metrics">
                        {[1, 2, 3, 4].map(item => (
                            <div key={item} className="v2-metric">
                                <div className="niteops-skeleton niteops-skeleton-line" style={{ width: '55%', marginBottom: 10 }} />
                                <div className="niteops-skeleton niteops-skeleton-line" style={{ height: 28, width: '40%', marginBottom: 8 }} />
                                <div className="niteops-skeleton niteops-skeleton-line" style={{ width: '75%' }} />
                            </div>
                        ))}
                    </div>
                    <section className="v2-panel">
                        <div className="niteops-skeleton niteops-skeleton-block" style={{ height: 180 }} />
                    </section>
                </div>
            ) : (
                <>
                    {errors.summary && (
                        <div
                            className="live-error"
                            role="alert"
                            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
                        >
                            <span>Dashboard summary: {errors.summary}</span>
                            <button
                                type="button"
                                className="live-secondary-button"
                                onClick={() => setRevision(value => value + 1)}
                            >
                                Retry
                            </button>
                        </div>
                    )}

                    {data.summary?.access?.readOnly && (
                        <div className="live-warning" role="status">
                            This workspace currently has read-only access.
                        </div>
                    )}

                    {metrics.length > 0 && (
                        <div className="v2-metrics">
                            {metrics.map(([title, value, detail, icon, tone]) => (
                                <Metric
                                    key={title}
                                    title={title}
                                    value={value}
                                    detail={detail}
                                    icon={icon}
                                    tone={tone}
                                />
                            ))}
                        </div>
                    )}

                    {teamMember && (
                        <TechnicianWorkspace
                            summaryData={data.summary}
                            onNavigate={onNavigate}
                            revision={revision}
                        />
                    )}

                    {!isClient && (
                        <>
                            <div className="live-report-toolbar">
                                <h2>Service desk analytics</h2>
                                <label>
                                    Reporting period
                                    <select
                                        value={days}
                                        onChange={event => setDays(Number(event.target.value))}
                                    >
                                        <option value={7}>Last 7 days</option>
                                        <option value={30}>Last 30 days</option>
                                        <option value={90}>Last 90 days</option>
                                    </select>
                                </label>
                            </div>

                            <Panel title="Ticket activity" error={errors.trends}>
                                <Trends report={data.trends} />
                            </Panel>

                            <div className="live-two-column">
                                <Panel title="Ticket status" error={errors.summary}>
                                    <Distribution values={data.summary?.byStatus} isStatus />
                                </Panel>

                                <Panel title="Priority distribution" error={errors.summary}>
                                    <Distribution values={data.summary?.byPriority} />
                                </Panel>
                            </div>
                        </>
                    )}

                    {isClient && (
                        <div className="live-two-column">
                            <Panel title="Recent tickets & progress" error={clientFeed.error}>
                                {!clientFeed.tickets.length ? (
                                    <div className="v2-empty-state">
                                        <Ticket size={28} />
                                        <p>You have not submitted any tickets yet.</p>
                                    </div>
                                ) : (
                                    <div className="live-table-scroll">
                                        <table className="live-table">
                                            <thead>
                                                <tr>
                                                    <th>Ticket</th>
                                                    <th>Subject</th>
                                                    <th>Progress</th>
                                                    <th>Updated</th>
                                                    <th />
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {clientFeed.tickets.map(ticket => (
                                                    <tr key={ticket.id}>
                                                        <td><strong>#{ticket.ticket_number}</strong></td>
                                                        <td>{ticket.subject}</td>
                                                        <td>
                                                            <TicketStatusBadge
                                                                status={ticket.status}
                                                                reviewStatus={ticket.review_status}
                                                            />
                                                        </td>
                                                        <td>{formatTicketDate(ticket.updated_at)}</td>
                                                        <td>
                                                            <button
                                                                type="button"
                                                                className="live-secondary-button"
                                                                onClick={() => onNavigate('tickets', ticket.id)}
                                                            >
                                                                View
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </Panel>

                            <Panel title="Recent Activity" error="">
                                {!clientFeed.notifications.length ? (
                                    <div className="v2-empty-state">
                                        <Bell size={28} />
                                        <p>No recent notifications.</p>
                                    </div>
                                ) : (
                                    <div className="live-table-scroll">
                                        <table className="live-table">
                                            <thead>
                                                <tr>
                                                    <th>Update</th>
                                                    <th>Status</th>
                                                    <th>Received</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {clientFeed.notifications.map(item => (
                                                    <tr key={item.id}>
                                                        <td>
                                                            <strong>{item.title}</strong>
                                                            <small>{item.message}</small>
                                                        </td>
                                                        <td>{item.is_read ? 'Read' : 'Unread'}</td>
                                                        <td>{formatTicketDate(item.created_at)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                                <div className="live-actions" style={{ marginTop: '12px' }}>
                                    <button
                                        type="button"
                                        className="live-secondary-button"
                                        onClick={() => onNavigate('notifications')}
                                    >
                                        View all notifications
                                    </button>
                                </div>
                            </Panel>
                        </div>
                    )}

                    {teamLead && (
                        <Panel title="Team workload" error={errors.team}>
                            {data.team && (
                                <>
                                    <p className="v2-muted">
                                        {data.team.unassigned} open ticket
                                        {data.team.unassigned === 1 ? '' : 's'}
                                        {' '}waiting for assignment.
                                    </p>
                                    <TeamWorkloadTable report={data.team} />
                                </>
                            )}
                        </Panel>
                    )}

                    {staff && (
                        <>
                            <Panel title="SLA compliance" error={errors.sla}>
                                <SLAReport report={data.sla} />
                            </Panel>

                            <Panel title={`Performance | Last ${days} days`}
                                error={errors.performance}>
                                {data.performance && (
                                    <div className="live-performance">
                                        <div>
                                            <small>Average response</small>
                                            <strong>{duration(data.performance.averageResponseMinutes)}</strong>
                                        </div>
                                        <div>
                                            <small>Average resolution</small>
                                            <strong>{duration(data.performance.averageResolutionMinutes)}</strong>
                                        </div>
                                        <div>
                                            <small>Completion rate</small>
                                            <strong>{percentage(data.performance.completionPercentage)}</strong>
                                        </div>
                                        <div>
                                            <small>Reopened tickets</small>
                                            <strong>{data.performance.reopenedTickets}</strong>
                                        </div>
                                    </div>
                                )}
                                <p className="v2-muted">
                                    Based on tickets created within the selected
                                    period. Durations use elapsed calendar time.
                                </p>
                            </Panel>

                            {superAdmin && (
                                <Panel title="Support team overview" error={errors.teams}>
                                    {!data.teams?.teams?.length ? (
                                        <p className="v2-muted">No support teams recorded.</p>
                                    ) : (
                                        <div className="live-table-scroll">
                                            <table className="live-table">
                                                <thead>
                                                    <tr>
                                                        <th>Team</th>
                                                        <th>Organization</th>
                                                        <th>Service Desk Admin</th>
                                                        <th>Members</th>
                                                        <th>Open tickets</th>
                                                        <th>Pending Approval</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {data.teams.teams.map(team => (
                                                        <tr key={team.id}>
                                                            <td><strong>{team.name}</strong></td>
                                                            <td>{team.organizationName}</td>
                                                            <td>{team.leadName || 'Unassigned'}</td>
                                                            <td>{team.memberCount}</td>
                                                            <td>{team.openTickets}</td>
                                                            <td>{team.pendingReviewTickets}</td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </Panel>
                            )}

                            {superAdmin && (
                                <Panel title="Organization performance"
                                    error={errors.organizations}>
                                    <OrganizationTable
                                        report={data.organizations}
                                        page={page}
                                        setPage={setPage}
                                        loading={loading}
                                    />
                                </Panel>
                            )}
                        </>
                    )}
                </>
            )}
        </div>
    );
}