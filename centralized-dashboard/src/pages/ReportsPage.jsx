import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getDashboard } from '../api/dashboard.js';
import * as organizationsApi from '../api/organizations.js';
import * as teamsApi from '../api/teams.js';
import { getRoleLabel } from '../config/roles.js';
import '../styles/live-dashboard.css';

const numberFormat = new Intl.NumberFormat();
const metric = value => Number.isFinite(value)
    ? numberFormat.format(value)
    : 'Unavailable';
const percentage = value => Number.isFinite(value)
    ? `${value}%`
    : 'Unavailable';
const duration = value => Number.isFinite(value)
    ? `${numberFormat.format(value)} min`
    : 'Unavailable';
const label = value => String(value || '')
    .replaceAll('_', ' ')
    .replace(/\b\w/g, char => char.toUpperCase());

function ReportPanel({ title, error, children }) {
    return (
        <section className="v2-panel">
            <h2>{title}</h2>
            {error
                ? <p className="live-error" role="alert">{error}</p>
                : children}
        </section>
    );
}

function SlaTable({ report }) {
    if (!report) return <p className="v2-muted">No SLA report data returned.</p>;
    const rows = [
        ['First response', report.firstResponse],
        ['Resolution', report.resolution]
    ];

    return (
        <div className="live-table-scroll">
            <table className="live-table">
                <thead>
                    <tr>
                        <th>Measure</th>
                        <th>Compliance</th>
                        <th>Met</th>
                        <th>Completed late</th>
                        <th>Overdue</th>
                        <th>At risk</th>
                        <th>Paused</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(([name, data]) => (
                        <tr key={name}>
                            <td>{name}</td>
                            <td>{percentage(data?.compliancePercentage)}</td>
                            <td>{metric(data?.met)}</td>
                            <td>{metric(data?.completed_late)}</td>
                            <td>{metric(data?.overdue)}</td>
                            <td>{metric(data?.at_risk)}</td>
                            <td>{metric(data?.paused)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function Organizations({ report }) {
    if (!report?.organizations?.length) {
        return <p className="v2-muted">No organization performance records returned.</p>;
    }

    return (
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
                    {report.organizations.map(org => (
                        <tr key={org.id}>
                            <td>
                                <strong>{org.name}</strong>
                                <small>{org.code}</small>
                            </td>
                            <td>{label(org.status)}</td>
                            <td>{metric(org.totalTickets)}</td>
                            <td>{metric(org.openTickets)}</td>
                            <td>{metric(org.completedTickets)}</td>
                            <td>{metric(org.criticalOpenTickets)}</td>
                            <td>{metric(org.unassignedOpenTickets)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function TeamsReportTable({ report }) {
    if (!report?.teams?.length) {
        return <p className="v2-muted">No support team performance records returned.</p>;
    }

    return (
        <div className="live-table-scroll">
            <table className="live-table">
                <thead>
                    <tr>
                        <th>Team</th>
                        <th>Organization</th>
                        <th>Service Desk Admin</th>
                        <th>Members</th>
                        <th>Total</th>
                        <th>Open</th>
                        <th>Unassigned</th>
                        <th>Pending review</th>
                        <th>Reopened</th>
                        <th>Completed</th>
                        <th>Avg resolution</th>
                    </tr>
                </thead>
                <tbody>
                    {report.teams.map(team => (
                        <tr key={team.id}>
                            <td><strong>{team.name}</strong></td>
                            <td>{team.organizationName}</td>
                            <td>{team.leadName || '—'}</td>
                            <td>{metric(team.memberCount)}</td>
                            <td>{metric(team.totalTickets)}</td>
                            <td>{metric(team.openTickets)}</td>
                            <td>{metric(team.unassignedTickets)}</td>
                            <td>{metric(team.pendingReviewTickets)}</td>
                            <td>{metric(team.reopenedTickets)}</td>
                            <td>{metric(team.completedTickets)}</td>
                            <td>{duration(team.averageResolutionMinutes)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function MemberPerformanceTable({ members }) {
    if (!Array.isArray(members) || members.length === 0) {
        return <p className="v2-muted">No staff performance records in this period.</p>;
    }

    return (
        <div className="live-table-scroll">
            <table className="live-table">
                <thead>
                    <tr>
                        <th>Staff member</th>
                        <th>Role</th>
                        <th>Assigned</th>
                        <th>Completed</th>
                        <th>Pending review</th>
                        <th>Reopened</th>
                        <th>SLA compliance</th>
                        <th>Avg response</th>
                        <th>Avg resolution</th>
                    </tr>
                </thead>
                <tbody>
                    {members.map(member => (
                        <tr key={member.id}>
                            <td>
                                <strong>{member.name}</strong>
                                <small>{member.username}</small>
                            </td>
                            <td>{getRoleLabel(member.role)}</td>
                            <td>{metric(member.assigned)}</td>
                            <td>{metric(member.completed)}</td>
                            <td>{metric(member.pendingReview)}</td>
                            <td>{metric(member.reopened)}</td>
                            <td>{percentage(member.slaCompliancePercentage)}</td>
                            <td>{duration(member.averageResponseMinutes)}</td>
                            <td>{duration(member.averageResolutionMinutes)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export default function ReportsPage({ user }) {
    const role = user?.role || 'super_admin';
    const isSuperAdmin = role === 'super_admin';
    const [organizationId, setOrganizationId] = useState('');
    const [teamId, setTeamId] = useState('');
    const [organizations, setOrganizations] = useState([]);
    const [teams, setTeams] = useState([]);
    const [days, setDays] = useState(30);
    const [page, setPage] = useState(1);
    const [revision, setRevision] = useState(0);
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!isSuperAdmin) return undefined;
        const controller = new AbortController();
        organizationsApi.listOrganizations({ limit: 100, sortBy: 'name', sortOrder: 'asc' }, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    setOrganizations(response?.data?.organizations || []);
                }
            })
            .catch(() => {});
        return () => controller.abort();
    }, [isSuperAdmin]);

    useEffect(() => {
        if (!isSuperAdmin) return undefined;
        const controller = new AbortController();
        teamsApi.listTeams({
            ...(organizationId ? { organizationId } : {}),
            limit: 100,
            sortBy: 'name',
            sortOrder: 'asc'
        }, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    setTeams(response?.data?.teams || []);
                }
            })
            .catch(() => {});
        return () => controller.abort();
    }, [isSuperAdmin, organizationId]);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setResult(null);

        getDashboard(role, {
            days,
            page,
            organizationId: isSuperAdmin ? organizationId || undefined : undefined,
            teamId: isSuperAdmin ? teamId || undefined : undefined,
            signal: controller.signal
        }).then(response => {
            if (!controller.signal.aborted) setResult(response);
        }).catch(error => {
            if (!controller.signal.aborted) {
                setResult({
                    data: {},
                    errors: { summary: error.message }
                });
            }
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });

        return () => controller.abort();
    }, [role, days, page, organizationId, teamId, revision, isSuperAdmin]);

    const data = result?.data || {};
    const errors = result?.errors || {};
    const trends = data.trends?.trends || [];
    const performance = data.performance;

    return (
        <div className="v2-page live-dashboard">
            <div className="v2-page-heading">
                <div>
                    <span className="live-eyebrow">
                        {isSuperAdmin ? 'PLATFORM ANALYTICS' : 'TEAM ANALYTICS'}
                    </span>
                    <h1>{isSuperAdmin ? 'Reports' : 'Team reports'}</h1>
                    <p>
                        {isSuperAdmin
                            ? 'Platform, organization, and support team analytics from verified backend reports.'
                            : `${user?.teamName ? `${user.teamName} — ` : ''}Team SLA outcomes, ticket trends, and member performance metrics.`}
                    </p>
                </div>
                <div className="live-actions">
                    {isSuperAdmin && (
                        <>
                            <label className="live-report-period">
                                Organization
                                <select
                                    value={organizationId}
                                    onChange={event => {
                                        setOrganizationId(event.target.value);
                                        setTeamId('');
                                        setPage(1);
                                    }}
                                >
                                    <option value="">All organizations</option>
                                    {organizations.map(org => (
                                        <option key={org.id} value={org.id}>
                                            {org.name} ({org.code})
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="live-report-period">
                                Support team
                                <select
                                    value={teamId}
                                    onChange={event => {
                                        setTeamId(event.target.value);
                                        setPage(1);
                                    }}
                                >
                                    <option value="">All teams</option>
                                    {teams.map(team => (
                                        <option key={team.id} value={team.id}>
                                            {team.name}{organizationId ? '' : ` — ${team.organization_name}`}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </>
                    )}
                    <label className="live-report-period">
                        Reporting period
                        <select
                            value={days}
                            onChange={event => {
                                setDays(Number(event.target.value));
                                setPage(1);
                            }}
                        >
                            <option value={7}>Last 7 days</option>
                            <option value={30}>Last 30 days</option>
                            <option value={90}>Last 90 days</option>
                        </select>
                    </label>
                    <button
                        type="button"
                        className="live-secondary-button"
                        onClick={() => setRevision(value => value + 1)}
                        disabled={loading}
                    >
                        <RefreshCw size={16} /> Refresh
                    </button>
                </div>
            </div>

            {loading ? (
                <section className="v2-panel" role="status">
                    <div className="integration-empty">
                        <RefreshCw className="live-spinner" size={27} />
                        <p>Loading reports…</p>
                    </div>
                </section>
            ) : (
                <>
                    {errors.summary && (
                        <p className="live-error" role="alert">{errors.summary}</p>
                    )}
                    <div className="live-performance">
                        <div>
                            <small>Average response</small>
                            <strong>{duration(performance?.averageResponseMinutes)}</strong>
                        </div>
                        <div>
                            <small>Average resolution</small>
                            <strong>{duration(performance?.averageResolutionMinutes)}</strong>
                        </div>
                        <div>
                            <small>Completion rate</small>
                            <strong>{percentage(performance?.completionPercentage)}</strong>
                        </div>
                        <div>
                            <small>Pending reviews</small>
                            <strong>{metric(performance?.pendingReviews)}</strong>
                        </div>
                        <div>
                            <small>Rework / Reopened</small>
                            <strong>{metric(performance?.reopenedTickets)}</strong>
                        </div>
                    </div>

                    <ReportPanel title={`Ticket activity — last ${days} days`} error={errors.trends}>
                        {trends.length === 0 ? (
                            <p className="v2-muted">No trend records returned.</p>
                        ) : (
                            <div className="live-table-scroll">
                                <table className="live-table">
                                    <thead>
                                        <tr>
                                            <th>Date (UTC)</th>
                                            <th>Created</th>
                                            <th>Resolved</th>
                                            <th>Closed</th>
                                            <th>Reopened</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {trends.map(row => (
                                            <tr key={row.date}>
                                                <td>{row.date}</td>
                                                <td>{metric(row.created)}</td>
                                                <td>{metric(row.resolved)}</td>
                                                <td>{metric(row.closed)}</td>
                                                <td>{metric(row.reopened)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </ReportPanel>

                    <ReportPanel title="SLA outcomes" error={errors.sla}>
                        <SlaTable report={data.sla} />
                    </ReportPanel>

                    <ReportPanel title="Team performance breakdown" error={errors.teams}>
                        <TeamsReportTable report={data.teams} />
                    </ReportPanel>

                    <ReportPanel title="Member performance" error={errors.performance}>
                        <MemberPerformanceTable members={performance?.members} />
                    </ReportPanel>

                    {isSuperAdmin && (
                        <ReportPanel title="Organization performance" error={errors.organizations}>
                            <Organizations report={data.organizations} />
                            {data.organizations?.pagination && (
                                <div className="live-pagination">
                                    <span>
                                        Page {data.organizations.pagination.page} of{' '}
                                        {Math.max(data.organizations.pagination.totalPages, 1)}
                                    </span>
                                    <div>
                                        <button
                                            type="button"
                                            className="live-secondary-button"
                                            disabled={!data.organizations.pagination.hasPreviousPage}
                                            onClick={() => setPage(value => value - 1)}
                                        >
                                            Previous
                                        </button>
                                        <button
                                            type="button"
                                            className="live-secondary-button"
                                            disabled={!data.organizations.pagination.hasNextPage}
                                            onClick={() => setPage(value => value + 1)}
                                        >
                                            Next
                                        </button>
                                    </div>
                                </div>
                            )}
                        </ReportPanel>
                    )}
                </>
            )}
        </div>
    );
}
