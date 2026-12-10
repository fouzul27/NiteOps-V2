import React, { useEffect, useRef, useState } from 'react';
import {
    assignTicket,
    closeTicket,
    reopenTicket,
    resolveTicket,
    reviewTicket,
    updateTicket,
    updateTicketStatus
} from '../../api/tickets.js';
import { getAssignmentCandidates } from '../../api/teams.js';
import { NOTIFICATIONS_CHANGED_EVENT } from '../../api/notifications.js';
import ConfirmDialog from '../management/ConfirmDialog.jsx';
import FormDialog from '../management/FormDialog.jsx';
import { getRoleLabel } from '../../config/roles.js';
import {
    formatTicketError,
    isVersionConflict
} from './ticketUtils.js';

const activeStatuses = [
    'new',
    'assigned',
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'reopened'
];

const VALID_NEXT_STATUS_OPTIONS = Object.freeze({
    assigned: ['in_progress'],
    reopened: ['in_progress'],
    in_progress: ['waiting_client', 'waiting_internal', 'resolved'],
    resolving: ['resolved', 'in_progress', 'waiting_client', 'waiting_internal'],
    waiting_client: ['in_progress', 'resolved'],
    waiting_internal: ['in_progress', 'resolved']
});

const STATUS_OPTION_LABELS = Object.freeze({
    in_progress: 'In Progress',
    waiting_client: 'Pending User',
    waiting_internal: 'Waiting Internal',
    resolved: 'Pending Approval (Submit Resolution)'
});

const terminalStatuses = ['resolved', 'closed'];

