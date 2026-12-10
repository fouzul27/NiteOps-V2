import React, { useEffect, useRef, useState } from 'react';
import { Clock, RefreshCw, Search } from 'lucide-react';
import * as organizationsApi from '../api/organizations.js';
import * as slaApi from '../api/sla.js';
import DataTable from '../components/management/DataTable.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import { getRoleLabel } from '../config/roles.js';
import { useAuth } from '../hooks/useAuth.js';
import '../styles/management.css';
import '../styles/integrations.css';

const priorities = ['critical', 'high', 'medium', 'low'];
const minDurationMinutes = 1;
const maxDurationMinutes = 525600;
const minWarningPercentage = 1;
const maxWarningPercentage = 99;

function toForm(policy) {
    return {
        firstResponseMinutes: String(policy.first_response_minutes),
        resolutionMinutes: String(policy.resolution_minutes),
        warningPercentage: String(policy.warning_percentage),
        pauseOnWaitingClient: policy.pause_on_waiting_client,
        isActive: policy.is_active
    };
}

function validInteger(value, min, max) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max;
}

export default function SlaPoliciesPage() {
    const { user } = useAuth();
    const isSuperAdmin = user.role === 'super_admin';
    const [organizationSearch, setOrganizationSearch] = useState('');
    const [organizations, setOrganizations] = useState([]);
    const [organizationLoading, setOrganizationLoading] = useState(false);
    const [organizationError, setOrganizationError] = useState('');
    const [organizationId, setOrganizationId] = useState(
        isSuperAdmin ? '' : user.organizationId
    );
    const [policies, setPolicies] = useState([]);
    const [access, setAccess] = useState(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [editing, setEditing] = useState(null);
    const [form, setForm] = useState(null);
    const [formError, setFormError] = useState('');
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);
    const [success, setSuccess] = useState('');
    const pending = useRef(false);

    useEffect(() => {
        if (!isSuperAdmin) return undefined;
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            setOrganizationLoading(true);
            setOrganizationError('');
            try {
                const response = await organizationsApi.listOrganizations({
                    search: organizationSearch.trim(),
                    status: 'all',
                    licenseStatus: 'all',
                    sortBy: 'name',
                    sortOrder: 'asc',
                    page: 1,
                    limit: 100
                }, controller.signal);
                const rows = response?.data?.organizations;
                if (!Array.isArray(rows)) {
                    throw new Error('The organization directory returned an invalid response.');
                }
                setOrganizations(current => {
                    const selected = current.find(row => row.id === organizationId);
                    return selected && !rows.some(row => row.id === selected.id)
                        ? [selected, ...rows]
                        : rows;
                });
            } catch (error) {
                if (error.name !== 'AbortError') {
                    setOrganizationError(error.message || 'Unable to load organizations.');
                }
            } finally {
                if (!controller.signal.aborted) setOrganizationLoading(false);
            }
        }, 250);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [isSuperAdmin, organizationSearch, organizationId]);

    useEffect(() => {
        if (!organizationId) {
            setPolicies([]);
            setAccess(null);
            setLoading(false);
            return undefined;
        }
        const controller = new AbortController();
        setLoading(true);
        setLoadError('');
        slaApi.getSlaPolicies(organizationId, controller.signal)
            .then(response => {
                const data = response?.data;
                if (!Array.isArray(data?.policies) || typeof data?.access?.readOnly !== 'boolean') {
                    throw new Error('The SLA policy service returned an invalid response.');
                }
                setPolicies(data.policies);
                setAccess(data.access);
            })
            .catch(error => {
                if (error.name !== 'AbortError') {
                    setLoadError(error.message || 'Unable to load SLA policies.');
                    setPolicies([]);
                    setAccess(null);
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [organizationId, refresh]);

    function openEditor(policy) {
        setEditing(policy);
        setForm(toForm(policy));
        setFormError('');
        setSuccess('');
    }

    function closeEditor() {
        if (pending.current) return;
        setEditing(null);
        setForm(null);
        setFormError('');
        setConfirm(false);
    }

    function updateForm(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    function validateForm() {
        const firstResponse = Number(form.firstResponseMinutes);
        const resolution = Number(form.resolutionMinutes);
        const warning = Number(form.warningPercentage);
        if (!validInteger(form.firstResponseMinutes, minDurationMinutes, maxDurationMinutes)) {
            return `First response must be an integer from ${minDurationMinutes} to ${maxDurationMinutes} minutes.`;
        }
        if (!validInteger(form.resolutionMinutes, minDurationMinutes, maxDurationMinutes)) {
            return `Resolution must be an integer from ${minDurationMinutes} to ${maxDurationMinutes} minutes.`;
        }
        if (resolution < firstResponse) {
            return 'Resolution duration must not be shorter than first response duration.';
        }
        if (!validInteger(form.warningPercentage, minWarningPercentage, maxWarningPercentage)) {
            return `Warning percentage must be an integer from ${minWarningPercentage} to ${maxWarningPercentage}.`;
        }
        if (typeof form.pauseOnWaitingClient !== 'boolean' || typeof form.isActive !== 'boolean') {
            return 'Choose valid SLA policy options.';
        }
        return '';
    }

    function submitEditor(event) {
        event.preventDefault();
        const error = validateForm();
        if (error) {
            setFormError(error);
            return;
        }
        setFormError('');
        setConfirm(true);
    }

    async function savePolicy() {
        if (!editing || !form || pending.current || access?.readOnly) return;
        pending.current = true;
        setBusy(true);
        setFormError('');
        setSuccess('');
        try {
            const response = await slaApi.updateSlaPolicy(organizationId, editing.priority, {
                firstResponseMinutes: Number(form.firstResponseMinutes),
                resolutionMinutes: Number(form.resolutionMinutes),
                warningPercentage: Number(form.warningPercentage),
                pauseOnWaitingClient: form.pauseOnWaitingClient,
                isActive: form.isActive
            });
            if (response?.data?.policy?.priority !== editing.priority) {
                throw new Error('The SLA policy service returned an invalid update response.');
            }
            setSuccess(`${editing.priority} priority SLA policy updated. The policy is shared across this organization’s teams.`);
            setEditing(null);
            setForm(null);
            setConfirm(false);
            setRefresh(value => value + 1);
        } catch (error) {
            setFormError(error.message || 'Unable to update the SLA policy.');
            setConfirm(false);
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    const columns = [
        { key: 'priority', label: 'Priority', render: row => row.priority[0].toUpperCase() + row.priority.slice(1) },
        { key: 'first_response_minutes', label: 'First response', render: row => `${row.first_response_minutes} min` },
        { key: 'resolution_minutes', label: 'Resolution', render: row => `${row.resolution_minutes} min` },
        { key: 'warning_percentage', label: 'Warning threshold', render: row => `${row.warning_percentage}%` },
        { key: 'pause_on_waiting_client', label: 'Pause while waiting for client', render: row => row.pause_on_waiting_client ? 'Yes' : 'No' },
        { key: 'is_active', label: 'Policy status', render: row => row.is_active ? 'Active' : 'Inactive' },
        { key: 'updated_at', label: 'Last updated', render: row => row.updated_at ? new Date(row.updated_at).toLocaleString() : '—' },
        {
            key: 'actions',
            label: 'Actions',
            render: row => (
                <button
                    type="button"
                    className="management-link-button"
                    onClick={() => openEditor(row)}
                    disabled={access?.readOnly}
                    title={access?.readOnly ? 'The organization license is read-only.' : undefined}
                >
                    Edit
                </button>
            )
        }
    ];

    return (
        <div className="v2-page integration-page">
            <div className="v2-page-heading">
                <div>
                    <span className="integration-eyebrow"><Clock size={14} /> SLA MANAGEMENT</span>
                    <h1>Organization SLA Policies</h1>
                    <p>Shared SLA targets apply consistently to every team in the selected organization.</p>
                </div>
                <button
                    type="button"
                    className="management-button secondary compact"
                    onClick={() => setRefresh(value => value + 1)}
                    disabled={!organizationId || loading}
                >
                    <RefreshCw size={15} /> Refresh
                </button>
            </div>

            {isSuperAdmin && (
                <section className="v2-panel sla-organization-picker">
                    <label className="management-search">
                        <Search size={16} />
                        <span className="management-visually-hidden">Search organizations</span>
                        <input
                            type="search"
                            value={organizationSearch}
                            onChange={event => setOrganizationSearch(event.target.value)}
                            placeholder="Search organizations"
                        />
                    </label>
                    <label className="management-field">
                        <span>Organization</span>
                        <select
                            value={organizationId}
                            onChange={event => setOrganizationId(event.target.value)}
                            disabled={organizationLoading}
                        >
                            <option value="">Select an organization</option>
                            {organizations.map(organization => (
                                <option key={organization.id} value={organization.id}>
                                    {organization.name} ({organization.code})
                                </option>
                            ))}
                        </select>
                    </label>
                    {organizationError && <p className="management-error" role="alert">{organizationError}</p>}
                </section>
            )}

            {access?.readOnly && (
                <p className="ticket-readonly-banner" role="status">
                    Organization SLA policies are read-only while the license is restricted.
                </p>
            )}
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
                <div className="management-panel-heading">
                    <div>
                        <h2>{isSuperAdmin ? 'Selected organization SLA policies' : 'Organization-wide SLA policies'}</h2>
                        <p>
                            {isSuperAdmin
                                ? 'Choose an organization to review or manage its organization-wide SLA policies.'
                                : `${getRoleLabel(user.role)} views and manages organization-wide SLA targets shared across teams in this organization.`}
                        </p>
                    </div>
                    {access?.licenseStatus && (
                        <span className="management-subline">License: {access.licenseStatus}</span>
                    )}
                </div>
                {!organizationId ? (
                    <div className="management-empty">Select an organization to load SLA policies.</div>
                ) : (
                    <DataTable
                        columns={columns}
                        rows={policies}
                        loading={loading}
                        emptyMessage="No SLA policies were returned for this organization."
                    />
                )}
            </section>

            <FormDialog
                open={Boolean(editing)}
                title={`Edit ${editing?.priority || ''} SLA policy`}
                onClose={closeEditor}
                busy={busy}
            >
                {form && (
                    <form className="management-form" onSubmit={submitEditor}>
                        <p className="integration-dialog-description">
                            This organization-level policy is shared by all of the organization’s teams.
                        </p>
                        <div className="management-form-grid">
                            <label className="management-field">
                                <span>First response (minutes)</span>
                                <input type="number" min={minDurationMinutes} max={maxDurationMinutes} step="1" value={form.firstResponseMinutes} onChange={event => updateForm('firstResponseMinutes', event.target.value)} required disabled={busy || access?.readOnly} />
                            </label>
                            <label className="management-field">
                                <span>Resolution (minutes)</span>
                                <input type="number" min={minDurationMinutes} max={maxDurationMinutes} step="1" value={form.resolutionMinutes} onChange={event => updateForm('resolutionMinutes', event.target.value)} required disabled={busy || access?.readOnly} />
                            </label>
                            <label className="management-field">
                                <span>Warning threshold (%)</span>
                                <input type="number" min={minWarningPercentage} max={maxWarningPercentage} step="1" value={form.warningPercentage} onChange={event => updateForm('warningPercentage', event.target.value)} required disabled={busy || access?.readOnly} />
                            </label>
                            <label className="management-checkbox">
                                <input type="checkbox" checked={form.pauseOnWaitingClient} onChange={event => updateForm('pauseOnWaitingClient', event.target.checked)} disabled={busy || access?.readOnly} />
                                <span>Pause SLA while waiting for client</span>
                            </label>
                            <label className="management-checkbox">
                                <input type="checkbox" checked={form.isActive} onChange={event => updateForm('isActive', event.target.checked)} disabled={busy || access?.readOnly} />
                                <span>Policy active</span>
                            </label>
                        </div>
                        {formError && <p className="management-error" role="alert">{formError}</p>}
                        <div className="management-dialog-actions">
                            <button type="button" className="management-button secondary" onClick={closeEditor} disabled={busy}>Cancel</button>
                            <button type="submit" className="management-button primary" disabled={busy || access?.readOnly}>Review changes</button>
                        </div>
                    </form>
                )}
            </FormDialog>

            <ConfirmDialog
                open={confirm}
                title="Update shared SLA policy?"
                message="This update applies across all teams in the selected organization."
                confirmLabel="Update policy"
                busy={busy}
                onConfirm={savePolicy}
                onCancel={() => setConfirm(false)}
            />
        </div>
    );
}
