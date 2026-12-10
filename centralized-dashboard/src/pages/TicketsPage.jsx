import React, { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import * as organizationsApi from '../api/organizations.js';
import * as teamsApi from '../api/teams.js';
import { NOTIFICATIONS_CHANGED_EVENT } from '../api/notifications.js';
import { getRoleLabel } from '../config/roles.js';
import {
    assignTicket,
    createTicket,
    downloadAttachment,
    listAttachments,
    listOrganizationTickets,
    listTickets,
    uploadAttachments
} from '../api/tickets.js';
import FormDialog from '../components/management/FormDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import TicketDetails from '../components/tickets/TicketDetails.jsx';
import TicketFilters from '../components/tickets/TicketFilters.jsx';
import TicketForm from '../components/tickets/TicketForm.jsx';
import TicketTable from '../components/tickets/TicketTable.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { formatTicketError, isVersionConflict } from '../components/tickets/ticketUtils.js';
import '../styles/management.css';
import '../styles/tickets.css';
import '../styles/integrations.css';

const initialFilters = {
    search: '',
    status: 'all',
    priority: 'all',
    impact: 'all',
    queue: 'all',
    category: '',
    assignedTo: '',
    createdBy: '',
    organizationId: '',
    teamId: '',
    page: 1,
    limit: 20,
    sortBy: 'createdAt',
    sortOrder: 'desc'
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxTicketAttachments = 20;

async function getSha256(file) {
    if (!globalThis.crypto?.subtle) {
        throw new Error('Secure attachment verification is unavailable in this browser.');
    }

    const digest = await globalThis.crypto.subtle.digest(
        'SHA-256',
        await file.arrayBuffer()
    );
    return Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, '0')
    ).join('');
}

async function getFilesNotYetUploaded(
    ticketId,
    files,
    attachments,
    uploaderId
) {
    const pending = files.map(file => ({ file }));
    const fileHashes = new Map();
    for (const attachment of attachments) {
        if (
            attachment.visibility !== 'public' ||
            attachment.uploaded_by !== uploaderId
        ) {
            continue;
        }

        const matchingFiles = pending.filter(({ file }) =>
            file.name.normalize('NFC') === attachment.original_filename.normalize('NFC') &&
            file.size === Number(attachment.size_bytes)
        );
        if (matchingFiles.length === 0) continue;

        if (!attachment.id) {
            throw new Error('An existing attachment is missing its identifier.');
        }
        const existingFile = await downloadAttachment(ticketId, attachment.id);
        if (existingFile.size !== Number(attachment.size_bytes)) {
            throw new Error('An existing attachment could not be verified.');
        }
        const existingHash = await getSha256(existingFile);

        for (const item of matchingFiles) {
            let fileHash = fileHashes.get(item.file);
            if (!fileHash) {
                fileHash = await getSha256(item.file);
                fileHashes.set(item.file, fileHash);
            }
            if (fileHash === existingHash) {
                const index = pending.indexOf(item);
                if (index >= 0) pending.splice(index, 1);
                break;
            }
        }
    }

    return pending.map(item => item.file);
}

