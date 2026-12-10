import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, Search, UserPlus, Users, UsersRound } from 'lucide-react';

import * as licensesApi from '../api/licenses.js';
import * as teamsApi from '../api/teams.js';
import * as ticketsApi from '../api/tickets.js';
import * as usersApi from '../api/users.js';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import DataTable from '../components/management/DataTable.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import StatusBadge from '../components/management/StatusBadge.jsx';
import TicketStatusBadge from '../components/tickets/TicketStatusBadge.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { getRoleLabel } from '../config/roles.js';
import '../styles/management.css';
import '../styles/live-dashboard.css';

function utf8Length(value) {
    return new TextEncoder().encode(value).length;
}

function getErrorMessage(error) {
    const details = Array.isArray(error?.errors)
        ? error.errors.map(item => `${item.field ? `${item.field}: ` : ''}${item.message}`).join(' ')
        : '';
    return details
        ? `${error.message || 'Invalid request data'} ${details}`
        : error?.message || 'Unable to complete request.';
}

function AccountFormModal({ action, mode, record, team, organizationId, busy, onClose, onSubmit }) {
    const noun = mode === 'clients' ? 'Client' : 'Technician';
    const [form, setForm] = useState({
        name: record?.name || '',
        username: record?.username || '',
        email: record?.email || '',
        password: '',
        confirmPassword: '',
        status: record?.status || 'active',
        reason: ''
    });
    const [error, setError] = useState('');
    const [license, setLicense] = useState(null);

    useEffect(() => {
        if (action !== 'create' || !organizationId) return undefined;
        const controller = new AbortController();
        licensesApi.getLicense(organizationId, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) setLicense(response.data);
            })
            .catch(() => {});
        return () => controller.abort();
    }, [action, organizationId]);

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function submit(event) {
        event.preventDefault();
        setError('');

        if (action === 'create') {
            if (license && (!license.access?.canWrite || (license.available_user_slots !== null && Number(license.available_user_slots) < 1))) {
                setError(
                    !license.access?.canWrite
                        ? `License is ${license.license_status}; creation is blocked.`
                        : 'Organization user limit has been reached.'
                );
                return;
            }
            if (form.password !== form.confirmPassword) {
                setError('Password and confirmation do not match.');
                return;
            }
            if (form.password.length < 12 || utf8Length(form.password) > 72) {
                setError('Password must be 12 characters and no more than 72 UTF-8 bytes.');
                return;
            }
            await onSubmit({
                name: form.name.trim(),
                username: form.username.trim().toLowerCase(),
                email: form.email.trim(),
                password: form.password
            }).catch(err => setError(getErrorMessage(err)));
            return;
        }

        if (action === 'edit') {
            await onSubmit({
                name: form.name.trim(),
                username: form.username.trim().toLowerCase(),
                email: form.email.trim()
            }).catch(err => setError(getErrorMessage(err)));
            return;
        }

        if (action === 'status') {
            if (form.status === record.status) {
                setError('Choose a different account status.');
                return;
            }
            if (form.reason.trim().length < 3) {
                setError('Reason must contain 3–1000 characters.');
                return;
            }
            await onSubmit({ status: form.status, reason: form.reason.trim() }).catch(err => setError(getErrorMessage(err)));
            return;
        }

        if (action === 'reset') {
            if (form.password.length < 12 || utf8Length(form.password) > 72) {
                setError('Password must be 12 characters and no more than 72 UTF-8 bytes.');
                return;
            }
            if (form.reason.trim().length < 3) {
                setError('Reason must contain 3–1000 characters.');
                return;
            }
            await onSubmit({ password: form.password, reason: form.reason.trim() }).catch(err => setError(getErrorMessage(err)));
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            {action === 'create' && (
                <>
                    <p className="management-muted">
                        Registers a new {noun} inside <strong>{team?.name || 'your support team'}</strong>.
                    </p>
                    {license && (
                        <p className={license.access?.canWrite ? 'management-success' : 'management-error'}>
                            License {license.license_status} — {license.available_user_slots === null
                                ? 'unlimited user slots'
                                : `${license.available_user_slots} user slot(s) available`}
                        </p>
                    )}
                </>
            )}
            {action === 'status' && record?.role === 'team_member' && form.status !== 'active' && (
                <p className="management-inline-status">
                    Suspending or deactivating an active Technician revokes their sessions and automatically reassigns their open tickets back to you.
                </p>
            )}
            {['create', 'edit'].includes(action) && (
                <div className="management-form-grid">
                    <label className="management-field">
                        <span>Name</span>
                        <input value={form.name} onChange={event => update('name', event.target.value)} minLength={2} maxLength={150} required />
                    </label>
                    <label className="management-field">
                        <span>Username</span>
                        <input value={form.username} onChange={event => update('username', event.target.value)} minLength={3} maxLength={100} pattern="[a-zA-Z0-9._-]+" required />
                    </label>
                    <label className="management-field">
                        <span>Email</span>
                        <input type="email" value={form.email} onChange={event => update('email', event.target.value)} maxLength={254} required />
                    </label>
                    {action === 'create' && (
                        <>
                            <label className="management-field">
                                <span>Temporary password</span>
                                <input type="password" autoComplete="new-password" value={form.password} onChange={event => update('password', event.target.value)} minLength={12} maxLength={72} required />
                                <small>Minimum 12 characters; maximum 72 UTF-8 bytes.</small>
                            </label>
                            <label className="management-field">
                                <span>Confirm password</span>
                                <input type="password" autoComplete="new-password" value={form.confirmPassword} onChange={event => update('confirmPassword', event.target.value)} minLength={12} maxLength={72} required />
                            </label>
                        </>
                    )}
                </div>
            )}
            {action === 'status' && (
                <>
                    <label className="management-field">
                        <span>Account status</span>
                        <select value={form.status} onChange={event => update('status', event.target.value)}>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                    <label className="management-field">
                        <span>Reason</span>
                        <textarea rows={3} value={form.reason} onChange={event => update('reason', event.target.value)} minLength={3} maxLength={1000} required />
                    </label>
                </>
            )}
            {action === 'reset' && (
                <>
                    <label className="management-field">
                        <span>New temporary password</span>
                        <input type="password" autoComplete="new-password" value={form.password} onChange={event => update('password', event.target.value)} minLength={12} maxLength={72} required />
                    </label>
                    <label className="management-field">
                        <span>Reason</span>
                        <textarea rows={3} value={form.reason} onChange={event => update('reason', event.target.value)} minLength={3} maxLength={1000} required />
                    </label>
                </>
            )}
            {error && <p className="management-error" role="alert">{error}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="submit" className="management-button primary" disabled={busy}>
                    {busy ? 'Saving...' : action === 'create' ? `Register ${noun}` : action === 'edit' ? 'Save profile' : 'Continue'}
                </button>
            </div>
        </form>
    );
}

export default function TeamManagementPortalPage({ mode = 'team', onOpenTicket }) {
    const { user } = useAuth();
    const isClientsMode = mode === 'clients';
    const teamId = user.teamId;

    const [team, setTeam] = useState(null);
    const [workload, setWorkload] = useState(null);
    const [members, setMembers] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({
        role: isClientsMode ? 'client' : 'all',
        status: 'all',
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 1,
        limit: 20
    });
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [success, setSuccess] = useState('');
    const [refresh, setRefresh] = useState(0);

    const [dialogAction, setDialogAction] = useState('');
    const [targetUser, setTargetUser] = useState(null);
    const [detailData, setDetailData] = useState(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [confirm, setConfirm] = useState(null);
    const [busy, setBusy] = useState(false);
    const pendingRef = useRef(false);

    useEffect(() => {
        setFilters(current => ({
            ...current,
            role: isClientsMode ? 'client' : 'all',
            page: 1
        }));
    }, [isClientsMode]);

    useEffect(() => {
        if (!teamId) {
            setLoading(false);
            setLoadError('Your session is not assigned to a support team.');
            return undefined;
        }

        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            setLoadError('');
            try {
                const calls = [
                    teamsApi.listTeamMembers(teamId, {
                        ...filters,
                        ...(isClientsMode ? { role: 'client' } : {}),
                        ...(search.trim() ? { search: search.trim() } : {})
                    }, controller.signal)
                ];
                if (!isClientsMode) {
                    calls.push(teamsApi.getTeamWorkload(teamId, controller.signal));
                }

                const [membersRes, workloadRes] = await Promise.all(calls);
                if (controller.signal.aborted) return;

                setTeam(membersRes?.data?.team || workloadRes?.data?.team || null);
                setMembers(membersRes?.data?.members || []);
                setPagination(membersRes?.data?.pagination || null);
                setWorkload(workloadRes?.data || null);
            } catch (error) {
                if (error.name !== 'AbortError') {
                    setLoadError(getErrorMessage(error));
                }
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, 250);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [teamId, filters, search, isClientsMode, refresh]);

    async function openDetails(row) {
        setTargetUser(row);
        setDetailData(null);
        setDetailsLoading(true);
        setDialogAction('details');
        try {
            const requests = [usersApi.getUser(row.id)];
            if (isClientsMode || row.role === 'client') {
                requests.push(ticketsApi.listTickets({ createdBy: row.id, limit: 10 }));
            }
            const [userRes, ticketsRes] = await Promise.all(requests);
            setDetailData({
                user: userRes.data,
                tickets: ticketsRes?.data?.tickets || []
            });
        } catch (error) {
            setDetailData({ error: getErrorMessage(error) });
        } finally {
            setDetailsLoading(false);
        }
    }

    async function executeMutation(action, payload) {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setBusy(true);
        setSuccess('');
        setLoadError('');
        try {
            if (action === 'create') {
                if (isClientsMode) {
                    await teamsApi.createTeamClient(teamId, payload);
                    setSuccess(`Client "${payload.name}" registered in ${team?.name || 'your team'}.`);
                } else {
                    await teamsApi.createTeamMember(teamId, payload);
                    setSuccess(`Technician "${payload.name}" added to ${team?.name || 'your team'}.`);
                }
            } else if (action === 'edit') {
                await usersApi.updateUser(targetUser.id, payload);
                setSuccess('Account profile updated successfully.');
            } else if (action === 'status') {
                const response = await usersApi.updateUserStatus(targetUser.id, payload);
                const reassigned = Number(response?.data?.reassignedTicketsCount || 0);
                setSuccess(
                    reassigned > 0
                        ? `Account status updated. ${reassigned} active ticket${reassigned === 1 ? ' was' : 's were'} automatically reassigned to you as Service Desk Admin.`
                        : 'Account status updated successfully.'
                );
            } else if (action === 'reset') {
                await usersApi.resetUserPassword(targetUser.id, payload);
                setSuccess('Password reset successfully. User must change it on next sign-in.');
            }
            setDialogAction('');
            setTargetUser(null);
            setConfirm(null);
            setRefresh(v => v + 1);
        } catch (error) {
            setConfirm(null);
            if (action === 'status' || action === 'reset') {
                setLoadError(getErrorMessage(error));
                setDialogAction('');
            } else {
                throw error;
            }
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    function handleDialogSubmit(payload) {
        if (dialogAction === 'status' || dialogAction === 'reset') {
            setConfirm({ action: dialogAction, payload });
            return Promise.resolve();
        }
        return executeMutation(dialogAction, payload);
    }

    const workloadById = new Map(
        (workload?.members || []).map(item => [item.id, item])
    );

    const columns = [
        {
            key: 'name',
            label: 'Name',
            render: row => (
                <>
                    <strong>{row.name}</strong>
                    <small className="management-subline">{row.username}</small>
                </>
            )
        },
        { key: 'email', label: 'Email' },
        ...(!isClientsMode ? [
            { key: 'role', label: 'Role', render: row => getRoleLabel(row.role) },
            {
                key: 'workload',
                label: 'Active / Completed',
                render: row => {
                    const wl = workloadById.get(row.id);
                    if (row.role === 'client') return '—';
                    return wl ? `${wl.open} open · ${wl.pendingReview} review · ${wl.completed} done` : '0 open';
                }
            }
        ] : []),
        { key: 'status', label: 'Status', render: row => <StatusBadge status={row.status} /> },
        {
            key: 'last_login_at',
            label: 'Last login',
            render: row => row.last_login_at ? new Date(row.last_login_at).toLocaleString() : 'Never'
        },
        {
            key: 'actions',
            label: 'Actions',
            render: row => {
                const isSelfLead = row.id === user.id || row.role === 'administrator';
                return (
                    <div className="management-row-actions">
                        <button type="button" className="management-link-button" onClick={() => openDetails(row)}>View</button>
                        {!isSelfLead && (
                            <>
                                <button type="button" className="management-link-button" onClick={() => { setTargetUser(row); setDialogAction('edit'); }}>Edit</button>
                                <button type="button" className="management-link-button" onClick={() => { setTargetUser(row); setDialogAction('status'); }}>Status</button>
                                <button type="button" className="management-link-button" onClick={() => { setTargetUser(row); setDialogAction('reset'); }}>Reset password</button>
                            </>
                        )}
                    </div>
                );
            }
        }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow">
                        {isClientsMode ? <Users size={15} /> : <UsersRound size={15} />}
                        {' '}{team?.name || user.teamName || 'Support Team'}
                    </span>
                    <h1>{isClientsMode ? 'Team Clients' : 'My Team'}</h1>
                    <p>
                        {isClientsMode
                            ? 'Register and manage Client accounts routed to your support team.'
                            : 'Manage Technicians, review active workload, and suspend accounts with automatic ticket handover.'}
                    </p>
                </div>
                <div className="management-heading-actions">
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(v => v + 1)} disabled={loading}>
                        <RefreshCw size={16} /> Refresh
                    </button>
                    <button
                        type="button"
                        className="management-button primary"
                        onClick={() => {
                            setTargetUser(null);
                            setSuccess('');
                            setDialogAction('create');
                        }}
                    >
                        <UserPlus size={17} /> {isClientsMode ? 'Register Client' : 'Add Technician'}
                    </button>
                </div>
            </div>

            {success && <p className="management-success" role="status">{success}</p>}
            {loadError && (
                <div className="management-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>{loadError}</span>
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(v => v + 1)}>
                        Retry
                    </button>
                </div>
            )}

            {!isClientsMode && workload && (
                <div className="live-performance" style={{ marginBottom: '16px' }}>
                    <div>
                        <small>Unassigned team queue</small>
                        <strong>{workload.unassigned ?? 0}</strong>
                    </div>
                    <div>
                        <small>Awaiting review</small>
                        <strong>{workload.pendingReview ?? 0}</strong>
                    </div>
                    <div>
                        <small>Reopened / Rework</small>
                        <strong>{workload.reopened ?? 0}</strong>
                    </div>
                </div>
            )}

            <section className="management-panel">
                <div className="management-filters">
                    <label className="management-search">
                        <Search size={17} />
                        <span className="management-visually-hidden">Search directory</span>
                        <input
                            value={search}
                            onChange={event => {
                                setSearch(event.target.value);
                                setFilters(current => ({ ...current, page: 1 }));
                            }}
                            placeholder="Search name, username or email"
                        />
                    </label>
                    {!isClientsMode && (
                        <label className="management-filter">
                            <span>Role</span>
                            <select value={filters.role} onChange={event => setFilters(current => ({ ...current, role: event.target.value, page: 1 }))}>
                                <option value="all">All team roles</option>
                                <option value="administrator">Service Desk Admin</option>
                                <option value="team_member">Technician</option>
                                <option value="client">Client</option>
                            </select>
                        </label>
                    )}
                    <label className="management-filter">
                        <span>Status</span>
                        <select value={filters.status} onChange={event => setFilters(current => ({ ...current, status: event.target.value, page: 1 }))}>
                            <option value="all">All statuses</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                </div>

                <DataTable
                    columns={columns}
                    rows={members}
                    loading={loading}
                    emptyMessage={isClientsMode ? 'No clients belong to this team yet.' : 'No team accounts match these filters.'}
                />
                <Pagination pagination={pagination} onPageChange={page => setFilters(current => ({ ...current, page }))} />
            </section>

            <FormDialog
                open={Boolean(dialogAction)}
                title={
                    dialogAction === 'create'
                        ? (isClientsMode ? 'Register Client' : 'Add Technician')
                        : dialogAction === 'edit'
                            ? 'Edit profile'
                            : dialogAction === 'status'
                                ? 'Change account status'
                                : dialogAction === 'reset'
                                    ? 'Reset password'
                                    : `${targetUser?.name || 'Account'} details`
                }
                onClose={() => !busy && setDialogAction('')}
                busy={busy}
            >
                {dialogAction === 'details' ? (
                    detailsLoading ? (
                        <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading account details" />
                    ) : detailData?.error ? (
                        <p className="management-error" role="alert">{detailData.error}</p>
                    ) : detailData?.user ? (
                        <>
                            <dl className="management-detail-grid">
                                <dt>Name</dt><dd>{detailData.user.name}</dd>
                                <dt>Username</dt><dd>{detailData.user.username}</dd>
                                <dt>Email</dt><dd>{detailData.user.email}</dd>
                                <dt>Support team</dt><dd>{detailData.user.team_name || team?.name || '—'}</dd>
                                <dt>Role</dt><dd>{getRoleLabel(detailData.user.role)}</dd>
                                <dt>Status</dt><dd><StatusBadge status={detailData.user.status} /></dd>
                                <dt>Last login</dt><dd>{detailData.user.last_login_at ? new Date(detailData.user.last_login_at).toLocaleString() : 'Never'}</dd>
                            </dl>
                            {(isClientsMode || detailData.user.role === 'client') && (
                                <div style={{ marginTop: '14px' }}>
                                    <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', color: 'var(--niteops-text)' }}>
                                        Recent Client Tickets
                                    </h3>
                                    {detailData.tickets.length === 0 ? (
                                        <p className="management-muted">No tickets submitted by this client yet.</p>
                                    ) : (
                                        <div className="live-table-scroll">
                                            <table className="live-table">
                                                <thead>
                                                    <tr>
                                                        <th>Ticket</th>
                                                        <th>Subject</th>
                                                        <th>Status</th>
                                                        <th>Action</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {detailData.tickets.map(ticket => (
                                                        <tr key={ticket.id}>
                                                            <td>#{ticket.ticket_number}</td>
                                                            <td>{ticket.subject}</td>
                                                            <td><TicketStatusBadge status={ticket.status} reviewStatus={ticket.review_status} /></td>
                                                            <td>
                                                                {onOpenTicket && (
                                                                    <button
                                                                        type="button"
                                                                        className="management-link-button"
                                                                        onClick={() => {
                                                                            setDialogAction('');
                                                                            onOpenTicket(ticket.id);
                                                                        }}
                                                                    >
                                                                        Open
                                                                    </button>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    )}
                                </div>
                            )}
                            <div className="management-dialog-actions">
                                <button type="button" className="management-button secondary" onClick={() => setDialogAction('')}>Close</button>
                            </div>
                        </>
                    ) : null
                ) : (
                    <AccountFormModal
                        key={`${dialogAction}-${targetUser?.id || 'new'}`}
                        action={dialogAction}
                        mode={mode}
                        record={targetUser}
                        team={team}
                        organizationId={user.organizationId}
                        busy={busy}
                        onClose={() => setDialogAction('')}
                        onSubmit={handleDialogSubmit}
                    />
                )}
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirm)}
                title={confirm?.action === 'status' ? 'Confirm status change' : 'Confirm password reset'}
                message={
                    confirm?.action === 'status'
                        ? `Change ${targetUser?.name || 'account'} status to ${confirm.payload.status}? Active sessions will be revoked${targetUser?.role === 'team_member' && confirm.payload.status !== 'active' ? ' and active assigned tickets will be reassigned to you.' : '.'}`
                        : `Reset password for ${targetUser?.name || 'account'}? They must set a new password at next sign-in.`
                }
                confirmLabel={confirm?.action === 'status' ? 'Update status' : 'Reset password'}
                danger={confirm?.action === 'status' && confirm?.payload?.status !== 'active'}
                busy={busy}
                onCancel={() => setConfirm(null)}
                onConfirm={() => executeMutation(confirm.action, confirm.payload)}
            />
        </section>
    );
}

