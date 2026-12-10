import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Search } from 'lucide-react';

import * as licensesApi from '../api/licenses.js';
import * as organizationsApi from '../api/organizations.js';
import { useAuth } from '../hooks/useAuth.js';
import DataTable from '../components/management/DataTable.jsx';
import StatusBadge from '../components/management/StatusBadge.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import '../styles/management.css';

function LicenseActionForm({ action, license, busy, onClose, onSubmit }) {
    const [reason, setReason] = useState('');
    const [expiresAt, setExpiresAt] = useState('');
    const [maxUsers, setMaxUsers] = useState(license?.max_users ?? '');
    const [error, setError] = useState('');

    async function submit(event) {
        event.preventDefault();
        setError('');

        const cleanReason = reason.trim();
        if (cleanReason.length < 3 || cleanReason.length > 1000) {
            setError('Reason must contain 3–1000 characters.');
            return;
        }

        let payload;
        if (action === 'renew') {
            if (!expiresAt) {
                setError('Choose a new expiry date.');
                return;
            }
            const isoExpiry = new Date(`${expiresAt}T00:00:00.000Z`).toISOString();
            if (
                Date.parse(isoExpiry) <= Date.now() ||
                Date.parse(isoExpiry) <= Date.parse(license.expires_at)
            ) {
                setError('Renewal must extend the existing expiry and remain in the future.');
                return;
            }
            payload = { expiresAt: isoExpiry, reason: cleanReason };
        } else if (action === 'limit') {
            const parsed = maxUsers === '' ? null : Number(maxUsers);
            if (
                parsed !== null &&
                (!Number.isInteger(parsed) || parsed < 1 || parsed > 2147483647)
            ) {
                setError('Maximum users must be a positive whole number, or blank for unlimited.');
                return;
            }
            if (parsed !== null && parsed < Number(license.total_users)) {
                setError('Maximum users cannot be lower than the current total user count.');
                return;
            }
            payload = { maxUsers: parsed, reason: cleanReason };
        } else {
            payload = { reason: cleanReason };
        }

        try {
            await onSubmit(payload);
        } catch (requestError) {
            setError(requestError.message || 'Unable to update license.');
        }
    }

    return (
        <form className="management-form" onSubmit={submit}>
            {action === 'renew' && (
                <label className="management-field">
                    <span>New expiry date</span>
                    <input type="date" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} required />
                    <small>Existing expiry: {new Date(license.expires_at).toLocaleDateString()}</small>
                </label>
            )}
            {action === 'limit' && (
                <label className="management-field">
                    <span>Maximum users</span>
                    <input type="number" min={license.total_users} max="2147483647" step="1" value={maxUsers} onChange={event => setMaxUsers(event.target.value)} />
                    <small>Leave blank for unlimited. Current total: {license.total_users}.</small>
                </label>
            )}
            <label className="management-field">
                <span>Reason</span>
                <textarea value={reason} onChange={event => setReason(event.target.value)} minLength={3} maxLength={1000} rows="4" required />
                <small>3–1000 characters.</small>
            </label>
            {error && <p className="management-error" role="alert">{error}</p>}
            <div className="management-dialog-actions">
                <button type="button" className="management-button secondary" onClick={onClose} disabled={busy}>Cancel</button>
                <button type="submit" className="management-button primary" disabled={busy}>{busy ? 'Saving...' : 'Continue'}</button>
            </div>
        </form>
    );
}

