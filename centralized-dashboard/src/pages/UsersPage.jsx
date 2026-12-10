import React, { useEffect, useRef, useState } from 'react';
import { Search, UserPlus, Users } from 'lucide-react';

import * as usersApi from '../api/users.js';
import * as organizationsApi from '../api/organizations.js';
import * as licensesApi from '../api/licenses.js';
import * as teamsApi from '../api/teams.js';
import { useAuth } from '../hooks/useAuth.js';
import { getRoleLabel } from '../config/roles.js';
import DataTable from '../components/management/DataTable.jsx';
import StatusBadge from '../components/management/StatusBadge.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import '../styles/management.css';

function utf8Length(value) {
    return new TextEncoder().encode(value).length;
}

function getRequestErrorMessage(error) {
    const validationMessages = Array.isArray(error?.errors)
        ? error.errors.map(item => {
            const field = item.field ? `${item.field}: ` : '';
            return `${field}${item.message}`;
        })
        : [];

    return validationMessages.length
        ? `${error.message || 'Invalid request data'} ${validationMessages.join(' ')}`
        : error?.message || 'Unable to complete the request.';
}

function getLicenseBlockMessage(license) {
    if (!license) return 'Unable to verify this organization license.';
    if (license.organization_status !== 'active') {
        return 'Organization is not active.';
    }

    if (license.access?.canWrite !== true) {
        const statusMessages = {
            suspended: 'Organization license is suspended.',
            scheduled: 'Organization license is not yet active.',
            expired: 'License expired. Read-only access is enabled.'
        };
        return statusMessages[license.license_status] || 'Organization license does not allow client creation.';
    }

    if (license.available_user_slots !== null) {
        const availableSlots = Number(license.available_user_slots);
        if (!Number.isFinite(availableSlots)) {
            return 'Unable to verify available organization user capacity.';
        }
        if (availableSlots < 1) return 'Organization user limit has been reached.';
    }

    return '';
}