export default function TicketActions({
    ticket,
    user,
    readOnly,
    busy: workspaceBusy = false,
    onMutation
}) {
    const [dialog, setDialog] = useState('');
    const [targetStatus, setTargetStatus] = useState('');
    const [form, setForm] = useState({});
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const [dialogError, setDialogError] = useState('');
    const [notice, setNotice] = useState('');
    const [candidates, setCandidates] = useState([]);
    const [candidatesLoading, setCandidatesLoading] = useState(false);
    const [candidatesError, setCandidatesError] = useState('');
    const [confirmClosure, setConfirmClosure] = useState(null);
    const [progressStatus, setProgressStatus] = useState('');
    const [publicRemark, setPublicRemark] = useState('');
    const [internalNote, setInternalNote] = useState('');
    const [resolutionDetails, setResolutionDetails] = useState('');
    const [progressError, setProgressError] = useState('');
    const previousVersion = useRef(ticket.version);

    const isAdministrator = user.role === 'administrator';
    const isTeamMember = user.role === 'team_member';
    const isClient = user.role === 'client';
    const isUnassigned = !ticket.team_id && !ticket.assigned_to;
    const isOwningTeamLead = isAdministrator && Boolean(ticket.team_id && ticket.team_id === user.teamId);
    const isOtherTeamLead = isAdministrator && Boolean(ticket.team_id && ticket.team_id !== user.teamId);
    const isOwnClientTicket = !isClient ||
        ticket.created_by === user.id;
    // A team member only ever sees tickets assigned to them; the API
    // enforces this as well.
    const isOwnMemberTicket = !isTeamMember ||
        ticket.assigned_to === user.id;
    const canWrite = !readOnly &&
        !workspaceBusy &&
        isOwnClientTicket &&
        isOwnMemberTicket &&
        (isOwningTeamLead || isClient || isTeamMember);
    const canClaimShared = !readOnly &&
        !workspaceBusy &&
        isAdministrator &&
        isUnassigned;
    const isActive = activeStatuses.includes(ticket.status);
    const canManageActive = canWrite && isActive;

    useEffect(() => {
        if (previousVersion.current !== ticket.version && dialog) {
            setDialog('');
            setForm({});
            setConfirmClosure(null);
            setDialogError('Ticket details changed. Review the latest data before starting another action.');
        }
        previousVersion.current = ticket.version;
    }, [ticket.version, dialog]);

    useEffect(() => {
        if (dialog !== 'assign' || !isAdministrator) return undefined;
        const targetTeamId = user.teamId || ticket.team_id;
        if (!targetTeamId) return undefined;

        const controller = new AbortController();
        setCandidatesLoading(true);
        setCandidatesError('');

        getAssignmentCandidates(targetTeamId, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    setCandidates(response?.data?.candidates || []);
                }
            })
            .catch(requestError => {
                if (requestError.name !== 'AbortError') {
                    setCandidates([]);
                    setCandidatesError(formatTicketError(requestError));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setCandidatesLoading(false);
            });

        return () => controller.abort();
    }, [dialog, isAdministrator, ticket.team_id, user.teamId]);

    function openDialog(kind, nextStatus = '', extra = {}) {
        setNotice('');
        setDialogError('');
        setConfirmClosure(null);
        setTargetStatus(nextStatus);
        if (kind === 'assign') {
            setForm({ assigneeId: ticket.assigned_to || user.id });
        } else if (kind === 'review') {
            setForm({
                decision: extra.decision || 'approve',
                close: Boolean(extra.close),
                reason: ''
            });
        } else {
            setForm(kind === 'edit'
                ? {
                    subject: ticket.subject || '',
                    description: ticket.description || '',
                    category: ticket.category || '',
                    priority: ticket.priority || 'medium',
                    impact: ticket.impact || 'medium'
                }
                : { reason: '', resolution: '' });
        }
        setDialog(kind);
    }

    function closeDialog() {
        if (busyRef.current) return;
        setDialog('');
        setForm({});
        setConfirmClosure(null);
        setDialogError('');
    }

    function updateForm(key, value) {
        setForm(current => ({ ...current, [key]: value }));
    }

    async function executeRequest(request) {
        busyRef.current = true;
        setBusy(true);
        try {
            await request;
            setConfirmClosure(null);
            setDialog('');
            setForm({});
            setNotice('Ticket updated successfully.');
            window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
            window.dispatchEvent(new Event('niteops:tickets-changed'));
            onMutation();
        } catch (error) {
            setConfirmClosure(null);
            const message = formatTicketError(error);
            if (isVersionConflict(error)) {
                setDialog('');
                setForm({});
                setNotice(`${message} The latest ticket has been reloaded; review it before making another change.`);
                onMutation();
            } else {
                setDialogError(message);
            }
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }

    async function submit(event) {
        event.preventDefault();
        if (busyRef.current || workspaceBusy) return;

        setDialogError('');
        setNotice('');
        if ((dialog === 'close' || dialog === 'review') && !isAdministrator) {
            setDialogError('Only the Service Desk Admin can review or perform final ticket closure.');
            return;
        }
        const version = Number(ticket.version);
        let request;

        if (dialog === 'assign') {
            if (!form.assigneeId) {
                setDialogError('Select a team member or yourself to assign this ticket.');
                return;
            }
            request = assignTicket(ticket.id, {
                assigneeId: form.assigneeId,
                version
            });
        } else if (dialog === 'edit') {
            const subject = form.subject.trim();
            const description = form.description.trim();
            const category = form.category.trim();
            if (subject.length < 3 || subject.length > 250) {
                setDialogError('Subject must contain 3–250 characters.');
                return;
            }
            if (description.length < 10 || description.length > 20000) {
                setDialogError('Description must contain 10–20,000 characters.');
                return;
            }
            if (category.length > 100) {
                setDialogError('Category must not exceed 100 characters.');
                return;
            }
            request = updateTicket(ticket.id, {
                subject,
                description,
                category: category || null,
                priority: form.priority,
                impact: form.impact,
                version
            });
        } else if (dialog === 'status') {
            const reason = form.reason?.trim();
            if (reason && (reason.length < 3 || reason.length > 1000)) {
                setDialogError('Reason must contain 3–1,000 characters when provided.');
                return;
            }
            request = updateTicketStatus(ticket.id, {
                status: targetStatus,
                version,
                ...(reason ? { reason } : {})
            });
        } else if (dialog === 'resolve') {
            const resolution = form.resolution?.trim() || '';
            if (resolution.length < 3 || resolution.length > 10000) {
                setDialogError('Resolution details must contain 3–10,000 characters.');
                return;
            }
            request = resolveTicket(ticket.id, { resolution, version });
        } else if (dialog === 'review') {
            const decision = form.decision === 'rework' ? 'rework' : 'approve';
            const reason = form.reason?.trim() || '';
            const close = decision === 'approve' ? Boolean(form.close) : false;
            if (decision === 'rework' && (reason.length < 3 || reason.length > 1000)) {
                setDialogError('Rework reason is required (3–1,000 characters).');
                return;
            }
            if (reason && (reason.length < 3 || reason.length > 1000)) {
                setDialogError('Notes must contain 3–1,000 characters when provided.');
                return;
            }
            const payload = {
                decision,
                close,
                version,
                ...(reason ? { reason } : {})
            };
            if (close) {
                setConfirmClosure({ kind: 'review', payload });
                return;
            }
            request = reviewTicket(ticket.id, payload);
        } else if (dialog === 'reopen') {
            const reason = form.reason?.trim() || '';
            if (reason.length < 3 || reason.length > 1000) {
                setDialogError('Reopen reason must contain 3–1,000 characters.');
                return;
            }
            request = reopenTicket(ticket.id, { reason, version });
        } else if (dialog === 'close') {
            const reason = form.reason?.trim();
            if (reason && (reason.length < 3 || reason.length > 1000)) {
                setDialogError('Close reason must contain 3–1,000 characters when provided.');
                return;
            }
            const payload = {
                version,
                ...(reason ? { reason } : {})
            };
            setConfirmClosure({ kind: 'close', payload });
            return;
        } else {
            return;
        }

        await executeRequest(request);
    }

    const canAssign = isAdministrator && !isOtherTeamLead && isActive && (canManageActive || canClaimShared);
    const canEdit = isOwningTeamLead && canManageActive;
    const hasAssignment = Boolean(ticket.assigned_to);
    // Both owning Team Lead and assigned Team Member drive progress, waiting
    // states, and resolution submission. Review and final closure stay with the owning Team Lead.
    const staffActor = isOwningTeamLead || isTeamMember;
    const validProgressStatuses = staffActor && canManageActive && hasAssignment
        ? (VALID_NEXT_STATUS_OPTIONS[ticket.status] || [])
        : [];
    const showProgressPanel = validProgressStatuses.length > 0;
    const showReview = canWrite &&
        isOwningTeamLead &&
        ticket.status === 'resolved';
    const showReopen = canWrite &&
        (isOwningTeamLead || isClient) &&
        ticket.status === 'resolved';
    const showClose = canWrite &&
        isOwningTeamLead &&
        ticket.status === 'resolved';

    useEffect(() => {
        if (validProgressStatuses.length === 0) {
            setProgressStatus('');
            return;
        }
        setProgressStatus(current => (
            validProgressStatuses.includes(current)
                ? current
                : validProgressStatuses[0]
        ));
        setProgressError('');
    }, [ticket.status, ticket.version, showProgressPanel]);

    async function submitProgressUpdate(event) {
        event.preventDefault();
        if (busyRef.current || workspaceBusy || !showProgressPanel) return;

        setProgressError('');
        setNotice('');

        if (!validProgressStatuses.includes(progressStatus)) {
            setProgressError('Select a valid next status.');
            return;
        }

        const version = Number(ticket.version);
        const trimmedInternal = internalNote.trim();
        if (trimmedInternal && (trimmedInternal.length < 3 || trimmedInternal.length > 10000)) {
            setProgressError('Internal note must contain 3–10,000 characters when provided.');
            return;
        }

        let request;
        if (progressStatus === 'resolved') {
            const trimmedResolution = resolutionDetails.trim();
            if (trimmedResolution.length < 3 || trimmedResolution.length > 10000) {
                setProgressError('Resolution details are required (3–10,000 characters).');
                return;
            }
            const trimmedPublic = publicRemark.trim();
            if (trimmedPublic && (trimmedPublic.length < 3 || trimmedPublic.length > 1000)) {
                setProgressError('Public progress remark must contain 3–1,000 characters when provided.');
                return;
            }
            request = resolveTicket(ticket.id, {
                resolution: trimmedResolution,
                ...(trimmedPublic ? { publicRemark: trimmedPublic } : {}),
                ...(trimmedInternal ? { internalNote: trimmedInternal } : {}),
                version
            });
        } else {
            const trimmedPublic = publicRemark.trim();
            if (trimmedPublic && (trimmedPublic.length < 3 || trimmedPublic.length > 1000)) {
                setProgressError('Public progress remark must contain 3–1,000 characters when provided.');
                return;
            }
            request = updateTicketStatus(ticket.id, {
                status: progressStatus,
                ...(trimmedPublic ? { publicRemark: trimmedPublic } : {}),
                ...(trimmedInternal ? { internalNote: trimmedInternal } : {}),
                version
            });
        }

        busyRef.current = true;
        setBusy(true);
        try {
            await request;
            setPublicRemark('');
            setInternalNote('');
            setResolutionDetails('');
            setNotice(
                progressStatus === 'resolved'
                    ? 'Resolution submitted and moved to Pending Approval.'
                    : 'Ticket progress updated.'
            );
            window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
            window.dispatchEvent(new Event('niteops:tickets-changed'));
            onMutation();
        } catch (error) {
            const message = formatTicketError(error);
            if (isVersionConflict(error)) {
                setNotice(`${message} The latest ticket has been reloaded; review it before updating progress again.`);
                onMutation();
            } else {
                setProgressError(message);
            }
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }

    const showNoAssignmentHint = !readOnly && isAdministrator && !isOtherTeamLead && isActive && !hasAssignment;
    const showClosedHint = terminalStatuses.includes(ticket.status) && ticket.status === 'closed';
    const hasActionCardContent = Boolean(
        canAssign ||
        canEdit ||
        showReview ||
        showReopen ||
        showClose ||
        isOtherTeamLead ||
        readOnly ||
        workspaceBusy ||
        notice ||
        showNoAssignmentHint ||
        showClosedHint
    );

    return (
        <>
            {showProgressPanel && (
                <section className="ticket-panel" aria-labelledby="ticket-update-progress-heading">
                    <div className="ticket-section-heading">
                        <div>
                            <h2 id="ticket-update-progress-heading">Update progress</h2>
                            <p className="ticket-panel-description">
                                Move this ticket to a permitted next stage and record optional public or staff-only remarks.
                            </p>
                        </div>
                    </div>
                    <form className="management-form ticket-progress-form" onSubmit={submitProgressUpdate}>
                        <label className="management-field" htmlFor="ticket-progress-status">
                            <span>Next status</span>
                            <select
                                id="ticket-progress-status"
                                value={progressStatus}
                                onChange={event => {
                                    setProgressStatus(event.target.value);
                                    setProgressError('');
                                }}
                                disabled={busy || workspaceBusy}
                                required
                            >
                                {validProgressStatuses.map(statusOption => (
                                    <option key={statusOption} value={statusOption}>
                                        {STATUS_OPTION_LABELS[statusOption] || statusOption}
                                    </option>
                                ))}
                            </select>
                        </label>

                        {progressStatus === 'resolved' && (
                            <label className="management-field" htmlFor="ticket-progress-resolution">
                                <span>Resolution details <small>(required — visible to Client)</small></span>
                                <textarea
                                    id="ticket-progress-resolution"
                                    value={resolutionDetails}
                                    onChange={event => setResolutionDetails(event.target.value)}
                                    minLength={3}
                                    maxLength={10000}
                                    rows={4}
                                    placeholder="Describe the fix applied and verification completed…"
                                    disabled={busy || workspaceBusy}
                                    required
                                />
                            </label>
                        )}

                        <label className="management-field" htmlFor="ticket-progress-public-remark">
                            <span>Public progress remark <small>(optional — visible to Client)</small></span>
                            <textarea
                                id="ticket-progress-public-remark"
                                value={publicRemark}
                                onChange={event => setPublicRemark(event.target.value)}
                                maxLength={1000}
                                rows={3}
                                placeholder="Share status context visible on the Client tracker and timeline…"
                                disabled={busy || workspaceBusy}
                            />
                        </label>

                        <label className="management-field" htmlFor="ticket-progress-internal-note">
                            <span>Internal note <small>(optional — staff only, hidden from Client)</small></span>
                            <textarea
                                id="ticket-progress-internal-note"
                                value={internalNote}
                                onChange={event => setInternalNote(event.target.value)}
                                maxLength={10000}
                                rows={2}
                                placeholder="Operational notes restricted to assigned Technician and owning Service Desk Admin…"
                                disabled={busy || workspaceBusy}
                            />
                        </label>

                        {progressError && <p className="ticket-error" role="alert">{progressError}</p>}

                        <button
                            type="submit"
                            className="management-button primary ticket-progress-submit"
                            disabled={busy || workspaceBusy || !progressStatus}
                        >
                            {busy
                                ? progressStatus === 'resolved' ? 'Submitting resolution…' : 'Updating…'
                                : progressStatus === 'resolved' ? 'Mark as Resolved' : 'Update Progress'}
                        </button>
                    </form>
                </section>
            )}

            {hasActionCardContent && (
            <section className="ticket-panel" aria-labelledby="ticket-actions-heading">
                <div className="ticket-section-heading">
                    <div>
                        <h2 id="ticket-actions-heading">Ticket actions</h2>
                        {isOtherTeamLead && (
                            <p className="ticket-panel-description">
                                Owned by {ticket.team_name || 'another team'}. Actions are disabled in shared read-only view.
                            </p>
                        )}
                        {readOnly && (
                            <p className="ticket-panel-description">
                                This organization is read-only while its license is expired.
                            </p>
                        )}
                        {workspaceBusy && !readOnly && (
                            <p className="ticket-panel-description">
                                Ticket details are refreshing; actions are temporarily disabled.
                            </p>
                        )}
                    </div>
                </div>

                {notice && <p className="ticket-success" role="status">{notice}</p>}

                <div className="ticket-actions-toolbar">
                    {canAssign && (
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={() => openDialog('assign')}
                        >
                            {hasAssignment ? 'Reassign' : 'Assign ticket'}
                        </button>
                    )}
                    {canEdit && (
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={() => openDialog('edit')}
                        >
                            Edit ticket
                        </button>
                    )}
                    {showReview && (
                        <>
                            <button
                                type="button"
                                className="management-button primary compact"
                                onClick={() => openDialog('review', '', { decision: 'approve', close: false })}
                                disabled={!canWrite}
                            >
                                Review Resolution
                            </button>
                            <button
                                type="button"
                                className="management-button secondary compact"
                                onClick={() => openDialog('review', '', { decision: 'rework', close: false })}
                                disabled={!canWrite}
                            >
                                Return for Rework
                            </button>
                        </>
                    )}
                    {showReopen && (
                        <button
                            type="button"
                            className="management-button secondary compact"
                            onClick={() => openDialog('reopen')}
                            disabled={!canWrite}
                        >
                            Reopen Ticket
                        </button>
                    )}
                    {showClose && (
                        <button
                            type="button"
                            className="management-button danger compact"
                            onClick={() => openDialog('close')}
                            disabled={!canWrite}
                        >
                            Approve and Close Ticket
                        </button>
                    )}
                    {!readOnly && isAdministrator && !isOtherTeamLead && isActive && !hasAssignment && (
                        <p className="ticket-inline-hint">
                            Assign this shared-queue ticket to yourself or an eligible active Technician in {user.teamName || 'your support team'} to establish ownership and begin work.
                        </p>
                    )}
                    {terminalStatuses.includes(ticket.status) && ticket.status === 'closed' && (
                        <p className="ticket-inline-hint">Closed tickets are terminal and cannot be changed.</p>
                    )}
                </div>
            </section>
            )}

            <FormDialog
                open={Boolean(dialog)}
                title={dialogTitle(dialog, targetStatus)}
                onClose={closeDialog}
                busy={busy}
            >
                <form className="management-form ticket-form" onSubmit={submit}>
                    {dialog === 'assign' && (
                        <>
                            <label className="management-field" htmlFor="ticket-assignee-select">
                                <span>Assign within {user.teamName || ticket.team_name || 'your support team'}</span>
                                <select
                                    id="ticket-assignee-select"
                                    value={form.assigneeId || ''}
                                    onChange={event => updateForm('assigneeId', event.target.value)}
                                    disabled={candidatesLoading || workspaceBusy}
                                    required
                                >
                                    <option value="">
                                        {candidatesLoading ? 'Loading eligible team accounts…' : 'Select assignee'}
                                    </option>
                                    {candidates.map(candidate => (
                                        <option key={candidate.id} value={candidate.id}>
                                            {candidate.name} ({getRoleLabel(candidate.role)})
                                        </option>
                                    ))}
                                </select>
                            </label>
                            {isAdministrator && (
                                <div className="ticket-assignment-actions">
                                    <button
                                        type="button"
                                        className="management-button secondary compact"
                                        onClick={() => updateForm('assigneeId', user.id)}
                                        disabled={workspaceBusy}
                                    >
                                        Select myself ({user.name})
                                    </button>
                                </div>
                            )}
                            {candidatesError && (
                                <p className="ticket-error" role="alert">{candidatesError}</p>
                            )}
                        </>
                    )}
                    {dialog === 'review' && (
                        <>
                            <label className="management-field" htmlFor="ticket-review-decision">
                                <span>Review decision</span>
                                <select
                                    id="ticket-review-decision"
                                    value={form.decision || 'approve'}
                                    onChange={event => {
                                        const nextDecision = event.target.value;
                                        setForm(current => ({
                                            ...current,
                                            decision: nextDecision,
                                            close: nextDecision === 'approve' ? current.close : false
                                        }));
                                    }}
                                >
                                    <option value="approve">Approve completed resolution</option>
                                    <option value="rework">Return for rework</option>
                                </select>
                            </label>
                            {form.decision !== 'rework' && (
                                <label className="management-checkbox">
                                    <input
                                        type="checkbox"
                                        checked={Boolean(form.close)}
                                        onChange={event => updateForm('close', event.target.checked)}
                                    />
                                    <span>Perform final ticket closure immediately (terminal)</span>
                                </label>
                            )}
                            <label className="management-field" htmlFor="ticket-review-reason">
                                <span>{form.decision === 'rework' ? 'Rework reason (required)' : 'Review notes (optional)'}</span>
                                <textarea
                                    id="ticket-review-reason"
                                    value={form.reason || ''}
                                    onChange={event => updateForm('reason', event.target.value)}
                                    minLength={form.decision === 'rework' ? 3 : undefined}
                                    maxLength={1000}
                                    rows={4}
                                    required={form.decision === 'rework'}
                                />
                            </label>
                        </>
                    )}
                    {dialog === 'edit' && <EditFields form={form} onChange={updateForm} />}
                    {dialog === 'status' && (
                        <label className="management-field" htmlFor="ticket-transition-reason">
                            <span>Reason <small>(optional)</small></span>
                            <textarea
                                id="ticket-transition-reason"
                                value={form.reason || ''}
                                onChange={event => updateForm('reason', event.target.value)}
                                maxLength={1000}
                                rows={4}
                            />
                        </label>
                    )}
                    {dialog === 'resolve' && (
                        <label className="management-field" htmlFor="ticket-resolution">
                            <span>Resolution details</span>
                            <textarea
                                id="ticket-resolution"
                                value={form.resolution || ''}
                                onChange={event => updateForm('resolution', event.target.value)}
                                minLength={3}
                                maxLength={10000}
                                rows={6}
                                required
                            />
                        </label>
                    )}
                    {(dialog === 'reopen' || dialog === 'close') && (
                        <label className="management-field" htmlFor="ticket-action-reason">
                            <span>Reason{dialog === 'close' ? ' (optional)' : ''}</span>
                            <textarea
                                id="ticket-action-reason"
                                value={form.reason || ''}
                                onChange={event => updateForm('reason', event.target.value)}
                                minLength={dialog === 'reopen' ? 3 : undefined}
                                maxLength={1000}
                                rows={4}
                                required={dialog === 'reopen'}
                            />
                        </label>
                    )}
                    {dialogError && <p className="ticket-error" role="alert">{dialogError}</p>}
                    <div className="management-dialog-actions">
                        <button
                            type="button"
                            className="management-button secondary"
                            onClick={closeDialog}
                            disabled={busy}
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            className={`management-button ${
                                dialog === 'close' ||
                                (dialog === 'review' && form?.decision === 'approve' && form?.close)
                                    ? 'danger'
                                    : 'primary'
                            }`}
                            disabled={busy || workspaceBusy || (
                                dialog === 'assign' && !form.assigneeId
                            )}
                        >
                            {busy ? 'Saving…' : dialogSubmitLabel(dialog, targetStatus, form)}
                        </button>
                    </div>
                </form>
            </FormDialog>

            <ConfirmDialog
                open={Boolean(confirmClosure)}
                title="Perform final ticket closure?"
                message={`Closing ticket #${ticket.ticket_number} is terminal and cannot be reopened. Confirm final closure?`}
                confirmLabel="Approve and Close Ticket"
                danger
                busy={busy}
                onCancel={() => setConfirmClosure(null)}
                onConfirm={() => {
                    const req = confirmClosure?.kind === 'review'
                        ? reviewTicket(ticket.id, confirmClosure.payload)
                        : closeTicket(ticket.id, confirmClosure.payload);
                    executeRequest(req);
                }}
            />
        </>
    );
}

function EditFields({ form, onChange }) {
    return (
        <>
            <label className="management-field" htmlFor="ticket-edit-subject">
                <span>Subject</span>
                <input
                    id="ticket-edit-subject"
                    value={form.subject || ''}
                    onChange={event => onChange('subject', event.target.value)}
                    minLength={3}
                    maxLength={250}
                    required
                />
            </label>
            <label className="management-field" htmlFor="ticket-edit-description">
                <span>Description</span>
                <textarea
                    id="ticket-edit-description"
                    value={form.description || ''}
                    onChange={event => onChange('description', event.target.value)}
                    minLength={10}
                    maxLength={20000}
                    rows={6}
                    required
                />
            </label>
            <div className="ticket-form-grid">
                <label className="management-field" htmlFor="ticket-edit-category">
                    <span>Category <small>(optional)</small></span>
                    <input
                        id="ticket-edit-category"
                        value={form.category || ''}
                        onChange={event => onChange('category', event.target.value)}
                        maxLength={100}
                    />
                </label>
                <label className="management-field" htmlFor="ticket-edit-priority">
                    <span>Priority</span>
                    <select
                        id="ticket-edit-priority"
                        value={form.priority || 'medium'}
                        onChange={event => onChange('priority', event.target.value)}
                    >
                        {['low', 'medium', 'high', 'critical'].map(value => (
                            <option key={value} value={value}>{value}</option>
                        ))}
                    </select>
                </label>
                <label className="management-field" htmlFor="ticket-edit-impact">
                    <span>Impact</span>
                    <select
                        id="ticket-edit-impact"
                        value={form.impact || 'medium'}
                        onChange={event => onChange('impact', event.target.value)}
                    >
                        {['low', 'medium', 'high'].map(value => (
                            <option key={value} value={value}>{value}</option>
                        ))}
                    </select>
                </label>
            </div>
        </>
    );
}

function dialogTitle(dialog, status) {
    if (dialog === 'assign') return 'Assign ticket';
    if (dialog === 'edit') return 'Edit ticket';
    if (dialog === 'resolve') return 'Complete ticket';
    if (dialog === 'review') return 'Review completed work';
    if (dialog === 'reopen') return 'Reopen ticket';
    if (dialog === 'close') return 'Close ticket';
    if (dialog === 'status') {
        return status === 'in_progress'
            ? 'Update ticket progress'
            : status === 'waiting_client'
                ? 'Mark as Pending User'
                : 'Mark as Waiting Internal';
    }
    return 'Ticket action';
}

function dialogSubmitLabel(dialog, status, form) {
    if (dialog === 'assign') return 'Assign Ticket';
    if (dialog === 'edit') return 'Save Changes';
    if (dialog === 'resolve') return 'Mark as Resolved';
    if (dialog === 'review') {
        if (form?.decision === 'rework') return 'Return for Rework';
        return form?.close ? 'Approve and Close Ticket' : 'Approve Resolution';
    }
    if (dialog === 'reopen') return 'Reopen Ticket';
    if (dialog === 'close') return 'Approve and Close Ticket';
    if (dialog === 'status') {
        return status === 'in_progress' ? 'Update Progress' : 'Update Status';
    }
    return 'Confirm';
}