function LicenseDetails({ license, isSuperAdmin, onAction }) {
    if (!license) return null;

    return (
        <>
            <dl className="management-detail-grid">
                <dt>License code</dt><dd>{license.license_code || '—'}</dd>
                <dt>Organization</dt><dd>{license.organization_name} ({license.organization_code})</dd>
                <dt>License status</dt><dd><StatusBadge status={license.license_status} /></dd>
                <dt>Organization status</dt><dd><StatusBadge status={license.organization_status} /></dd>
                <dt>Start date</dt><dd>{new Date(license.starts_at).toLocaleDateString()}</dd>
                <dt>Expiry date</dt><dd>{new Date(license.expires_at).toLocaleDateString()}</dd>
                <dt>Remaining days</dt><dd>{license.remaining_days ?? '—'}</dd>
                <dt>Total users</dt><dd>{license.total_users}</dd>
                <dt>Maximum users</dt><dd>{license.max_users ?? 'Unlimited'}</dd>
                <dt>Available slots</dt><dd>{license.available_user_slots ?? 'Unlimited'}</dd>
            </dl>
            {isSuperAdmin && (
                <div className="management-action-bar">
                    <button type="button" className="management-button secondary" onClick={() => onAction('renew')}>Renew license</button>
                    <button type="button" className="management-button secondary" onClick={() => onAction('limit')}>Change user limit</button>
                    {license.is_suspended ? (
                        <button type="button" className="management-button primary" onClick={() => onAction('reactivate')}>Reactivate</button>
                    ) : (
                        <button type="button" className="management-button danger" onClick={() => onAction('suspend')}>Suspend</button>
                    )}
                </div>
            )}
        </>
    );
}