function UserActionForm({
    action,
    record,
    busy,
    onClose,
    onSubmit,
    fixedOrganizationId,
    organizations = [],
    isSuperAdmin = false,
    createRole = 'client'
}) {
    const accountNoun = createRole === 'team_lead'
        ? 'Service Desk Admin'
        : createRole === 'team_member'
            ? 'Technician'
            : 'client';
    const [form, setForm] = useState(() => ({
        organizationId: fixedOrganizationId || '',
        teamId: '',
        teamName: '',
        teamDescription: '',
        name: record?.name || '',
        username: record?.username || '',
        email: record?.email || '',
        password: '',
        confirmPassword: '',
        status: record?.status || 'active',
        reason: ''
    }));
    const [error, setError] = useState('');
    const [license, setLicense] = useState(null);
    const [licenseLoading, setLicenseLoading] = useState(false);
    const [licenseError, setLicenseError] = useState('');
    const [orgTeams, setOrgTeams] = useState([]);
    const [teamsLoading, setTeamsLoading] = useState(false);
    const selectedOrganizationId = isSuperAdmin && action === 'create'
        ? form.organizationId
        : fixedOrganizationId;

    useEffect(() => {
        if (action !== 'create' || !selectedOrganizationId) {
            setLicense(null);
            setLicenseError('');
            setLicenseLoading(false);
            setOrgTeams([]);
            return undefined;
        }

        const controller = new AbortController();
        setLicense(null);
        setLicenseError('');
        setLicenseLoading(true);
        licensesApi.getLicense(selectedOrganizationId, controller.signal)
            .then(response => setLicense(response.data))
            .catch(requestError => {
                if (requestError.name !== 'AbortError') {
                    setLicenseError(getRequestErrorMessage(requestError));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLicenseLoading(false);
            });

        if (isSuperAdmin && createRole === 'team_member') {
            setTeamsLoading(true);
            teamsApi.listTeams({
                organizationId: selectedOrganizationId,
                status: 'active',
                limit: 100,
                sortBy: 'name',
                sortOrder: 'asc'
            }, controller.signal)
                .then(response => {
                    if (!controller.signal.aborted) {
                        setOrgTeams(response?.data?.teams || []);
                    }
                })
                .catch(() => {
                    if (!controller.signal.aborted) setOrgTeams([]);
                })
                .finally(() => {
                    if (!controller.signal.aborted) setTeamsLoading(false);
                });
        }

        return () => controller.abort();
    }, [action, selectedOrganizationId, isSuperAdmin, createRole]);

    function update(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function submit(event) {
        event.preventDefault();
        setError('');
        let payload;

        if (action === 'create') {
            if (!selectedOrganizationId) {
                setError(`Select an organization before creating a ${accountNoun}.`);
                return;
            }
            if (licenseLoading) {
                setError('Wait for organization access and capacity to be verified.');
                return;
            }
            if (licenseError) {
                setError(licenseError);
                return;
            }
            const licenseBlock = getLicenseBlockMessage(license);
            if (licenseBlock) {
                setError(licenseBlock);
                return;
            }
            if (form.password !== form.confirmPassword) {
                setError('Password and confirmation do not match.');
                return;
            }
            if (
                form.password.length < 12 ||
                form.password.length > 72 ||
                utf8Length(form.password) > 72
            ) {
                setError('Password must be at least 12 characters and no more than 72 UTF-8 bytes.');
                return;
            }
            if (isSuperAdmin && createRole === 'team_lead') {
                if (form.teamName.trim().length < 2) {
                    setError('Enter a support team name (2–150 characters).');
                    return;
                }
                payload = {
                    organizationId: selectedOrganizationId,
                    teamName: form.teamName.trim(),
                    ...(form.teamDescription.trim()
                        ? { teamDescription: form.teamDescription.trim() }
                        : {}),
                    name: form.name.trim(),
                    username: form.username.trim().toLowerCase(),
                    email: form.email.trim(),
                    password: form.password
                };
            } else if (isSuperAdmin && createRole === 'team_member') {
                if (!form.teamId) {
                    setError('Select an active support team for this technician.');
                    return;
                }
                payload = {
                    organizationId: selectedOrganizationId,
                    teamId: form.teamId,
                    name: form.name.trim(),
                    username: form.username.trim().toLowerCase(),
                    email: form.email.trim(),
                    password: form.password
                };
            } else {
                payload = {
                    name: form.name.trim(),
                    username: form.username.trim().toLowerCase(),
                    email: form.email.trim(),
                    password: form.password
                };
            }
        } else if (action === 'edit') {
            payload = {
                name: form.name.trim(),
                username: form.username.trim().toLowerCase(),
                email: form.email.trim()
            };
        } else if (action === 'status') {
            if (form.status === record.status) {
                setError('Choose a different account status.');
                return;
            }
            payload = { status: form.status, reason: form.reason.trim() };
        } else {
            if (
                form.password.length < 12 ||
                form.password.length > 72 ||
                utf8Length(form.password) > 72
            ) {
                setError('Password must be at least 12 characters and no more than 72 UTF-8 bytes.');
                return;
            }
            payload = { password: form.password, reason: form.reason.trim() };
        }

        if (
            ['status', 'reset'].includes(action) &&
            (payload.reason.length < 3 || payload.reason.length > 1000)
        ) {
            setError('Reason must contain 3–1000 characters.');
            return;
        }

        try {
            await onSubmit(payload);
        } catch (requestError) {
            setError(getRequestErrorMessage(requestError));
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            {action === 'create' && (
                <>
                    <p className="management-muted">
                        {createRole === 'team_lead'
                            ? 'Registers a new support team and its designated Service Desk Admin atomically.'
                            : createRole === 'team_member'
                                ? 'Registers a Technician assigned to a single support team.'
                                : 'This client will be registered in your support team.'}
                    </p>
                    {isSuperAdmin && (
                        <div className="management-form-grid" style={{ marginBottom: '10px' }}>
                            <label className="management-field">
                                <span>Organization</span>
                                <select
                                    value={form.organizationId}
                                    onChange={event => {
                                        update('organizationId', event.target.value);
                                        update('teamId', '');
                                    }}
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
                            {createRole === 'team_lead' && (
                                <label className="management-field">
                                    <span>New support team name</span>
                                    <input
                                        value={form.teamName}
                                        onChange={event => update('teamName', event.target.value)}
                                        minLength={2}
                                        maxLength={150}
                                        placeholder="e.g. Infrastructure Tier 2"
                                        required
                                    />
                                </label>
                            )}
                            {createRole === 'team_member' && (
                                <label className="management-field">
                                    <span>Support team</span>
                                    <select
                                        value={form.teamId}
                                        onChange={event => update('teamId', event.target.value)}
                                        disabled={!selectedOrganizationId || teamsLoading}
                                        required
                                    >
                                        <option value="">{teamsLoading ? 'Loading teams...' : 'Select support team'}</option>
                                        {orgTeams.map(team => (
                                            <option key={team.id} value={team.id}>
                                                {team.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            )}
                        </div>
                    )}
                    {licenseLoading && (
                        <p className="management-inline-status" role="status">
                            Verifying organization status, license access and user capacity...
                        </p>
                    )}
                    {licenseError && (
                        <p className="management-error" role="alert">{licenseError}</p>
                    )}
                    {license && !licenseError && (
                        <p
                            className={getLicenseBlockMessage(license) ? 'management-error' : 'management-success'}
                            role={getLicenseBlockMessage(license) ? 'alert' : 'status'}
                        >
                            {getLicenseBlockMessage(license) ||
                                `License ${license.license_status}; ${license.available_user_slots === null
                                    ? 'unlimited user capacity'
                                    : `${license.available_user_slots} available user slot${license.available_user_slots === 1 ? '' : 's'}`}.`}
                        </p>
                    )}
                </>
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
                        <textarea value={form.reason} onChange={event => update('reason', event.target.value)} minLength={3} maxLength={1000} rows="4" required />
                    </label>
                </>
            )}
            {action === 'reset' && (
                <>
                    <label className="management-field">
                        <span>New temporary password</span>
                        <input type="password" autoComplete="new-password" value={form.password} onChange={event => update('password', event.target.value)} minLength={12} maxLength={72} required />
                        <small>Minimum 12 characters; maximum 72 UTF-8 bytes.</small>
                    </label>
                    <label className="management-field">
                        <span>Reason</span>
                        <textarea value={form.reason} onChange={event => update('reason', event.target.value)} minLength={3} maxLength={1000} rows="4" required />
                    </label>
                </>
            )}
            {error && <p className="management-error" role="alert">{error}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="submit" className="management-button primary" disabled={busy}>{busy ? 'Saving...' : action === 'create' ? `Create ${accountNoun}` : action === 'edit' ? 'Save profile' : action === 'status' ? 'Continue' : 'Continue'}</button>
            </div>
        </form>
    );
}

function UserDetails({ user }) {
    if (!user) return <p className="management-inline-status" role="status">Loading user details...</p>;

    return (
        <dl className="management-detail-grid">
            <dt>Name</dt><dd>{user.name}</dd>
            <dt>Username</dt><dd>{user.username}</dd>
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Organization</dt><dd>{user.organization_name || '—'}{user.organization_code ? ` (${user.organization_code})` : ''}</dd>
            <dt>Support team</dt><dd>{user.team_name || '—'}</dd>
            <dt>Role</dt><dd>{getRoleLabel(user.role)}</dd>
            <dt>Account status</dt><dd><StatusBadge status={user.status} /></dd>
            <dt>Last login</dt><dd>{user.last_login_at ? new Date(user.last_login_at).toLocaleString() : 'Never'}</dd>
            <dt>Password change required</dt><dd>{user.must_change_password ? 'Yes' : 'No'}</dd>
        </dl>
    );
}

export default function UsersPage() {
    const { user: currentUser } = useAuth();
    const isSuperAdmin = currentUser.role === 'super_admin';
    const isAdministrator = currentUser.role === 'administrator';
    const [search, setSearch] = useState('');
    const [filters, setFilters] = useState({
        role: 'all',
        status: 'all',
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 1,
        limit: 20
    });
    const [organizationId, setOrganizationId] = useState(
        isSuperAdmin ? '' : currentUser.organizationId
    );
    const [teamFilterId, setTeamFilterId] = useState('');
    const [filterTeams, setFilterTeams] = useState([]);
    const [organizationSearch, setOrganizationSearch] = useState('');
    const [organizations, setOrganizations] = useState([]);
    const [organizationLoading, setOrganizationLoading] = useState(false);
    const [users, setUsers] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [dialogAction, setDialogAction] = useState('');
    const [createRole, setCreateRole] = useState('client');
    const [targetUser, setTargetUser] = useState(null);
    const [details, setDetails] = useState(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState(null);
    const [success, setSuccess] = useState('');
    const pending = useRef(false);

    useEffect(() => {
        if (!isSuperAdmin) return undefined;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setOrganizationLoading(true);
            try {
                const response = await organizationsApi.listOrganizations({
                    search: organizationSearch,
                    status: 'all',
                    licenseStatus: 'all',
                    sortBy: 'name',
                    sortOrder: 'asc',
                    page: 1,
                    limit: 100
                }, controller.signal);
                setOrganizations(response.data.organizations);
            } catch (error) {
                if (error.name !== 'AbortError') setLoadError(error.message || 'Unable to load organizations.');
            } finally {
                if (!controller.signal.aborted) setOrganizationLoading(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [isSuperAdmin, organizationSearch, refresh]);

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
                    setFilterTeams(response?.data?.teams || []);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setFilterTeams([]);
            });
        return () => controller.abort();
    }, [isSuperAdmin, organizationId, refresh]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            setLoadError('');
            try {
                const params = {
                    ...filters,
                    search,
                    ...(isSuperAdmin && teamFilterId ? { teamId: teamFilterId } : {})
                };
                const response = organizationId
                    ? await usersApi.listOrganizationUsers(organizationId, params, controller.signal)
                    : await usersApi.listUsers(params, controller.signal);
                setUsers(response.data.users);
                setPagination(response.data.pagination);
            } catch (error) {
                if (error.name !== 'AbortError') setLoadError(error.message || 'Unable to load users.');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [filters, search, organizationId, teamFilterId, isSuperAdmin, refresh]);

    function changeFilter(key, value) {
        setFilters(current => ({ ...current, [key]: value, page: 1 }));
    }

    async function openUserDialog(row, action) {
        setTargetUser(row);
        setSuccess('');
        if (action === 'details' || action === 'edit') {
            setDetails(null);
            setDetailsLoading(true);
            try {
                const response = await usersApi.getUser(row.id);
                setTargetUser(response.data);
                setDetails(response.data);
                setDialogAction(action);
            } catch (error) {
                setLoadError(error.message || 'Unable to load user details.');
            } finally {
                setDetailsLoading(false);
            }
        } else {
            setDialogAction(action);
        }
    }

    function closeDialog() {
        if (busy) return;
        setDialogAction('');
        setTargetUser(null);
        setDetails(null);
        setConfirm(null);
    }

    async function submitForm(payload) {
        if (dialogAction === 'status' || dialogAction === 'reset') {
            setConfirm({ action: dialogAction, payload });
            return;
        }
        await mutate(dialogAction, payload, true);
    }

    async function mutate(
        action,
        payload,
        propagateError = true
    ) {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        setSuccess('');
        setLoadError('');
        try {
            if (action === 'create') {
                if (!isAdministrator && !isSuperAdmin) {
                    throw new Error('Account creation is not authorized.');
                }

                if (isSuperAdmin && createRole === 'team_lead') {
                    await usersApi.createTeamLead(payload);
                    setSuccess('Service Desk Admin and support team registered successfully.');
                } else if (isSuperAdmin && createRole === 'team_member') {
                    await teamsApi.createTeamMember(payload.teamId, {
                        name: payload.name,
                        username: payload.username,
                        email: payload.email,
                        password: payload.password
                    });
                    setSuccess('Technician account registered successfully.');
                } else {
                    const targetOrganizationId = currentUser.organizationId;
                    if (!targetOrganizationId) {
                        throw new Error('Your organization could not be verified.');
                    }

                    const licenseResponse = await licensesApi.getLicense(targetOrganizationId);
                    const licenseBlock = getLicenseBlockMessage(licenseResponse.data);
                    if (licenseBlock) throw new Error(licenseBlock);

                    if (createRole === 'team_member') {
                        await usersApi.createTeamMember(targetOrganizationId, payload);
                        setSuccess('Technician account created successfully.');
                    } else {
                        await usersApi.createClient(targetOrganizationId, payload);
                        setSuccess('Client account created successfully.');
                    }
                }
            } else if (action === 'edit') {
                await usersApi.updateUser(targetUser.id, payload);
                setSuccess('Profile updated successfully.');
            } else if (action === 'status') {
                const response = await usersApi.updateUserStatus(targetUser.id, payload);
                const reassignedCount = Number(response?.data?.reassignedTicketsCount || 0);
                setSuccess(
                    reassignedCount > 0
                        ? `Account status updated successfully. ${reassignedCount} active ticket${reassignedCount === 1 ? ' was' : 's were'} automatically reassigned to the Service Desk Admin.`
                        : 'Account status updated successfully.'
                );
            } else if (action === 'reset') {
                await usersApi.resetUserPassword(targetUser.id, payload);
                setSuccess('Password reset successfully. The user must change it at next login.');
            }
            setDialogAction('');
            setTargetUser(null);
            setDetails(null);
            setConfirm(null);
            setRefresh(value => value + 1);
        } catch (error) {
            setLoadError(error.message || 'Unable to save user changes.');
            setConfirm(null);
            if (action === 'status' || action === 'reset') setDialogAction('');
            if (propagateError) throw error;
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    const columns = [
        { key: 'name', label: 'Name', render: row => <><strong>{row.name}</strong><small className="management-subline">{row.username}</small></> },
        { key: 'email', label: 'Email' },
        { key: 'organization_name', label: 'Organization', render: row => row.organization_name || '—' },
        { key: 'team_name', label: 'Support team', render: row => row.team_name || '—' },
        { key: 'role', label: 'Role', render: row => getRoleLabel(row.role) },
        { key: 'status', label: 'Account status', render: row => <StatusBadge status={row.status} /> },
        { key: 'last_login_at', label: 'Last login', render: row => row.last_login_at ? new Date(row.last_login_at).toLocaleString() : 'Never' },
        { key: 'must_change_password', label: 'Password change required', render: row => row.must_change_password ? 'Yes' : 'No' },
        { key: 'actions', label: 'Actions', render: row => {
            if (row.role === 'super_admin') return '—';
            const canManageClient = row.role === 'client' || row.role === 'team_member';
            const canManageAdmin = isSuperAdmin && row.role === 'administrator';
            const canManage = canManageClient || canManageAdmin;
            return (
                <div className="management-row-actions">
                    <button type="button" className="management-link-button" onClick={() => openUserDialog(row, 'details')}>View</button>
                    {canManageClient && <button type="button" className="management-link-button" onClick={() => openUserDialog(row, 'edit')}>Edit</button>}
                    {canManage && <button type="button" className="management-link-button" onClick={() => openUserDialog(row, 'status')}>Status</button>}
                    {canManage && <button type="button" className="management-link-button" onClick={() => openUserDialog(row, 'reset')}>Reset password</button>}
                </div>
            );
        } }
    ];

    const dialogTitle = {
        create: createRole === 'team_lead'
            ? 'Register Service Desk Admin & Team'
            : createRole === 'team_member'
                ? 'Add Technician'
                : 'Create client account',
        edit: 'Edit profile',
        status: 'Change account status',
        reset: 'Reset account password',
        details: 'User details'
    }[dialogAction] || '';

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><Users size={15} /> Administration</span>
                    <h1>User management</h1>
                    <p>{isSuperAdmin ? 'Search users across organizations and manage client, technician and service desk admin access.' : 'Manage the technicians and clients in your organization.'}</p>
                </div>
                {(isAdministrator || isSuperAdmin) && (
                    <div className="management-heading-actions">
                        {isSuperAdmin && (
                            <button
                                type="button"
                                className="management-button secondary"
                                onClick={() => {
                                    setTargetUser(null);
                                    setCreateRole('team_lead');
                                    setDialogAction('create');
                                    setSuccess('');
                                }}
                            >
                                <UserPlus size={17} /> Register Service Desk Admin
                            </button>
                        )}
                        <button
                            type="button"
                            className="management-button secondary"
                            onClick={() => {
                                setTargetUser(null);
                                setCreateRole('team_member');
                                setDialogAction('create');
                                setSuccess('');
                            }}
                        >
                            <UserPlus size={17} /> {isSuperAdmin ? 'Register Technician' : 'Add Technician'}
                        </button>
                        {isAdministrator && (
                            <button
                                type="button"
                                className="management-button primary"
                                onClick={() => {
                                    setTargetUser(null);
                                    setCreateRole('client');
                                    setDialogAction('create');
                                    setSuccess('');
                                }}
                            >
                                <UserPlus size={17} /> Create client
                            </button>
                        )}
                    </div>
                )}
            </div>

            {success && <p className="management-success" role="status">{success}</p>}
            {loadError && (
                <div className="management-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>{loadError}</span>
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(value => value + 1)}>
                        Retry
                    </button>
                </div>
            )}

            <section className="management-panel">
                <div className="management-filters">
                    <label className="management-search">
                        <Search size={17} />
                        <span className="management-visually-hidden">Search users</span>
                        <input value={search} onChange={event => {
                            setSearch(event.target.value);
                            setFilters(current => ({ ...current, page: 1 }));
                        }} placeholder="Search name, username or email" />
                    </label>
                    {isSuperAdmin && (
                        <div className="management-organization-picker">
                            <label className="management-field compact-field">
                                <span>Find organization</span>
                                <input value={organizationSearch} onChange={event => setOrganizationSearch(event.target.value)} placeholder="Search organizations" />
                            </label>
                            <label className="management-filter">
                                <span>Organization</span>
                                <select value={organizationId} onChange={event => {
                                    setOrganizationId(event.target.value);
                                    setTeamFilterId('');
                                    setFilters(current => ({ ...current, page: 1 }));
                                }} disabled={organizationLoading}>
                                    <option value="">All organizations</option>
                                    {organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name} ({organization.code})</option>)}
                                </select>
                            </label>
                            <label className="management-filter">
                                <span>Support team</span>
                                <select value={teamFilterId} onChange={event => {
                                    setTeamFilterId(event.target.value);
                                    setFilters(current => ({ ...current, page: 1 }));
                                }}>
                                    <option value="">All teams</option>
                                    {filterTeams.map(team => (
                                        <option key={team.id} value={team.id}>
                                            {team.name}{organizationId ? '' : ` — ${team.organization_name}`}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                    )}
                    <label className="management-filter">
                        <span>Role</span>
                        <select value={filters.role} onChange={event => changeFilter('role', event.target.value)}>
                            <option value="all">All roles</option>
                            {isSuperAdmin && <option value="super_admin">Super Admin</option>}
                            {isSuperAdmin && <option value="administrator">Service Desk Admin</option>}
                            <option value="team_member">Technician</option>
                            <option value="client">Client</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Status</span>
                        <select value={filters.status} onChange={event => changeFilter('status', event.target.value)}>
                            <option value="all">All statuses</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                            <option value="suspended">Suspended</option>
                        </select>
                    </label>
                    <label className="management-filter">
                        <span>Sort by</span>
                        <select value={filters.sortBy} onChange={event => changeFilter('sortBy', event.target.value)}>
                            <option value="createdAt">Created</option>
                            <option value="name">Name</option>
                            <option value="username">Username</option>
                            <option value="email">Email</option>
                            <option value="role">Role</option>
                            <option value="status">Status</option>
                            <option value="lastLoginAt">Last login</option>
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
                <DataTable columns={columns} rows={users} loading={loading} emptyMessage="No users match these filters." />
                <Pagination pagination={pagination} onPageChange={page => setFilters(current => ({ ...current, page }))} />
            </section>

            <FormDialog open={Boolean(dialogAction)} title={dialogTitle} onClose={closeDialog} busy={busy}>
                {dialogAction === 'details' ? (
                    detailsLoading ? (
                        <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading user details" />
                    ) : (
                        <>
                            <UserDetails user={details} />
                            <div className="management-dialog-actions">
                                <button type="button" className="management-button secondary" onClick={closeDialog}>Close</button>
                            </div>
                        </>
                    )
                ) : (
                    <UserActionForm
                        key={`${dialogAction}-${targetUser?.id || 'new'}`}
                        action={dialogAction}
                        record={targetUser}
                        busy={busy}
                        onClose={closeDialog}
                        onSubmit={submitForm}
                        fixedOrganizationId={isSuperAdmin ? '' : currentUser.organizationId}
                        organizations={organizations}
                        isSuperAdmin={isSuperAdmin}
                        createRole={createRole}
                    />
                )}
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirm)}
                title={confirm?.action === 'status' ? 'Confirm account status change' : 'Confirm password reset'}
                message={confirm?.action === 'status'
                    ? `Change ${targetUser?.name || 'this account'} status to ${confirm?.payload.status}? This may revoke active sessions.`
                    : `Reset the password for ${targetUser?.name || 'this account'}? They will be required to change it at next login.`}
                confirmLabel={confirm?.action === 'status' ? 'Change status' : 'Reset password'}
                danger={confirm?.action === 'status' && confirm?.payload.status !== 'active'}
                busy={busy}
                onCancel={() => setConfirm(null)}
                onConfirm={() => mutate(confirm.action, confirm.payload, false)}
            />
        </section>
    );
}