export default function TicketsPage({
    initialTicketId = '',
    onClearInitialTicket,
    initialCreateOpen = false,
    onClearInitialCreate,
    completedWorkMode = false
}) {
    const { user } = useAuth();
    const [tickets, setTickets] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [access, setAccess] = useState(null);
    const [filters, setFilters] = useState(() => ({
        ...initialFilters,
        ...(completedWorkMode ? { status: 'resolved' } : {})
    }));
    const [loading, setLoading] = useState(true);
    const [listError, setListError] = useState('');
    const [listRevision, setListRevision] = useState(0);
    const [selectedTicketId, setSelectedTicketId] = useState(initialTicketId || '');
    const [createOpen, setCreateOpen] = useState(Boolean(initialCreateOpen));
    const [creating, setCreating] = useState(false);
    const [createPhase, setCreatePhase] = useState('idle');
    const [createdTicket, setCreatedTicket] = useState(null);
    const creatingRef = useRef(false);
    const [quickAssignTicket, setQuickAssignTicket] = useState(null);
    const [quickAssigneeId, setQuickAssigneeId] = useState('');
    const [quickAssignCandidates, setQuickAssignCandidates] = useState([]);
    const [quickAssignLoading, setQuickAssignLoading] = useState(false);
    const [quickAssignSaving, setQuickAssignSaving] = useState(false);
    const [quickAssignError, setQuickAssignError] = useState('');
    const [notice, setNotice] = useState('');
    const [organizationSearch, setOrganizationSearch] = useState('');
    const [organizations, setOrganizations] = useState([]);
    const [organizationsLoading, setOrganizationsLoading] = useState(false);
    const [organizationsError, setOrganizationsError] = useState('');
    const [teams, setTeams] = useState([]);
    const [teamsLoading, setTeamsLoading] = useState(false);
    const selectedOrganizationRef = useRef(null);

    useEffect(() => {
        if (initialTicketId) {
            setSelectedTicketId(initialTicketId);
        }
    }, [initialTicketId]);

    useEffect(() => {
        if (initialCreateOpen) {
            setCreateOpen(true);
            onClearInitialCreate?.();
        }
    }, [initialCreateOpen, onClearInitialCreate]);

    useEffect(() => {
        if (!quickAssignTicket || user.role !== 'administrator' || !user.teamId) {
            return undefined;
        }
        const controller = new AbortController();
        setQuickAssignLoading(true);
        setQuickAssignError('');
        teamsApi.getAssignmentCandidates(user.teamId, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    setQuickAssignCandidates(response?.data?.candidates || []);
                }
            })
            .catch(error => {
                if (error.name !== 'AbortError') {
                    setQuickAssignCandidates([]);
                    setQuickAssignError(formatTicketError(error));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setQuickAssignLoading(false);
            });
        return () => controller.abort();
    }, [quickAssignTicket, user.role, user.teamId]);

    useEffect(() => {
        setFilters(current => ({
            ...current,
            status: completedWorkMode
                ? (['resolved', 'closed'].includes(current.status) ? current.status : 'resolved')
                : (completedWorkMode === false ? current.status : 'all'),
            page: 1
        }));
    }, [completedWorkMode]);

    useEffect(() => {
        if (user.role !== 'super_admin') return undefined;
        const controller = new AbortController();
        setTeamsLoading(true);
        teamsApi.listTeams({
            ...(filters.organizationId ? { organizationId: filters.organizationId } : {}),
            limit: 100,
            sortBy: 'name',
            sortOrder: 'asc'
        }, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    setTeams(response?.data?.teams || []);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setTeams([]);
            })
            .finally(() => {
                if (!controller.signal.aborted) setTeamsLoading(false);
            });
        return () => controller.abort();
    }, [user.role, filters.organizationId]);

    useEffect(() => {
        if (user.role !== 'super_admin') return undefined;

        const controller = new AbortController();
        setOrganizationsLoading(true);
        setOrganizationsError('');
        const timer = window.setTimeout(async () => {
            try {
                const response = await organizationsApi.listOrganizations({
                    search: organizationSearch.trim(),
                    status: 'all',
                    licenseStatus: 'all',
                    page: 1,
                    limit: 100,
                    sortBy: 'name',
                    sortOrder: 'asc'
                }, controller.signal);
                const rows = response?.data?.organizations;
                if (!Array.isArray(rows)) {
                    throw new Error('The organization directory returned an invalid response.');
                }
                const selected = selectedOrganizationRef.current;
                setOrganizations(
                    selected && !rows.some(row => row.id === selected.id)
                        ? [selected, ...rows]
                        : rows
                );
            } catch (error) {
                if (error.name !== 'AbortError') {
                    setOrganizationsError(formatTicketError(error));
                    setOrganizations(selectedOrganizationRef.current
                        ? [selectedOrganizationRef.current]
                        : []);
                }
            } finally {
                if (!controller.signal.aborted) setOrganizationsLoading(false);
            }
        }, 250);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [user.role, organizationSearch]);

    useEffect(() => {
        const controller = new AbortController();
        let disposed = false;
        if (selectedTicketId) {
            setLoading(false);
            return () => controller.abort();
        }
        setLoading(true);
        setListError('');
        setAccess(null);

        if (
            (filters.assignedTo && !uuidPattern.test(filters.assignedTo)) ||
            (filters.createdBy && !uuidPattern.test(filters.createdBy))
        ) {
            setListError('Assignee and requester filters must be valid user IDs.');
            setLoading(false);
            setTickets([]);
            setPagination(null);
            return () => controller.abort();
        }

        const params = {
            page: filters.page,
            limit: filters.limit,
            sortBy: filters.sortBy,
            sortOrder: filters.sortOrder
        };
        if (filters.search.trim()) params.search = filters.search.trim();
        if (filters.status !== 'all') params.status = filters.status;
        if (filters.priority !== 'all') params.priority = filters.priority;
        if (filters.impact !== 'all') params.impact = filters.impact;
        if (filters.queue !== 'all') params.queue = filters.queue;
        if (filters.category.trim()) params.category = filters.category.trim();
        if (filters.assignedTo) params.assignedTo = filters.assignedTo.trim();
        if (filters.createdBy) params.createdBy = filters.createdBy.trim();

        const timer = window.setTimeout(async () => {
            try {
                const response = user.role === 'super_admin' && filters.teamId
                    ? await listTeamTickets(
                        filters.teamId,
                        params,
                        controller.signal
                    )
                    : user.role === 'super_admin' && filters.organizationId
                        ? await listOrganizationTickets(
                            filters.organizationId,
                            params,
                            controller.signal
                        )
                        : await listTickets(params, controller.signal);

                if (controller.signal.aborted) return;
                const data = response?.data;
                if (
                    !Array.isArray(data?.tickets) ||
                    !data?.pagination ||
                    typeof data?.access?.readOnly !== 'boolean'
                ) {
                    throw new Error('The ticket directory returned an invalid response.');
                }
                setTickets(data.tickets);
                setPagination(data.pagination);
                setAccess(data.access);
            } catch (error) {
                if (error.name !== 'AbortError' && !disposed) {
                    setListError(formatTicketError(error));
                    setTickets([]);
                    setPagination(null);
                }
            } finally {
                if (!controller.signal.aborted && !disposed) setLoading(false);
            }
        }, filters.search ? 250 : 0);

        return () => {
            disposed = true;
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [filters, user.role, user.organizationId, user.teamId, listRevision, selectedTicketId]);

    const canRequestCreation = user.role === 'client' ||
        user.role === 'administrator';
    const accessReady = user.role === 'super_admin' || access !== null;
    const readOnly = access?.readOnly === true;
    const canCreate = canRequestCreation && accessReady && !readOnly;

    async function getFilesNotUploaded(ticketId, files) {
        const response = await listAttachments(ticketId, {
            page: 1,
            limit: maxTicketAttachments,
            sortOrder: 'asc'
        });
        const data = response?.data;
        const total = Number(data?.pagination?.total);
        if (
            !Array.isArray(data?.attachments) ||
            !data?.pagination ||
            !Number.isInteger(total) ||
            total !== data.attachments.length
        ) {
            throw new Error('Could not verify the ticket attachment list.');
        }
        if (data.attachments.some(attachment =>
            !attachment ||
            typeof attachment.original_filename !== 'string' ||
            !Number.isSafeInteger(Number(attachment.size_bytes)) ||
            Number(attachment.size_bytes) < 1 ||
            typeof attachment.uploaded_by !== 'string' ||
            typeof attachment.visibility !== 'string'
        )) {
            throw new Error('The ticket attachment list returned invalid records.');
        }

        return getFilesNotYetUploaded(
            ticketId,
            files,
            data.attachments,
            user.id
        );
    }

    async function uploadCreatedTicketFiles(
        ticketId,
        files,
        reconcileBeforeUpload = false
    ) {
        let filesToUpload = files;
        if (reconcileBeforeUpload) {
            try {
                filesToUpload = await getFilesNotUploaded(ticketId, files);
            } catch (error) {
                return {
                    pendingFiles: files,
                    uploadError: `The ticket was created, but existing attachments could not be verified (${formatTicketError(error)}). No files were sent. Retry to verify again; this will not create another ticket.`
                };
            }
        }

        if (filesToUpload.length === 0) {
            return { pendingFiles: [], uploadError: '' };
        }

        try {
            const response = await uploadAttachments(
                ticketId,
                filesToUpload,
                { visibility: 'public' }
            );
            const data = response?.data;
            if (
                !Number.isInteger(data?.uploadedCount) ||
                data.uploadedCount !== filesToUpload.length ||
                !Array.isArray(data?.attachments) ||
                data.attachments.length !== filesToUpload.length
            ) {
                throw new Error('The attachment service returned an invalid upload result.');
            }
            return { pendingFiles: [], uploadError: '' };
        } catch (uploadError) {
            const uploadMessage = formatTicketError(uploadError);
            try {
                const pendingFiles = await getFilesNotUploaded(ticketId, files);
                if (pendingFiles.length === 0) {
                    return { pendingFiles: [], uploadError: '' };
                }
                return {
                    pendingFiles,
                    uploadError: `The ticket was created, but attachment upload failed: ${uploadMessage} ${pendingFiles.length} file(s) remain. Retry to upload them without creating another ticket.`
                };
            } catch (reconcileError) {
                return {
                    pendingFiles: files,
                    uploadError: `The ticket was created, but attachment upload failed: ${uploadMessage} Existing uploads could not be verified (${formatTicketError(reconcileError)}). Retry will check existing attachments before sending files; no new ticket will be created.`
                };
            }
        }
    }

    async function submitCreate(payload, files) {
        if (creatingRef.current) {
            throw new Error('Ticket creation or attachment upload is already in progress.');
        }
        creatingRef.current = true;
        setCreating(true);
        setCreatePhase('creating');
        setNotice('');

        try {
            const response = await createTicket(payload);
            const ticket = response?.data?.ticket;
            if (!ticket?.id || !ticket.ticket_number) {
                throw new Error('The ticket service did not return the created ticket details.');
            }
            setCreatedTicket(ticket);
            if (files.length > 0) {
                setCreatePhase('uploading');
                const result = await uploadCreatedTicketFiles(ticket.id, files);
                return { ticket, ...result };
            }
            return { ticket, pendingFiles: [], uploadError: '' };
        } finally {
            creatingRef.current = false;
            setCreating(false);
            setCreatePhase('idle');
        }
    }

    async function retryCreatedTicketFiles(ticket, files) {
        if (creatingRef.current) {
            return {
                pendingFiles: files,
                uploadError: 'An attachment operation is already in progress.'
            };
        }

        creatingRef.current = true;
        setCreating(true);
        setCreatePhase('uploading');
        try {
            return await uploadCreatedTicketFiles(ticket.id, files, true);
        } finally {
            creatingRef.current = false;
            setCreating(false);
            setCreatePhase('idle');
        }
    }

    function completeCreatedTicket(ticket) {
        setCreateOpen(false);
        setCreatedTicket(null);
        setSelectedTicketId(ticket.id);
        setNotice(`Ticket #${ticket.ticket_number} created.`);
        setListRevision(value => value + 1);
    }

    function closeCreateDialog() {
        if (creatingRef.current) return;
        if (createdTicket) {
            completeCreatedTicket(createdTicket);
        } else {
            setCreateOpen(false);
        }
    }

    function openCreate() {
        setCreatedTicket(null);
        setCreatePhase('idle');
        setCreateOpen(true);
        setNotice('');
    }

    function updateFilters(next) {
        setFilters(next);
        setNotice('');
    }

    function updateOrganizationFilter(organizationId) {
        const selected = organizations.find(
            organization => organization.id === organizationId
        );
        selectedOrganizationRef.current = selected
            ? {
                id: selected.id,
                name: selected.name,
                code: selected.code
            }
            : null;
        setFilters(current => ({
            ...current,
            organizationId,
            teamId: '',
            page: 1
        }));
        setNotice('');
    }

    function updateTeamFilter(teamId) {
        setFilters(current => ({
            ...current,
            teamId,
            page: 1
        }));
        setNotice('');
    }

    function sortBy(key) {
        setFilters(current => ({
            ...current,
            sortBy: key,
            sortOrder: current.sortBy === key && current.sortOrder === 'asc'
                ? 'desc'
                : 'asc',
            page: 1
        }));
    }

    function refreshDirectory() {
        setListRevision(value => value + 1);
    }

    function openQuickAssign(row) {
        setQuickAssignError('');
        setQuickAssigneeId(user.id);
        setQuickAssignTicket(row);
    }

    function closeQuickAssign() {
        if (quickAssignSaving) return;
        setQuickAssignTicket(null);
        setQuickAssignError('');
    }

    async function submitQuickAssign(event) {
        event.preventDefault();
        if (!quickAssignTicket || quickAssignSaving) return;
        if (!quickAssigneeId) {
            setQuickAssignError('Select yourself or an active member of your support team.');
            return;
        }
        setQuickAssignSaving(true);
        setQuickAssignError('');
        try {
            await assignTicket(quickAssignTicket.id, {
                assigneeId: quickAssigneeId,
                version: Number(quickAssignTicket.version)
            });
            const ticketNumber = quickAssignTicket.ticket_number;
            setQuickAssignTicket(null);
            setNotice(`Ticket #${ticketNumber} assigned to ${user.teamName || 'your team'}.`);
            window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
            refreshDirectory();
        } catch (error) {
            const message = formatTicketError(error);
            if (isVersionConflict(error)) {
                setQuickAssignTicket(null);
                setListError(`${message} Another Service Desk Admin may have already claimed this ticket. The queue has been refreshed.`);
                refreshDirectory();
            } else {
                setQuickAssignError(message);
            }
        } finally {
            setQuickAssignSaving(false);
        }
    }

    if (selectedTicketId) {
        return (
            <TicketDetails
                ticketId={selectedTicketId}
                user={user}
                notice={notice}
                onBack={() => {
                    setSelectedTicketId('');
                    onClearInitialTicket?.();
                    setNotice('');
                    setListRevision(value => value + 1);
                }}
                onMutation={refreshDirectory}
            />
        );
    }

    return (
        <div className="tickets-page">
            <div className="v2-page-heading ticket-page-heading">
                <div>
                    <h1>
                        {completedWorkMode
                            ? 'Completed Work'
                            : ['team_member', 'client'].includes(user.role)
                                ? 'My Tickets'
                                : 'Service Desk'}
                    </h1>
                    <p>
                        {completedWorkMode
                            ? 'Review completed resolutions and closed tickets assigned to you.'
                            : user.role === 'client'
                                ? 'View and manage your support requests.'
                                : user.role === 'team_member'
                                    ? 'Work the tickets assigned to you.'
                                    : user.role === 'administrator'
                                        ? `${user.teamName ? `${user.teamName} — ` : ''}Manage the shared unassigned queue, your support team tickets, and pending approvals.`
                                        : 'Monitor Service Desk tickets across organizations and support teams.'}
                    </p>
                </div>
                {canRequestCreation && (
                    <button
                        type="button"
                        className="v2-primary-button"
                        onClick={openCreate}
                        disabled={!canCreate}
                        title={!accessReady
                            ? 'Loading organization access status'
                            : readOnly
                                ? 'Ticket creation is disabled while the organization license is read-only'
                                : undefined}
                    >
                        <Plus size={17} />
                        Create ticket
                    </button>
                )}
                <button
                    type="button"
                    className="management-button secondary compact"
                    onClick={refreshDirectory}
                    disabled={loading}
                    aria-label="Refresh ticket directory"
                >
                    <RefreshCw size={15} />
                    {loading ? 'Refreshing…' : 'Refresh'}
                </button>
            </div>

            {accessReady && readOnly && (
                <p className="ticket-readonly-banner" role="status">
                    Your organization is read-only because its license has expired. Ticket details remain available.
                </p>
            )}
            {notice && <p className="ticket-success" role="status">{notice}</p>}

            {completedWorkMode && (
                <div className="integration-tabs" role="group" aria-label="Completed ticket filter" style={{ marginBottom: '12px' }}>
                    {[
                        ['resolved', 'Pending Approval'],
                        ['closed', 'Closed']
                    ].map(([value, label]) => (
                        <button
                            type="button"
                            key={value}
                            className={filters.status === value ? 'active' : ''}
                            aria-pressed={filters.status === value}
                            onClick={() => setFilters(current => ({ ...current, status: value, page: 1 }))}
                        >
                            {label}
                        </button>
                    ))}
                </div>
            )}

            {!completedWorkMode && user.role === 'administrator' && (
                <div className="integration-tabs" role="tablist" aria-label="Service Desk ticket queues" style={{ marginBottom: '12px', flexWrap: 'wrap' }}>
                    {[
                        ['all', 'All Tickets'],
                        ['unassigned', 'Unassigned Queue'],
                        ['my_team', 'My Support Team'],
                        ['pending_review', 'Pending Approval'],
                        ['sla_at_risk', 'SLA At Risk'],
                        ['sla_breached', 'SLA Breached'],
                        ['closed', 'Closed Tickets']
                    ].map(([queueValue, queueLabel]) => (
                        <button
                            type="button"
                            role="tab"
                            key={queueValue}
                            className={filters.queue === queueValue ? 'active' : ''}
                            aria-selected={filters.queue === queueValue}
                            onClick={() => {
                                setNotice('');
                                setFilters(current => ({
                                    ...current,
                                    queue: queueValue,
                                    status: 'all',
                                    page: 1
                                }));
                            }}
                        >
                            {queueLabel}
                        </button>
                    ))}
                </div>
            )}

            <section className="v2-panel ticket-directory-panel" aria-label="Ticket directory">
                {!completedWorkMode && (
                    <TicketFilters
                        filters={filters}
                        onChange={updateFilters}
                        role={user.role}
                        organizations={organizations}
                        teams={teams}
                        organizationSearch={organizationSearch}
                        onOrganizationSearch={setOrganizationSearch}
                        onOrganizationChange={updateOrganizationFilter}
                        onTeamChange={updateTeamFilter}
                        organizationsLoading={organizationsLoading}
                        organizationsError={organizationsError}
                        teamsLoading={teamsLoading}
                    />
                )}
                {listError && (
                    <div className="ticket-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <span>{listError}</span>
                        <button type="button" className="management-button secondary compact" onClick={refreshDirectory}>
                            <RefreshCw size={14} /> Retry
                        </button>
                    </div>
                )}
                <TicketTable
                    tickets={tickets}
                    loading={loading}
                    sortBy={filters.sortBy}
                    sortOrder={filters.sortOrder}
                    onSort={sortBy}
                    user={user}
                    onQuickAssign={user.role === 'administrator' && !readOnly ? openQuickAssign : undefined}
                    onOpen={ticketId => {
                        setNotice('');
                        setSelectedTicketId(ticketId);
                    }}
                />
                {!loading && pagination && (
                    <Pagination
                        pagination={pagination}
                        onPageChange={page => setFilters(current => ({
                            ...current,
                            page
                        }))}
                    />
                )}
            </section>

            <FormDialog
                open={Boolean(quickAssignTicket)}
                title={quickAssignTicket ? `Assign ticket #${quickAssignTicket.ticket_number}` : 'Assign ticket'}
                onClose={closeQuickAssign}
                busy={quickAssignSaving}
            >
                <form className="management-form ticket-form" onSubmit={submitQuickAssign}>
                    <p className="ticket-panel-description">
                        Claim this shared-queue ticket for <strong>{user.teamName || 'your support team'}</strong> and assign it to yourself or an active member of your team.
                    </p>
                    <label className="management-field" htmlFor="quick-assign-select">
                        <span>Assign to</span>
                        <select
                            id="quick-assign-select"
                            value={quickAssigneeId}
                            onChange={event => setQuickAssigneeId(event.target.value)}
                            disabled={quickAssignLoading || quickAssignSaving}
                            required
                        >
                            <option value="">
                                {quickAssignLoading ? 'Loading eligible technicians…' : 'Select assignee'}
                            </option>
                            {quickAssignCandidates.map(candidate => (
                                <option key={candidate.id} value={candidate.id}>
                                    {candidate.name} ({getRoleLabel(candidate.role)})
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className="ticket-assignment-actions">
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={() => setQuickAssigneeId(user.id)}
                            disabled={quickAssignSaving}
                        >
                            Assign to myself ({user.name})
                        </button>
                    </div>
                    {quickAssignError && <p className="ticket-error" role="alert">{quickAssignError}</p>}
                    <div className="management-dialog-actions">
                        <button
                            type="button"
                            className="management-button secondary"
                            onClick={closeQuickAssign}
                            disabled={quickAssignSaving}
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className="management-button primary"
                            disabled={quickAssignSaving || quickAssignLoading}
                        >
                            {quickAssignSaving ? 'Assigning…' : 'Confirm assignment'}
                        </button>
                    </div>
                </form>
            </FormDialog>

            <FormDialog
                open={createOpen}
                title="Create support ticket"
                className="ticket-dialog"
                onClose={closeCreateDialog}
                busy={creating}
            >
                <TicketForm
                    busy={creating}
                    busyPhase={createPhase}
                    onCancel={() => {
                        setCreateOpen(false);
                    }}
                    onSubmit={submitCreate}
                    onRetryAttachments={retryCreatedTicketFiles}
                    onComplete={completeCreatedTicket}
                />
            </FormDialog>
        </div>
    );
}