export default function LicensesPage() {
    const { user } = useAuth();
    const isSuperAdmin = user.role === 'super_admin';
    const [search, setSearch] = useState('');
    const [licenseStatus, setLicenseStatus] = useState('all');
    const [directoryPage, setDirectoryPage] = useState(1);
    const [directoryRows, setDirectoryRows] = useState([]);
    const [directoryPagination, setDirectoryPagination] = useState(null);
    const [directoryLoading, setDirectoryLoading] = useState(isSuperAdmin);
    const [directoryError, setDirectoryError] = useState('');
    const [selectedOrganizationId, setSelectedOrganizationId] = useState(
        isSuperAdmin ? '' : user.organizationId
    );
    const [license, setLicense] = useState(null);
    const [licenseLoading, setLicenseLoading] = useState(false);
    const [licenseError, setLicenseError] = useState('');
    const [history, setHistory] = useState([]);
    const [historyPagination, setHistoryPagination] = useState(null);
    const [historyPage, setHistoryPage] = useState(1);
    const [historyAction, setHistoryAction] = useState('all');
    const [historyLoading, setHistoryLoading] = useState(false);
    const [historyError, setHistoryError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [dialogAction, setDialogAction] = useState('');
    const [confirm, setConfirm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [success, setSuccess] = useState('');
    const pending = useRef(false);

    useEffect(() => {
        if (!isSuperAdmin) return undefined;
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setDirectoryLoading(true);
            setDirectoryError('');
            try {
                const response = await organizationsApi.listOrganizations({
                    search,
                    status: 'all',
                    licenseStatus,
                    sortBy: 'expires_at',
                    sortOrder: 'asc',
                    page: directoryPage,
                    limit: 20
                }, controller.signal);
                setDirectoryRows(response.data.organizations);
                setDirectoryPagination(response.data.pagination);
                if (
                    selectedOrganizationId &&
                    !response.data.organizations.some(row => row.id === selectedOrganizationId)
                ) {
                    setSelectedOrganizationId('');
                }
            } catch (error) {
                if (error.name !== 'AbortError') setDirectoryError(error.message || 'Unable to load licenses.');
            } finally {
                if (!controller.signal.aborted) setDirectoryLoading(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [isSuperAdmin, search, licenseStatus, directoryPage, refresh]);

    useEffect(() => {
        if (!selectedOrganizationId) {
            setLicense(null);
            return undefined;
        }
        const controller = new AbortController();
        setLicenseLoading(true);
        setLicenseError('');
        licensesApi.getLicense(selectedOrganizationId, controller.signal)
            .then(response => setLicense(response.data))
            .catch(error => {
                if (error.name !== 'AbortError') setLicenseError(error.message || 'Unable to load license details.');
            })
            .finally(() => {
                if (!controller.signal.aborted) setLicenseLoading(false);
            });
        return () => controller.abort();
    }, [selectedOrganizationId, refresh]);

    useEffect(() => {
        if (!isSuperAdmin || !selectedOrganizationId) {
            setHistory([]);
            setHistoryPagination(null);
            return undefined;
        }
        const controller = new AbortController();
        setHistoryLoading(true);
        setHistoryError('');
        licensesApi.getLicenseHistory(selectedOrganizationId, {
            page: historyPage,
            limit: 20,
            action: historyAction
        }, controller.signal)
            .then(response => {
                setHistory(response.data.history);
                setHistoryPagination(response.data.pagination);
            })
            .catch(error => {
                if (error.name !== 'AbortError') setHistoryError(error.message || 'Unable to load license history.');
            })
            .finally(() => {
                if (!controller.signal.aborted) setHistoryLoading(false);
            });
        return () => controller.abort();
    }, [isSuperAdmin, selectedOrganizationId, historyPage, historyAction, refresh]);

    function chooseOrganization(id) {
        setSelectedOrganizationId(id);
        setHistoryPage(1);
        setSuccess('');
    }

    function beginAction(action) {
        setDialogAction(action);
        setSuccess('');
    }

    async function submitAction(payload) {
        setConfirm({ action: dialogAction, payload });
    }

    async function applyAction() {
        if (!confirm || pending.current) return;
        pending.current = true;
        setBusy(true);
        setSuccess('');
        try {
            const actions = {
                renew: licensesApi.renewLicense,
                suspend: licensesApi.suspendLicense,
                reactivate: licensesApi.reactivateLicense,
                limit: licensesApi.updateLicenseLimit
            };
            await actions[confirm.action](selectedOrganizationId, confirm.payload);
            setDialogAction('');
            setConfirm(null);
            setSuccess('License updated successfully.');
            setHistoryPage(1);
            setRefresh(value => value + 1);
        } catch (error) {
            setLicenseError(error.message || 'Unable to update license.');
            setConfirm(null);
            setDialogAction('');
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    const directoryColumns = [
        { key: 'name', label: 'Organization', render: row => <><strong>{row.name}</strong><small className="management-subline">{row.code}</small></> },
        { key: 'license_status', label: 'Status', render: row => <StatusBadge status={row.license_status} /> },
        { key: 'starts_at', label: 'Start date', render: row => row.starts_at ? new Date(row.starts_at).toLocaleDateString() : '—' },
        { key: 'expires_at', label: 'Expiry date', render: row => row.expires_at ? new Date(row.expires_at).toLocaleDateString() : '—' },
        { key: 'remaining_days', label: 'Remaining days', render: row => row.remaining_days ?? '—' },
        { key: 'max_users', label: 'Maximum users', render: row => row.max_users ?? 'Unlimited' },
        { key: 'actions', label: 'Actions', render: row => <button type="button" className="management-link-button" onClick={() => chooseOrganization(row.id)}>View license</button> }
    ];

    const historyColumns = [
        { key: 'action', label: 'Action', render: row => <StatusBadge status={row.action} /> },
        { key: 'performed_by_name', label: 'Performed by', render: row => row.performed_by_name || 'Unknown user' },
        { key: 'reason', label: 'Reason' },
        { key: 'created_at', label: 'Timestamp', render: row => new Date(row.created_at).toLocaleString() }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><KeyRound size={15} /> Administration</span>
                    <h1>License management</h1>
                    <p>{isSuperAdmin ? 'Review organization licenses and manage terms and access.' : 'View your organization license details.'}</p>
                </div>
            </div>

            {success && <p className="management-success" role="status">{success}</p>}
            {(directoryError || licenseError) && (
                <div className="management-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>{directoryError || licenseError}</span>
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(value => value + 1)}>
                        Retry
                    </button>
                </div>
            )}

            {isSuperAdmin && (
                <section className="management-panel">
                    <div className="management-panel-heading">
                        <h2>Organization licenses</h2>
                    </div>
                    <div className="management-filters">
                        <label className="management-search">
                            <Search size={17} />
                            <span className="management-visually-hidden">Search organizations</span>
                            <input value={search} onChange={event => {
                                setSearch(event.target.value);
                                setDirectoryPage(1);
                            }} placeholder="Search organizations" />
                        </label>
                        <label className="management-filter">
                            <span>License status</span>
                            <select value={licenseStatus} onChange={event => {
                                setLicenseStatus(event.target.value);
                                setDirectoryPage(1);
                            }}>
                                <option value="all">All licenses</option>
                                <option value="active">Active</option>
                                <option value="expiring_soon">Expiring soon</option>
                                <option value="expired">Expired</option>
                                <option value="suspended">Suspended</option>
                                <option value="scheduled">Scheduled</option>
                            </select>
                        </label>
                    </div>
                    <DataTable columns={directoryColumns} rows={directoryRows} loading={directoryLoading} emptyMessage="No licenses match these filters." />
                    <Pagination pagination={directoryPagination} onPageChange={setDirectoryPage} />
                </section>
            )}

            {(selectedOrganizationId || license) && (
                <section className="management-panel">
                    <div className="management-panel-heading">
                        <h2>License details</h2>
                        {isSuperAdmin && (
                            <label className="management-filter">
                                <span>Select organization</span>
                                <select value={selectedOrganizationId} onChange={event => chooseOrganization(event.target.value)}>
                                    <option value="">Select an organization</option>
                                    {directoryRows.map(row => <option key={row.id} value={row.id}>{row.name} ({row.code})</option>)}
                                </select>
                            </label>
                        )}
                    </div>
                    {licenseLoading ? (
                        <div className="niteops-skeleton niteops-skeleton-block" role="status" aria-label="Loading license details" />
                    ) : license ? (
                        <LicenseDetails license={license} isSuperAdmin={isSuperAdmin} onAction={beginAction} />
                    ) : (
                        <p className="management-empty">Choose an organization to view its license.</p>
                    )}
                </section>
            )}

            {isSuperAdmin && selectedOrganizationId && (
                <section className="management-panel">
                    <div className="management-panel-heading management-history-heading">
                        <div>
                            <h2>License history</h2>
                            <p>Changes and actions recorded for this license.</p>
                        </div>
                        <label className="management-filter">
                            <span>Action</span>
                            <select value={historyAction} onChange={event => {
                                setHistoryAction(event.target.value);
                                setHistoryPage(1);
                            }}>
                                <option value="all">All actions</option>
                                <option value="created">Created</option>
                                <option value="renewed">Renewed</option>
                                <option value="suspended">Suspended</option>
                                <option value="reactivated">Reactivated</option>
                                <option value="modified">Modified</option>
                            </select>
                        </label>
                    </div>
                    {historyError && <p className="management-error" role="alert">{historyError}</p>}
                    <DataTable columns={historyColumns} rows={history} loading={historyLoading} emptyMessage="No history entries for this license." />
                    <Pagination pagination={historyPagination} onPageChange={setHistoryPage} />
                </section>
            )}

            <FormDialog
                open={Boolean(dialogAction)}
                title={{
                    renew: 'Renew license',
                    suspend: 'Suspend license',
                    reactivate: 'Reactivate license',
                    limit: 'Change user limit'
                }[dialogAction] || ''}
                onClose={() => {
                    if (!busy) setDialogAction('');
                }}
                busy={busy}
            >
                {license && (
                    <LicenseActionForm
                        key={`${dialogAction}-${license.license_id}`}
                        action={dialogAction}
                        license={license}
                        busy={busy}
                        onClose={() => setDialogAction('')}
                        onSubmit={submitAction}
                    />
                )}
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirm)}
                title="Confirm license change"
                message={`Apply the ${confirm?.action || ''} action to ${license?.organization_name || 'this organization'}?`}
                confirmLabel="Apply change"
                danger={confirm?.action === 'suspend'}
                busy={busy}
                onCancel={() => setConfirm(null)}
                onConfirm={applyAction}
            />
        </section>
    );
}
