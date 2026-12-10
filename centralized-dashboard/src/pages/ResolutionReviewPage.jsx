import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, RefreshCw } from 'lucide-react';

import * as ticketsApi from '../api/tickets.js';
import ConfirmDialog from '../components/management/ConfirmDialog.jsx';
import DataTable from '../components/management/DataTable.jsx';
import FormDialog from '../components/management/FormDialog.jsx';
import Pagination from '../components/management/Pagination.jsx';
import TicketStatusBadge from '../components/tickets/TicketStatusBadge.jsx';
import { formatTicketDate, formatTicketError, isVersionConflict } from '../components/tickets/ticketUtils.js';
import { useAuth } from '../hooks/useAuth.js';
import { NOTIFICATIONS_CHANGED_EVENT } from '../api/notifications.js';
import '../styles/management.css';
import '../styles/tickets.css';
import '../styles/integrations.css';

export default function ResolutionReviewPage({ onOpenTicket }) {
    const { user } = useAuth();
    const [queue, setQueue] = useState('pending_review');
    const [page, setPage] = useState(1);
    const [tickets, setTickets] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [readOnly, setReadOnly] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    const [refresh, setRefresh] = useState(0);

    const [reviewTarget, setReviewTarget] = useState(null);
    const [decision, setDecision] = useState('approve');
    const [closeAfterApprove, setCloseAfterApprove] = useState(true);
    const [reason, setReason] = useState('');
    const [dialogError, setDialogError] = useState('');
    const [confirmClose, setConfirmClose] = useState(false);
    const [busy, setBusy] = useState(false);
    const pendingRef = useRef(false);

    useEffect(() => {
        const refreshQueue = () => setRefresh(value => value + 1);
        window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, refreshQueue);
        return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, refreshQueue);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');

        const fetchReviews = user.teamId
            ? ticketsApi.listTeamTickets(user.teamId, {
                queue,
                page,
                limit: 20,
                sortBy: 'updatedAt',
                sortOrder: 'desc'
            }, controller.signal)
            : ticketsApi.listTickets({
                queue,
                page,
                limit: 20,
                sortBy: 'updatedAt',
                sortOrder: 'desc'
            }, controller.signal);

        fetchReviews
            .then(response => {
                if (controller.signal.aborted) return;
                setTickets(response?.data?.tickets || []);
                setPagination(response?.data?.pagination || null);
                setReadOnly(response?.data?.access?.readOnly === true);
            })
            .catch(requestError => {
                if (requestError.name !== 'AbortError') {
                    setError(formatTicketError(requestError));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [queue, page, refresh]);

    useEffect(() => {
        const handleTicketsChanged = () => setRefresh(value => value + 1);
        window.addEventListener('niteops:tickets-changed', handleTicketsChanged);
        return () => window.removeEventListener('niteops:tickets-changed', handleTicketsChanged);
    }, []);

    function openReviewModal(ticket, initialDecision) {
        setReviewTarget(ticket);
        setDecision(initialDecision);
        setCloseAfterApprove(initialDecision === 'approve');
        setReason('');
        setDialogError('');
        setConfirmClose(false);
    }

    async function executeReview() {
        if (!reviewTarget || pendingRef.current) return;
        const trimmedReason = reason.trim();
        if (decision === 'rework' && (trimmedReason.length < 3 || trimmedReason.length > 1000)) {
            setDialogError('Rework reason is required (3–1,000 characters).');
            return;
        }
        if (trimmedReason && (trimmedReason.length < 3 || trimmedReason.length > 1000)) {
            setDialogError('Notes must contain 3–1,000 characters when provided.');
            return;
        }

        pendingRef.current = true;
        setBusy(true);
        setDialogError('');
        setSuccess('');
        try {
            await ticketsApi.reviewTicket(reviewTarget.id, {
                decision,
                close: decision === 'approve' ? closeAfterApprove : false,
                ...(trimmedReason ? { reason: trimmedReason } : {}),
                version: Number(reviewTarget.version)
            });

            window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
            setSuccess(
                decision === 'rework'
                    ? `Ticket #${reviewTarget.ticket_number} returned for rework.`
                    : closeAfterApprove
                        ? `Ticket #${reviewTarget.ticket_number} approved and permanently closed.`
                        : `Ticket #${reviewTarget.ticket_number} resolution approved.`
            );
            setConfirmClose(false);
            setReviewTarget(null);
        } catch (requestError) {
            setConfirmClose(false);
            if (isVersionConflict(requestError)) {
                setReviewTarget(null);
                setError('Ticket was modified concurrently. The queue has been refreshed.');
                setRefresh(v => v + 1);
            } else {
                setDialogError(formatTicketError(requestError));
            }
        } finally {
            pendingRef.current = false;
            setBusy(false);
        }
    }

    function submitReviewForm(event) {
        event.preventDefault();
        setDialogError('');
        const trimmedReason = reason.trim();
        if (decision === 'rework' && trimmedReason.length < 3) {
            setDialogError('Rework reason is required (3–1,000 characters).');
            return;
        }
        if (decision === 'approve' && closeAfterApprove) {
            setConfirmClose(true);
            return;
        }
        executeReview();
    }

    const columns = [
        {
            key: 'ticket_number',
            label: 'Ticket',
            render: row => <span className="ticket-number">#{row.ticket_number}</span>
        },
        {
            key: 'subject',
            label: 'Subject & Resolution',
            render: row => (
                <>
                    <strong>{row.subject}</strong>
                    {row.resolution && (
                        <small className="management-subline">
                            {row.resolution.length > 110 ? `${row.resolution.slice(0, 110)}...` : row.resolution}
                        </small>
                    )}
                </>
            )
        },
        { key: 'assignee_name', label: 'Submitted by', render: row => row.assignee_name || '—' },
        {
            key: 'status',
            label: 'Status',
            render: row => <TicketStatusBadge status={row.status} reviewStatus={row.review_status} />
        },
        {
            key: 'updated_at',
            label: 'Updated',
            render: row => formatTicketDate(row.updated_at)
        },
        {
            key: 'actions',
            label: 'Review',
            render: row => (
                <div className="management-row-actions">
                    {onOpenTicket && (
                        <button type="button" className="management-link-button" onClick={() => onOpenTicket(row.id)}>
                            Open
                        </button>
                    )}
                    {row.status === 'resolved' && !readOnly && (
                        <>
                            <button type="button" className="management-link-button" onClick={() => openReviewModal(row, 'approve')}>
                                Approve / Close
                            </button>
                            <button type="button" className="management-link-button" onClick={() => openReviewModal(row, 'rework')}>
                                Return for rework
                            </button>
                        </>
                    )}
                </div>
            )
        }
    ];

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow"><CheckCircle2 size={15} /> {user.teamName || 'Approval Queue'}</span>
                    <h1>Pending Approval &amp; Review</h1>
                    <p>Inspect completed resolutions from your support team, approve and finalize closure, or return work for rework.</p>
                </div>
                <button type="button" className="management-button secondary" onClick={() => setRefresh(v => v + 1)} disabled={loading}>
                    <RefreshCw size={16} /> Refresh
                </button>
            </div>

            {readOnly && (
                <p className="ticket-readonly-banner" role="status">
                    Organization license is read-only. Review and closure actions are disabled.
                </p>
            )}
            {success && <p className="management-success" role="status">{success}</p>}
            {error && (
                <div className="management-error" role="alert">
                    <span>{error}</span>
                    <button type="button" className="management-button secondary compact" onClick={() => setRefresh(v => v + 1)}>
                        Retry
                    </button>
                </div>
            )}

            <div className="integration-tabs" role="group" aria-label="Review queue filter" style={{ marginBottom: '12px' }}>
                {[
                    ['pending_review', 'Pending Approval'],
                    ['reopened', 'Reopened / Rework'],
                    ['closed', 'Closed']
                ].map(([value, label]) => (
                    <button
                        type="button"
                        key={value}
                        className={queue === value ? 'active' : ''}
                        aria-pressed={queue === value}
                        onClick={() => {
                            setQueue(value);
                            setPage(1);
                        }}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <section className="management-panel">
                <DataTable
                    columns={columns}
                    rows={tickets}
                    loading={loading}
                    emptyMessage="No tickets in this review queue."
                />
                <Pagination pagination={pagination} onPageChange={setPage} />
            </section>

            <FormDialog
                open={Boolean(reviewTarget)}
                title={
                    reviewTarget
                        ? `${decision === 'rework' ? 'Return for rework' : 'Review completed resolution'} — #${reviewTarget.ticket_number}`
                        : 'Review ticket'
                }
                onClose={() => !busy && setReviewTarget(null)}
                busy={busy}
            >
                {reviewTarget && (
                    <form className="management-form" onSubmit={submitReviewForm}>
                        <div className="management-muted" style={{ background: 'var(--niteops-surface-muted, #F8FAFC)', padding: '12px 14px', borderRadius: '8px', border: '1px solid var(--niteops-border, #C8D8E4)' }}>
                            <strong style={{ color: 'var(--niteops-text, #1F2937)' }}>Submitted resolution:</strong>
                            <p style={{ margin: '6px 0 0', color: 'var(--niteops-text, #1F2937)' }}>{reviewTarget.resolution || 'No resolution text provided.'}</p>
                        </div>
                        <label className="management-field">
                            <span>Review decision</span>
                            <select
                                value={decision}
                                onChange={event => {
                                    const next = event.target.value;
                                    setDecision(next);
                                    if (next === 'rework') setCloseAfterApprove(false);
                                }}
                            >
                                <option value="approve">Approve completed work</option>
                                <option value="rework">Return for rework</option>
                            </select>
                        </label>
                        {decision === 'approve' && (
                            <label className="management-checkbox">
                                <input
                                    type="checkbox"
                                    checked={closeAfterApprove}
                                    onChange={event => setCloseAfterApprove(event.target.checked)}
                                />
                                <span>Perform final ticket closure immediately (terminal)</span>
                            </label>
                        )}
                        <label className="management-field">
                            <span>{decision === 'rework' ? 'Rework reason (required)' : 'Review notes (optional)'}</span>
                            <textarea
                                rows={4}
                                value={reason}
                                onChange={event => setReason(event.target.value)}
                                minLength={decision === 'rework' ? 3 : undefined}
                                maxLength={1000}
                                required={decision === 'rework'}
                                placeholder={decision === 'rework' ? 'Describe what must be corrected before closure.' : 'Optional approval remarks'}
                            />
                        </label>
                        {dialogError && <p className="management-error" role="alert">{dialogError}</p>}
                        <div className="management-dialog-actions">
                            <button type="button" className="management-button secondary" onClick={() => setReviewTarget(null)} disabled={busy}>
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className={`management-button ${decision === 'approve' && closeAfterApprove ? 'danger' : 'primary'}`}
                                disabled={busy}
                            >
                                {busy
                                    ? 'Saving...'
                                    : decision === 'rework'
                                        ? 'Return for rework'
                                        : closeAfterApprove
                                            ? 'Approve & Close ticket'
                                            : 'Approve resolution'}
                            </button>
                        </div>
                    </form>
                )}
            </FormDialog>

            <ConfirmDialog
                open={confirmClose}
                title="Perform final ticket closure?"
                message={`Closing ticket #${reviewTarget?.ticket_number || ''} is permanent and cannot be reopened afterward. Confirm final closure?`}
                confirmLabel="Approve and Close Ticket"
                danger
                busy={busy}
                onCancel={() => setConfirmClose(false)}
                onConfirm={executeReview}
            />
        </section>
    );
}
