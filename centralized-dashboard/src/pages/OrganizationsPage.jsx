import React, { useEffect, useRef, useState } from 'react';
import { Building2, Plus, RefreshCw, Search } from 'lucide-react';

import { getDashboardOrganizations } from '../api/dashboard.js';
import * as licensesApi from '../api/licenses.js';
import * as organizationsApi from '../api/organizations.js';
import * as teamsApi from '../api/teams.js';
import DataTable from '../components/management/DataTable.jsx';
import StatusBadge from '../components/management/StatusBadge.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import { useAuth } from '../hooks/useAuth.js';
import '../styles/management.css';

function toIsoDate(value) {
    if (!value) return '';
    return new Date(`${value}T00:00:00.000Z`).toISOString();
}

function dateInputValue(value) {
    if (!value) return '';
    return new Date(value).toISOString().slice(0, 10);
}

function utf8Length(value) {
    return new TextEncoder().encode(value).length;
}

function OrganizationForm({ record, busy, requestError, onClose, onSubmit }) {
    const [form, setForm] = useState(() => record ? {
        name: record.name || '',
        email: record.email || '',
        phone: record.phone || '',
        status: record.status || 'active'
    } : {
        name: '',
        email: '',
        phone: '',
        teamName: '',
        status: 'active',
        administratorName: '',
        administratorUsername: '',
        administratorEmail: '',
        administratorPassword: '',
        startsAt: new Date().toISOString().slice(0, 10),
        expiresAt: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
        unlimitedUsers: false,
        maxUsers: '25'
    });
    const [error, setError] = useState('');

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function submit(event) {
        event.preventDefault();
        setError('');

        try {
            let payload;
            if (record) {
                payload = {
                    name: form.name.trim(),
                    email: form.email.trim(),
                    phone: form.phone.trim() ? form.phone.trim() : null,
                    status: form.status
                };
            } else {
                if (
                    form.administratorPassword.length < 12 ||
                    form.administratorPassword.length > 72 ||
                    utf8Length(form.administratorPassword) > 72
                ) {
                    setError('Temporary password must be at least 12 characters and no more than 72 UTF-8 bytes.');
                    return;
                }

                const startsAt = toIsoDate(form.startsAt);
                const expiresAt = toIsoDate(form.expiresAt);
                if (
                    !startsAt ||
                    !expiresAt ||
                    Date.parse(expiresAt) <= Date.parse(startsAt) ||
                    Date.parse(expiresAt) <= Date.now()
                ) {
                    setError('License expiry must be in the future and after the start date.');
                    return;
                }

                if (!form.unlimitedUsers && (!Number.isInteger(Number(form.maxUsers)) || Number(form.maxUsers) < 1)) {
                    setError('Enter a valid maximum user count or choose unlimited users.');
                    return;
                }

                payload = {
                    name: form.name.trim(),
                    email: form.email.trim(),
                    ...(form.teamName.trim() ? { teamName: form.teamName.trim() } : {}),
                    administrator: {
                        name: form.administratorName.trim(),
                        username: form.administratorUsername.trim().toLowerCase(),
                        email: form.administratorEmail.trim(),
                        password: form.administratorPassword
                    },
                    license: {
                        startsAt,
                        expiresAt,
                        maxUsers: form.unlimitedUsers ? null : Number(form.maxUsers)
                    }
                };

                if (form.phone.trim()) payload.phone = form.phone.trim();
            }

            await onSubmit(payload);
        } catch (requestError) {
            setError(requestError.message || 'Unable to save organization.');
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            <div className="management-form-grid">
                <label className="management-field">
                    <span>Organization name</span>
                    <input value={form.name} onChange={event => update('name', event.target.value)} minLength={2} maxLength={200} required />
                </label>
                <label className="management-field">
                    <span>Organization email</span>
                    <input type="email" value={form.email} onChange={event => update('email', event.target.value)} maxLength={254} required />
                </label>
                <label className="management-field">
                    <span>Phone {record ? '(optional; blank clears existing phone)' : '(optional)'}</span>
                    <input type="tel" value={form.phone} onChange={event => update('phone', event.target.value)} minLength={7} maxLength={30} />
                </label>
                {record ? (
                    <label className="management-field">
                        <span>Organization status</span>
                        <select value={form.status} onChange={event => update('status', event.target.value)}>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                ) : (
                    <>
                        <label className="management-field">
                            <span>Initial support team name <small>(optional)</small></span>
                            <input value={form.teamName} onChange={event => update('teamName', event.target.value)} minLength={2} maxLength={150} placeholder="General Support" />
                        </label>
                        <label className="management-field">
                            <span>Initial Service Desk Admin name</span>
                            <input value={form.administratorName} onChange={event => update('administratorName', event.target.value)} minLength={2} maxLength={150} required />
                        </label>
                        <label className="management-field">
                            <span>Initial Service Desk Admin username</span>
                            <input value={form.administratorUsername} onChange={event => update('administratorUsername', event.target.value)} minLength={3} maxLength={100} pattern="[a-zA-Z0-9._-]+" required />
                        </label>
                        <label className="management-field">
                            <span>Initial Service Desk Admin email</span>
                            <input type="email" value={form.administratorEmail} onChange={event => update('administratorEmail', event.target.value)} maxLength={254} required />
                        </label>
                        <label className="management-field">
                            <span>Temporary password</span>
                            <input type="password" autoComplete="new-password" value={form.administratorPassword} onChange={event => update('administratorPassword', event.target.value)} minLength={12} maxLength={72} required />
                            <small>Minimum 12 characters; maximum 72 UTF-8 bytes.</small>
                        </label>
                        <label className="management-field">
                            <span>License start date</span>
                            <input type="date" value={form.startsAt} onChange={event => update('startsAt', event.target.value)} required />
                        </label>
                        <label className="management-field">
                            <span>License expiry date</span>
                            <input type="date" value={form.expiresAt} onChange={event => update('expiresAt', event.target.value)} required />
                        </label>
                        <label className="management-checkbox">
                            <input type="checkbox" checked={form.unlimitedUsers} onChange={event => update('unlimitedUsers', event.target.checked)} />
                            <span>Unlimited users</span>
                        </label>
                        <label className="management-field">
                            <span>Maximum users</span>
                            <input type="number" min="1" max="2147483647" step="1" value={form.maxUsers} onChange={event => update('maxUsers', event.target.value)} disabled={form.unlimitedUsers} required={!form.unlimitedUsers} />
                        </label>
                    </>
                )}
            </div>
            {(error || requestError) && <p className="management-error" role="alert">{error || requestError}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="submit" className="management-button primary" disabled={busy}>{busy ? 'Saving...' : record ? 'Save changes' : 'Register organization'}</button>
            </div>
        </form>
    );
}

function OrganizationDetails({ organization, teams = [] }) {
    if (!organization) return <p className="management-muted">Loading organization details...</p>;

    return (
        <>
            <dl className="management-detail-grid">
                <dt>Organization</dt><dd>{organization.name}</dd>
                <dt>Code</dt><dd>{organization.code || '—'}</dd>
                <dt>Email</dt><dd>{organization.email}</dd>
                <dt>Phone</dt><dd>{organization.phone || '—'}</dd>
                <dt>Primary Service Desk Admin</dt><dd>{organization.administrator_name || '—'}{organization.username ? ` (${organization.username})` : ''}</dd>
                <dt>Service Desk Admin email</dt><dd>{organization.administrator_email || '—'}</dd>
                <dt>Organization status</dt><dd><StatusBadge status={organization.status} /></dd>
                <dt>License status</dt><dd><StatusBadge status={organization.license_status} /></dd>
                <dt>License expiry</dt><dd>{organization.expires_at ? new Date(organization.expires_at).toLocaleDateString() : '—'}</dd>
                <dt>Maximum users</dt><dd>{organization.max_users ?? 'Unlimited'}</dd>
                <dt>Support teams</dt><dd>{teams.length}</dd>
            </dl>
            {teams.length > 0 && (
                <div style={{ marginTop: '14px' }}>
                    <h3 style={{ margin: '0 0 8px', fontSize: '0.92rem', color: 'var(--niteops-text)' }}>
                        Registered Support Teams
                    </h3>
                    <div className="live-table-scroll">
                        <table className="live-table">
                            <thead>
                                <tr>
                                    <th>Team</th>
                                    <th>Service Desk Admin</th>
                                    <th>Status</th>
                                    <th>Members</th>
                                    <th>Clients</th>
                                    <th>Open tickets</th>
                                </tr>
                            </thead>
                            <tbody>
                                {teams.map(team => (
                                    <tr key={team.id}>
                                        <td><strong>{team.name}</strong></td>
                                        <td>{team.lead_name || '—'}</td>
                                        <td><StatusBadge status={team.status} /></td>
                                        <td>{team.member_count ?? 0}</td>
                                        <td>{team.client_count ?? 0}</td>
                                        <td>{team.open_ticket_count ?? 0}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </>
    );
}

function MyOrganizationView({ user }) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [orgRow, setOrgRow] = useState(null);
    const [license, setLicense] = useState(null);
    const [teams, setTeams] = useState([]);
    const [refresh, setRefresh] = useState(0);

    useEffect(() => {
        if (!user?.organizationId) {
            setError('Organization context is unavailable for this account.');
            setLoading(false);
            return undefined;
        }
        const controller = new AbortController();
        setLoading(true);
        setError('');

        Promise.allSettled([
            getDashboardOrganizations({ page: 1, limit: 10 }, controller.signal),
            licensesApi.getLicense(user.organizationId, controller.signal),
            teamsApi.listTeams({ limit: 50, sortBy: 'name', sortOrder: 'asc' }, controller.signal)
        ]).then(([orgResult, licenseResult, teamsResult]) => {
            if (controller.signal.aborted) return;

            if (orgResult.status === 'fulfilled') {
                const orgs = orgResult.value?.organizations || [];
                const matched = orgs.find(item => item.id === user.organizationId) || orgs[0] || null;
                setOrgRow(matched);
            }
            if (licenseResult.status === 'fulfilled') {
                setLicense(licenseResult.value?.data || null);
            }
            if (teamsResult.status === 'fulfilled') {
                setTeams(teamsResult.value?.data?.teams || []);
            }

            if (
                orgResult.status === 'rejected' &&
                licenseResult.status === 'rejected' &&
                teamsResult.status === 'rejected'
            ) {
                setError(
                    licenseResult.reason?.message ||
                    orgResult.reason?.message ||
                    'Unable to load organization details.'
                );
            }
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });

        return () => controller.abort();
    }, [user?.organizationId, refresh]);

    const teamColumns = [
        { key: 'name', label: 'Support team', render: row => <strong>{row.name}</strong> },
        { key: 'lead_name', label: 'Service Desk Admin', render: row => row.lead_name || '—' },
        { key: 'status', label: 'Status', render: row => <StatusBadge status={row.status} /> },
        { key: 'member_count', label: 'Technicians', render: row => row.member_count ?? 0 },
        { key: 'client_count', label: 'Clients', render: row => row.client_count ?? 0 },
        { key: 'open_ticket_count', label: 'Open tickets', render: row => row.open_ticket_count ?? 0 }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><Building2 size={15} /> Organization</span>
                    <h1>My Organization</h1>
                    <p>Review your organization profile, active license capacity, and authorized support team metrics.</p>
                </div>
                <button
                    type="button"
                    className="management-button secondary"
                    onClick={() => setRefresh(v => v + 1)}
                    disabled={loading}
                >
                    <RefreshCw size={16} /> Refresh
                </button>
            </div>

            {error && (
                <div className="management-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>{error}</span>
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(v => v + 1)}>
                        Retry
                    </button>
                </div>
            )}

            <section className="management-panel">
                <div className="management-panel-heading">
                    <div>
                        <h2>{license?.organization_name || orgRow?.name || 'Organization Profile'}</h2>
                        <p>Organization-level licensing and ticket activity for your workspace.</p>
                    </div>
                    {license?.license_status && <StatusBadge status={license.license_status} />}
                </div>
                {loading && !license && !orgRow ? (
                    <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading organization details" />
                ) : (
                    <dl className="management-detail-grid">
                        <dt>Organization name</dt>
                        <dd>{license?.organization_name || orgRow?.name || '—'}</dd>
                        <dt>Organization code</dt>
                        <dd>{license?.organization_code || orgRow?.code || '—'}</dd>
                        <dt>License status</dt>
                        <dd>{license?.license_status ? <StatusBadge status={license.license_status} /> : '—'}</dd>
                        <dt>License expiry</dt>
                        <dd>{license?.expires_at ? new Date(license.expires_at).toLocaleDateString() : '—'}</dd>
                        <dt>User capacity</dt>
                        <dd>
                            {license?.max_users === null || license?.max_users === undefined
                                ? 'Unlimited'
                                : `${license?.active_user_count ?? '—'} / ${license.max_users} used (${license?.available_user_slots ?? '—'} available)`}
                        </dd>
                        <dt>Total tickets</dt>
                        <dd>{orgRow?.totalTickets ?? orgRow?.total_tickets ?? '—'}</dd>
                        <dt>Open tickets</dt>
                        <dd>{orgRow?.openTickets ?? orgRow?.open_tickets ?? '—'}</dd>
                        <dt>SLA compliance</dt>
                        <dd>{orgRow?.slaComplianceRate !== undefined && orgRow?.slaComplianceRate !== null ? `${orgRow.slaComplianceRate}%` : '—'}</dd>
                    </dl>
                )}
            </section>

            <section className="management-panel">
                <div className="management-panel-heading">
                    <div>
                        <h2>Authorized Support Teams</h2>
                        <p>Teams scoped to your organization and administrative assignment.</p>
                    </div>
                </div>
                <DataTable
                    columns={teamColumns}
                    rows={teams}
                    loading={loading}
                    emptyMessage="No support teams available for this view."
                />
            </section>
        </section>
    );
}

function SuperAdminOrganizationsPage() {
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({
        status: 'all',
        licenseStatus: 'all',
        sortBy: 'created_at',
        sortOrder: 'desc',
        page: 1,
        limit: 20
    });
    const [organizations, setOrganizations] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [dialog, setDialog] = useState('');
    const [formRecord, setFormRecord] = useState(null);
    const [detailRecord, setDetailRecord] = useState(null);
    const [detailTeams, setDetailTeams] = useState([]);
    const [detailLoading, setDetailLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [dialogError, setDialogError] = useState('');
    const [success, setSuccess] = useState('');
    const [confirm, setConfirm] = useState(null);
    const pending = useRef(false);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            setLoadError('');
            try {
                const response = await organizationsApi.listOrganizations({
                    ...filters,
                    search
                }, controller.signal);
                setOrganizations(response.data.organizations);
                setPagination(response.data.pagination);
            } catch (error) {
                if (error.name !== 'AbortError') setLoadError(error.message || 'Unable to load organizations.');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [filters, search, refresh]);

    function changeFilter(key, value) {
        setFilters(current => ({ ...current, [key]: value, page: 1 }));
    }

    async function showDetails(id, mode) {
        setDetailRecord(null);
        setDetailTeams([]);
        setDetailLoading(true);
        setDialog(mode);
        try {
            const [orgResponse, teamsResponse] = await Promise.all([
                organizationsApi.getOrganization(id),
                teamsApi.listTeams({ organizationId: id, limit: 100 })
            ]);
            setDetailRecord(orgResponse.data);
            setDetailTeams(teamsResponse?.data?.teams || []);
        } catch (error) {
            setDetailRecord({ loadError: error.message || 'Unable to load organization details.' });
        } finally {
            setDetailLoading(false);
        }
    }

    async function openEdit(id) {
        setDetailLoading(true);
        setLoadError('');
        try {
            const response = await organizationsApi.getOrganization(id);
            setFormRecord(response.data);
            setDialog('edit');
        } catch (error) {
            setLoadError(error.message || 'Unable to load organization details.');
        } finally {
            setDetailLoading(false);
        }
    }

    function closeForm() {
        if (busy) return;
        setDialog('');
        setFormRecord(null);
        setDialogError('');
    }

    async function saveOrganization(payload, confirmed = false) {
        if (pending.current) return;
        if (
            !confirmed &&
            formRecord &&
            payload.status !== formRecord.status &&
            ['inactive', 'suspended'].includes(payload.status)
        ) {
            setConfirm(payload);
            return;
        }

        pending.current = true;
        setBusy(true);
        setSuccess('');
        setDialogError('');
        try {
            if (formRecord) {
                await organizationsApi.updateOrganization(formRecord.id, payload);
                setSuccess('Organization updated successfully.');
            } else {
                await organizationsApi.createOrganization(payload);
                setSuccess('Organization registered successfully.');
            }
            setConfirm(null);
            setDialog('');
            setFormRecord(null);
            setRefresh(value => value + 1);
        } catch (error) {
            setLoadError(error.message || 'Unable to save organization.');
            setDialogError(error.message || 'Unable to save organization.');
            setConfirm(null);
            if (!confirmed) throw error;
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    const columns = [
        { key: 'name', label: 'Organization', render: row => <><strong>{row.name}</strong><small className="management-subline">{row.code}</small></> },
        { key: 'email', label: 'Email' },
        { key: 'administrator_name', label: 'Primary Service Desk Admin', render: row => <>{row.administrator_name || '—'}<small className="management-subline">{row.administrator_email || row.username || ''}</small></> },
        { key: 'status', label: 'Organization status', render: row => <StatusBadge status={row.status} /> },
        { key: 'license_status', label: 'License status', render: row => <StatusBadge status={row.license_status} /> },
        { key: 'expires_at', label: 'Expiry date', render: row => row.expires_at ? new Date(row.expires_at).toLocaleDateString() : '—' },
        { key: 'actions', label: 'Actions', render: row => <div className="management-row-actions">
            <button type="button" className="management-link-button" onClick={() => showDetails(row.id, 'details')}>View</button>
            <button type="button" className="management-link-button" onClick={() => openEdit(row.id)}>Edit</button>
        </div> }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><Building2 size={15} /> Administration</span>
                    <h1>Organizations</h1>
                    <p>Register organizations and manage access, licensing and contact details.</p>
                </div>
                <button type="button" className="management-button primary" onClick={() => {
                    setFormRecord(null);
                    setDialog('create');
                    setSuccess('');
                    setDialogError('');
                }}>
                    <Plus size={17} /> Register organization
                </button>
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
                        <span className="management-visually-hidden">Search organizations</span>
                        <input value={search} onChange={event => {
                            setSearch(event.target.value);
                            setFilters(current => ({ ...current, page: 1 }));
                        }} placeholder="Search name, code, email or username" />
                    </label>
                    <label className="management-filter">
                        <span>Organization status</span>
                        <select value={filters.status} onChange={event => changeFilter('status', event.target.value)}>
                            <option value="all">All statuses</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>License status</span>
                        <select value={filters.licenseStatus} onChange={event => changeFilter('licenseStatus', event.target.value)}>
                            <option value="all">All licenses</option>
                            <option value="active">Active</option>
                            <option value="expiring_soon">Expiring soon</option>
                            <option value="expired">Expired</option>
                            <option value="suspended">Suspended</option>
                            <option value="scheduled">Scheduled</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Sort by</span>
                        <select value={filters.sortBy} onChange={event => changeFilter('sortBy', event.target.value)}>
                            <option value="created_at">Created</option>
                            <option value="name">Name</option>
                            <option value="code">Code</option>
                            <option value="expires_at">Expiry</option>
                            <option value="remaining_days">Remaining days</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Order</span>
                        <select value={filters.sortOrder} onChange={event => changeFilter('sortOrder', event.target.value)}>
                            <option value="desc">Descending</option>
                            <option value="asc">Ascending</option>
                        </select>
                    </label>
                </div>
                <DataTable columns={columns} rows={organizations} loading={loading} emptyMessage="No organizations match these filters." />
                <Pagination pagination={pagination} onPageChange={page => setFilters(current => ({ ...current, page }))} />
            </section>

            <FormDialog open={dialog === 'create' || dialog === 'edit'} title={dialog === 'edit' ? 'Edit organization' : 'Register organization'} onClose={closeForm} busy={busy}>
                <OrganizationForm
                    key={dialog === 'edit' ? formRecord?.id || 'edit-loading' : 'create'}
                    record={formRecord}
                    busy={busy}
                    requestError={dialogError}
                    onClose={closeForm}
                    onSubmit={payload => saveOrganization(payload)}
                />
            </FormDialog>

            <FormDialog open={dialog === 'details'} title="Organization details" onClose={() => setDialog('')}>
                {detailRecord?.loadError ? (
                    <p className="management-error" role="alert">{detailRecord.loadError}</p>
                ) : detailLoading ? (
                    <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading organization details" />
                ) : (
                    <OrganizationDetails organization={detailRecord} teams={detailTeams} />
                )}
                <div className="management-dialog-actions">
                    <button type="button" className="management-button secondary" onClick={() => setDialog('')}>Close</button>
                </div>
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirm)}
                title="Disable organization access?"
                message={`Changing this organization to ${confirm?.status || 'inactive'} will revoke active organization sessions. Continue?`}
                confirmLabel="Disable access"
                danger
                busy={busy}
                onCancel={() => setConfirm(null)}
                onConfirm={() => saveOrganization(confirm, true)}
            />
        </section>
    );
}

export default function OrganizationsPage() {
    const { user } = useAuth();
    if (user?.role === 'administrator') {
        return <MyOrganizationView user={user} />;
    }
    return <SuperAdminOrganizationsPage />;
}
