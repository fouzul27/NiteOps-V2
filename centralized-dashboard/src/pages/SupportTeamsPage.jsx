import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Search, UsersRound } from 'lucide-react';

import * as licensesApi from '../api/licenses.js';
import * as organizationsApi from '../api/organizations.js';
import * as teamsApi from '../api/teams.js';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import DataTable from '../components/management/DataTable.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import StatusBadge from '../components/management/StatusBadge.jsx';
import { getRoleLabel } from '../config/roles.js';
import { useAuth } from '../hooks/useAuth.js';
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

function TeamCreateForm({ organizations, busy, onClose, onSubmit }) {
    const [form, setForm] = useState({
        organizationId: organizations[0]?.id || '',
        name: '',
        description: '',
        leadName: '',
        leadUsername: '',
        leadEmail: '',
        leadPassword: '',
        leadConfirmPassword: ''
    });
    const [error, setError] = useState('');
    const [license, setLicense] = useState(null);
    const [licenseLoading, setLicenseLoading] = useState(false);

    useEffect(() => {
        if (!form.organizationId) {
            setLicense(null);
            return undefined;
        }
        const controller = new AbortController();
        setLicenseLoading(true);
        licensesApi.getLicense(form.organizationId, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) setLicense(response.data);
            })
            .catch(() => {
                if (!controller.signal.aborted) setLicense(null);
            })
            .finally(() => {
                if (!controller.signal.aborted) setLicenseLoading(false);
            });
        return () => controller.abort();
    }, [form.organizationId]);

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function submit(event) {
        event.preventDefault();
        setError('');

        if (!form.organizationId) {
            setError('Select an organization.');
            return;
        }
        if (form.name.trim().length < 2 || form.name.trim().length > 150) {
            setError('Team name must contain 2–150 characters.');
            return;
        }
        if (form.leadPassword !== form.leadConfirmPassword) {
            setError('Service Desk Admin password and confirmation do not match.');
            return;
        }
        if (
            form.leadPassword.length < 12 ||
            utf8Length(form.leadPassword) > 72
        ) {
            setError('Password must be 12 characters and at most 72 UTF-8 bytes.');
            return;
        }

        try {
            await onSubmit({
                organizationId: form.organizationId,
                name: form.name.trim(),
                description: form.description.trim() || null,
                lead: {
                    name: form.leadName.trim(),
                    username: form.leadUsername.trim().toLowerCase(),
                    email: form.leadEmail.trim(),
                    password: form.leadPassword
                }
            });
        } catch (requestError) {
            setError(getErrorMessage(requestError));
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            <p className="management-muted">
                Creates an operational support team and registers its single designated Service Desk Admin atomically.
            </p>
            {licenseLoading && (
                <p className="management-inline-status" role="status">
                    Checking organization license & capacity...
                </p>
            )}
            {license && (
                <p className={license.access?.canWrite ? 'management-success' : 'management-error'}>
                    License {license.license_status} — {license.available_user_slots === null
                        ? 'unlimited user slots'
                        : `${license.available_user_slots} slot(s) remaining`}
                </p>
            )}
            <div className="management-form-grid">
                <label className="management-field">
                    <span>Organization</span>
                    <select
                        value={form.organizationId}
                        onChange={event => update('organizationId', event.target.value)}
                        required
                    >
                        <option value="">Select organization</option>
                        {organizations.map(org => (
                            <option key={org.id} value={org.id}>
                                {org.name} ({org.code})
                            </option>
                        ))}
                    </select>
                </label>
                <label className="management-field">
                    <span>Support team name</span>
                    <input
                        value={form.name}
                        onChange={event => update('name', event.target.value)}
                        minLength={2}
                        maxLength={150}
                        placeholder="e.g. Infrastructure Support"
                        required
                    />
                </label>
                <label className="management-field">
                    <span>Description <small>(optional)</small></span>
                    <input
                        value={form.description}
                        onChange={event => update('description', event.target.value)}
                        maxLength={1000}
                    />
                </label>
                <label className="management-field">
                    <span>Service Desk Admin name</span>
                    <input
                        value={form.leadName}
                        onChange={event => update('leadName', event.target.value)}
                        minLength={2}
                        maxLength={150}
                        required
                    />
                </label>
                <label className="management-field">
                    <span>Service Desk Admin username</span>
                    <input
                        value={form.leadUsername}
                        onChange={event => update('leadUsername', event.target.value)}
                        minLength={3}
                        maxLength={100}
                        pattern="[a-zA-Z0-9._-]+"
                        required
                    />
                </label>
                <label className="management-field">
                    <span>Service Desk Admin email</span>
                    <input
                        type="email"
                        value={form.leadEmail}
                        onChange={event => update('leadEmail', event.target.value)}
                        maxLength={254}
                        required
                    />
                </label>
                <label className="management-field">
                    <span>Temporary password</span>
                    <input
                        type="password"
                        autoComplete="new-password"
                        value={form.leadPassword}
                        onChange={event => update('leadPassword', event.target.value)}
                        minLength={12}
                        maxLength={72}
                        required
                    />
                    <small>Minimum 12 characters; avoid common passwords.</small>
                </label>
                <label className="management-field">
                    <span>Confirm password</span>
                    <input
                        type="password"
                        autoComplete="new-password"
                        value={form.leadConfirmPassword}
                        onChange={event => update('leadConfirmPassword', event.target.value)}
                        minLength={12}
                        maxLength={72}
                        required
                    />
                </label>
            </div>
            {error && <p className="management-error" role="alert">{error}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>
                    Cancel
                </button>
                <button type="submit" className="management-button primary" disabled={busy}>
                    {busy ? 'Creating...' : 'Create team & admin'}
                </button>
            </div>
        </form>
    );
}

function TeamMemberCreateForm({ team, busy, onClose, onSubmit }) {
    const [form, setForm] = useState({
        name: '',
        username: '',
        email: '',
        password: '',
        confirmPassword: ''
    });
    const [error, setError] = useState('');

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function submit(event) {
        event.preventDefault();
        setError('');

        if (form.password !== form.confirmPassword) {
            setError('Password and confirmation do not match.');
            return;
        }
        if (form.password.length < 12 || utf8Length(form.password) > 72) {
            setError('Password must contain 12 characters and at most 72 UTF-8 bytes.');
            return;
        }

        try {
            await onSubmit({
                name: form.name.trim(),
                username: form.username.trim().toLowerCase(),
                email: form.email.trim(),
                password: form.password
            });
        } catch (requestError) {
            setError(getErrorMessage(requestError));
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            <p className="management-muted">
                Registers a new Technician in <strong>{team.name}</strong> ({team.organization_name}).
            </p>
            <div className="management-form-grid">
                <label className="management-field">
                    <span>Full name</span>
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
                <label className="management-field">
                    <span>Temporary password</span>
                    <input type="password" autoComplete="new-password" value={form.password} onChange={event => update('password', event.target.value)} minLength={12} maxLength={72} required />
                </label>
                <label className="management-field">
                    <span>Confirm password</span>
                    <input type="password" autoComplete="new-password" value={form.confirmPassword} onChange={event => update('confirmPassword', event.target.value)} minLength={12} maxLength={72} required />
                </label>
            </div>
            {error && <p className="management-error" role="alert">{error}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="submit" className="management-button primary" disabled={busy}>
                    {busy ? 'Registering...' : 'Register Technician'}
                </button>
            </div>
        </form>
    );
}

export default function SupportTeamsPage() {
    const { user } = useAuth();
    const isSuperAdmin = user?.role === 'super_admin';
    const [organizations, setOrganizations] = useState([]);
    const [teams, setTeams] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({
        organizationId: '',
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

    const [dialog, setDialog] = useState('');
    const [selectedTeam, setSelectedTeam] = useState(null);
    const [detailData, setDetailData] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [editForm, setEditForm] = useState({ name: '', description: '' });
    const [statusForm, setStatusForm] = useState({ status: 'active', reason: '' });
    const [dialogError, setDialogError] = useState('');
    const [confirmStatus, setConfirmStatus] = useState(null);
    const [busy, setBusy] = useState(false);
    const pendingRef = useRef(false);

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
    }, [refresh, isSuperAdmin]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            setLoadError('');
            try {
                const response = await teamsApi.listTeams({
                    ...filters,
                    ...(search.trim() ? { search: search.trim() } : {})
                }, controller.signal);
                setTeams(response?.data?.teams || []);
                setPagination(response?.data?.pagination || null);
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
    }, [filters, search, refresh]);

    function updateFilter(key, value) {
        setFilters(current => ({ ...current, [key]: value, page: 1 }));
    }

    async function openDetails(team) {
        setSelectedTeam(team);
        setDetailData(null);
        setDetailLoading(true);
        setDialog('details');
        try {
            const [teamRes, membersRes, workloadRes] = await Promise.all([
                teamsApi.getTeam(team.id),
                teamsApi.listTeamMembers(team.id, { limit: 100 }),
                teamsApi.getTeamWorkload(team.id)
            ]);
            setDetailData({
                team: teamRes.data,
                members: membersRes?.data?.members || [],
                workload: workloadRes?.data
            });
        } catch (error) {
            setDetailData({ error: getErrorMessage(error) });
        } finally {
            setDetailLoading(false);
        }
    }

    function openEdit(team) {
        setSelectedTeam(team);
        setEditForm({ name: team.name || '', description: team.description || '' });
        setDialogError('');
        setDialog('edit');
    }

    function openStatus(team) {
        setSelectedTeam(team);
        setStatusForm({ status: team.status || 'active', reason: '' });
        setDialogError('');
        setDialog('status');
    }

    function openAddMember(team) {
        setSelectedTeam(team);
        setDialogError('');
        setDialog('member');
    }

    async function handleCreateTeam(payload) {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setBusy(true);
        setSuccess('');
        try {
            await teamsApi.createTeam(payload);
            setDialog('');
            setSuccess(`Support team "${payload.name}" and Service Desk Admin created successfully.`);
            setRefresh(v => v + 1);
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    async function handleEditTeam(event) {
        event.preventDefault();
        if (pendingRef.current) return;
        setDialogError('');
        pendingRef.current = true;
        setBusy(true);
        try {
            await teamsApi.updateTeam(selectedTeam.id, {
                name: editForm.name.trim(),
                description: editForm.description.trim() || null
            });
            setDialog('');
            setSuccess('Support team updated successfully.');
            setRefresh(v => v + 1);
        } catch (error) {
            setDialogError(getErrorMessage(error));
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    async function executeStatusChange(payload) {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setBusy(true);
        setDialogError('');
        try {
            const response = await teamsApi.updateTeamStatus(selectedTeam.id, payload);
            const revoked = Number(response?.data?.revokedSessions || 0);
            setConfirmStatus(null);
            setDialog('');
            setSuccess(
                revoked > 0
                    ? `Team status updated (${revoked} active session(s) revoked).`
                    : 'Support team status updated successfully.'
            );
            setRefresh(v => v + 1);
        } catch (error) {
            setConfirmStatus(null);
            setDialogError(getErrorMessage(error));
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    async function handleAddMember(payload) {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setBusy(true);
        setSuccess('');
        try {
            await teamsApi.createTeamMember(selectedTeam.id, payload);
            setDialog('');
            setSuccess(`Technician "${payload.name}" added to ${selectedTeam.name}.`);
            setRefresh(v => v + 1);
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    const columns = [
        {
            key: 'name',
            label: 'Team',
            render: row => (
                <>
                    <strong>{row.name}</strong>
                    {row.description && <small className="management-subline">{row.description}</small>}
                </>
            )
        },
        { key: 'organization_name', label: 'Organization' },
        {
            key: 'lead_name',
            label: 'Designated Service Desk Admin',
            render: row => (
                <>
                    {row.lead_name || '—'}
                    {row.lead_username && <small className="management-subline">{row.lead_username}</small>}
                </>
            )
        },
        { key: 'status', label: 'Status', render: row => <StatusBadge status={row.status} /> },
        {
            key: 'member_count',
            label: 'Technicians / Clients',
            render: row => {
                const clients = Number(row.client_count ?? 0);
                return `${row.active_member_count ?? 0}/${row.member_count ?? 0} active · ${clients} ${clients === 1 ? 'client' : 'clients'}`;
            }
        },
        { key: 'open_ticket_count', label: 'Open tickets', render: row => row.open_ticket_count ?? 0 },
        {
            key: 'actions',
            label: 'Actions',
            render: row => (
                <div className="management-row-actions">
                    <button type="button" className="management-link-button" onClick={() => openDetails(row)}>View</button>
                    <button type="button" className="management-link-button" onClick={() => openEdit(row)}>Edit</button>
                    {isSuperAdmin && (
                        <button type="button" className="management-link-button" onClick={() => openStatus(row)}>Status</button>
                    )}
                    {row.status === 'active' && (
                        <button type="button" className="management-link-button" onClick={() => openAddMember(row)}>Add technician</button>
                    )}
                </div>
            )
        }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><UsersRound size={15} /> Administration</span>
                    <h1>Support Teams</h1>
                    <p>
                        {isSuperAdmin
                            ? 'Create support teams, register one Service Desk Admin per team, monitor team workload, and add Technicians.'
                            : 'View your assigned support team, monitor workload, and register Technicians.'}
                    </p>
                </div>
                <div className="management-heading-actions">
                    <button
                        type="button"
                        className="management-button secondary"
                        onClick={() => setRefresh(v => v + 1)}
                        disabled={loading}
                    >
                        <RefreshCw size={16} /> Refresh
                    </button>
                    {isSuperAdmin && (
                        <button
                            type="button"
                            className="management-button primary"
                            onClick={() => {
                                setSuccess('');
                                setDialogError('');
                                setDialog('create');
                            }}
                        >
                            <Plus size={17} /> Create support team
                        </button>
                    )}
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

            <section className="management-panel">
                <div className="management-filters">
                    <label className="management-search">
                        <Search size={17} />
                        <span className="management-visually-hidden">Search support teams</span>
                        <input
                            value={search}
                            onChange={event => {
                                setSearch(event.target.value);
                                setFilters(current => ({ ...current, page: 1 }));
                            }}
                            placeholder="Search team name, organization or Service Desk Admin"
                        />
                    </label>
                    {isSuperAdmin && (
                        <label className="management-filter">
                            <span>Organization</span>
                            <select value={filters.organizationId} onChange={event => updateFilter('organizationId', event.target.value)}>
                                <option value="">All organizations</option>
                                {organizations.map(org => (
                                    <option key={org.id} value={org.id}>{org.name} ({org.code})</option>
                                ))}
                            </select>
                        </label>
                    )}
                    <label className="management-filter">
                        <span>Status</span>
                        <select value={filters.status} onChange={event => updateFilter('status', event.target.value)}>
                            <option value="all">All statuses</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Sort by</span>
                        <select value={filters.sortBy} onChange={event => updateFilter('sortBy', event.target.value)}>
                            <option value="createdAt">Created</option>
                            <option value="name">Team name</option>
                            <option value="status">Status</option>
                            <option value="updatedAt">Last updated</option>
                        </select>
                    </label>
                </div>

                <DataTable
                    columns={columns}
                    rows={teams}
                    loading={loading}
                    emptyMessage="No support teams match these filters."
                />
                <Pagination
                    pagination={pagination}
                    onPageChange={page => setFilters(current => ({ ...current, page }))}
                />
            </section>

            <FormDialog open={dialog === 'create'} title="Create support team" onClose={() => !busy && setDialog('')} busy={busy}>
                <TeamCreateForm
                    organizations={organizations}
                    busy={busy}
                    onClose={() => setDialog('')}
                    onSubmit={handleCreateTeam}
                />
            </FormDialog>

            <FormDialog open={dialog === 'edit'} title={`Edit team — ${selectedTeam?.name || ''}`} onClose={() => !busy && setDialog('')} busy={busy}>
                <form className="management-form" onSubmit={handleEditTeam}>
                    <div className="management-form-grid">
                        <label className="management-field">
                            <span>Team name</span>
                            <input
                                value={editForm.name}
                                onChange={event => setEditForm(current => ({ ...current, name: event.target.value }))}
                                minLength={2}
                                maxLength={150}
                                required
                            />
                        </label>
                        <label className="management-field">
                            <span>Description <small>(optional)</small></span>
                            <input
                                value={editForm.description}
                                onChange={event => setEditForm(current => ({ ...current, description: event.target.value }))}
                                maxLength={1000}
                            />
                        </label>
                    </div>
                    {dialogError && <p className="management-error" role="alert">{dialogError}</p>}
                    <div className="management-dialog-actions">
                        <button type="button" className="management-button secondary" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                        <button type="submit" className="management-button primary" disabled={busy}>
                            {busy ? 'Saving...' : 'Save changes'}
                        </button>
                    </div>
                </form>
            </FormDialog>

            <FormDialog open={dialog === 'status'} title={`Team status — ${selectedTeam?.name || ''}`} onClose={() => !busy && setDialog('')} busy={busy}>
                <form
                    className="management-form"
                    onSubmit={event => {
                        event.preventDefault();
                        setDialogError('');
                        if (statusForm.status === selectedTeam?.status) {
                            setDialogError('Choose a different team status.');
                            return;
                        }
                        if (statusForm.reason.trim().length < 3) {
                            setDialogError('Reason must contain 3–1000 characters.');
                            return;
                        }
                        const payload = { status: statusForm.status, reason: statusForm.reason.trim() };
                        if (payload.status !== 'active') {
                            setConfirmStatus(payload);
                        } else {
                            executeStatusChange(payload);
                        }
                    }}
                >
                    <label className="management-field">
                        <span>Status</span>
                        <select value={statusForm.status} onChange={event => setStatusForm(current => ({ ...current, status: event.target.value }))}>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                    <label className="management-field">
                        <span>Reason</span>
                        <textarea
                            rows={3}
                            value={statusForm.reason}
                            onChange={event => setStatusForm(current => ({ ...current, reason: event.target.value }))}
                            minLength={3}
                            maxLength={1000}
                            required
                        />
                    </label>
                    {dialogError && <p className="management-error" role="alert">{dialogError}</p>}
                    <div className="management-dialog-actions">
                        <button type="button" className="management-button secondary" onClick={() => setDialog('')} disabled={busy}>Cancel</button>
                        <button type="submit" className="management-button primary" disabled={busy}>Continue</button>
                    </div>
                </form>
            </FormDialog>

            <FormDialog open={dialog === 'member' && Boolean(selectedTeam)} title="Register Technician" onClose={() => !busy && setDialog('')} busy={busy}>
                {selectedTeam && (
                    <TeamMemberCreateForm
                        team={selectedTeam}
                        busy={busy}
                        onClose={() => setDialog('')}
                        onSubmit={handleAddMember}
                    />
                )}
            </FormDialog>

            <FormDialog open={dialog === 'details'} title={`Support team details — ${selectedTeam?.name || ''}`} onClose={() => setDialog('')}>
                {detailLoading ? (
                    <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading team details" />
                ) : detailData?.error ? (
                    <p className="management-error" role="alert">{detailData.error}</p>
                ) : detailData?.team ? (
                    <>
                        <dl className="management-detail-grid">
                            <dt>Team name</dt><dd>{detailData.team.name}</dd>
                            <dt>Organization</dt><dd>{detailData.team.organization_name}</dd>
                            <dt>Designated Service Desk Admin</dt><dd>{detailData.team.lead_name || '—'} ({detailData.team.lead_username || '—'})</dd>
                            <dt>Status</dt><dd><StatusBadge status={detailData.team.status} /></dd>
                            <dt>Unassigned tickets</dt><dd>{detailData.team.unassigned_tickets ?? 0}</dd>
                            <dt>Pending Approval</dt><dd>{detailData.team.pending_review_tickets ?? 0}</dd>
                        </dl>

                        <h3 style={{ margin: '14px 0 8px', fontSize: '0.95rem', color: 'var(--niteops-text)' }}>
                            Team Membership & Workload
                        </h3>
                        <div className="live-table-scroll">
                            <table className="live-table">
                                <thead>
                                    <tr>
                                        <th>User</th>
                                        <th>Role</th>
                                        <th>Status</th>
                                        <th>Active tickets</th>
                                        <th>Completed</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {detailData.members.length === 0 ? (
                                        <tr><td colSpan={5}>No members found.</td></tr>
                                    ) : detailData.members.map(member => {
                                        const wl = detailData.workload?.members?.find(m => m.id === member.id);
                                        return (
                                            <tr key={member.id}>
                                                <td>
                                                    <strong>{member.name}</strong>
                                                    <small>{member.username}</small>
                                                </td>
                                                <td>{getRoleLabel(member.role)}</td>
                                                <td><StatusBadge status={member.status} /></td>
                                                <td>{wl ? wl.open : '—'}</td>
                                                <td>{wl ? wl.completed : '—'}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </>
                ) : null}
                <div className="management-dialog-actions">
                    <button type="button" className="management-button secondary" onClick={() => setDialog('')}>Close</button>
                </div>
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirmStatus)}
                title="Change support team status?"
                message={`Changing ${selectedTeam?.name || 'this team'} to ${confirmStatus?.status} will block login/runtime access for team accounts and is only allowed when no non-closed tickets remain. Continue?`}
                confirmLabel="Confirm status change"
                danger
                busy={busy}
                onCancel={() => setConfirmStatus(null)}
                onConfirm={() => executeStatusChange(confirmStatus)}
            />
        </section>
    );
}

