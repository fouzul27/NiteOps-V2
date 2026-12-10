import React, { useEffect, useRef, useState } from 'react';
import Pagination from '../management/Pagination.jsx';
import {
    createInternalNote,
    createPublicReply,
    listMessages
} from '../../api/tickets.js';
import {
    formatTicketDate,
    formatTicketError,
    formatRoleLabel
} from './ticketUtils.js';

const pageSize = 20;
const writableStatuses = [
    'new',
    'assigned',
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'reopened'
];

export default function TicketConversation({
    ticket,
    user,
    readOnly,
    busy: workspaceBusy = false,
    refreshKey,
    onMutation
}) {
    const [page, setPage] = useState(1);
    const [messages, setMessages] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [message, setMessage] = useState('');
    const [visibility, setVisibility] = useState('public');
    const [submitting, setSubmitting] = useState(false);
    const submittingRef = useRef(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setLoadError('');

        listMessages(
            ticket.id,
            { page, limit: pageSize, sortOrder: 'asc' },
            controller.signal
        ).then(response => {
            const data = response?.data;
            if (!Array.isArray(data?.messages) || !data.pagination) {
                throw new Error('The conversation service returned an invalid response.');
            }
            const rows = data.messages;
            const restrictToPublic = user.role === 'client' ||
                (user.role === 'administrator' && (!ticket.team_id || ticket.team_id !== user.teamId));
            setMessages(restrictToPublic
                ? rows.filter(item => item.visibility === 'public')
                : rows);
            setPagination(data?.pagination || null);
        }).catch(requestError => {
            if (requestError.name !== 'AbortError') {
                setLoadError(formatTicketError(requestError));
            }
        }).finally(() => {
            if (!controller.signal.aborted) setLoading(false);
        });

        return () => controller.abort();
    }, [ticket.id, ticket.team_id, page, refreshKey, user.role, user.teamId]);

    const isAdministrator = user.role === 'administrator';
    const isOwningTeamLead = isAdministrator && Boolean(ticket.team_id && ticket.team_id === user.teamId);
    const isTeamMember = user.role === 'team_member';
    const isClient = user.role === 'client';
    const ownsClientTicket = !isClient ||
        ticket.created_by === user.id;
    const ownsMemberTicket = !isTeamMember ||
        ticket.assigned_to === user.id;
    const canCompose = !readOnly &&
        ownsClientTicket &&
        ownsMemberTicket &&
        (isOwningTeamLead || isTeamMember || isClient) &&
        writableStatuses.includes(ticket.status);
    const canSubmit = canCompose && !workspaceBusy;
    // Owning Team Leads and assigned Team Members can discuss privately as well as
    // reply to the client.
    const canUseInternalNotes = isOwningTeamLead || isTeamMember;

    async function submit(event) {
        event.preventDefault();
        if (submittingRef.current) return;
        const content = message.trim();
        if (!content || content.length > 10000) {
            setError('Message must contain 1–10,000 characters.');
            return;
        }

        submittingRef.current = true;
        setSubmitting(true);
        setError('');
        setNotice('');
        try {
            let response;
            if (visibility === 'internal' && canUseInternalNotes) {
                response = await createInternalNote(ticket.id, content);
            } else {
                response = await createPublicReply(ticket.id, content);
            }
            setMessage('');
            onMutation();
            if (!response?.data?.message?.id) {
                setError('The message was submitted, but the service returned an invalid response. Ticket details have been refreshed.');
                return;
            }
            setNotice(visibility === 'internal'
                ? 'Internal note added.'
                : 'Reply sent.');
        } catch (requestError) {
            setError(formatTicketError(requestError));
        } finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    }

    return (
        <section className="ticket-panel" aria-labelledby="ticket-conversation-heading">
            <div className="ticket-section-heading">
                <div>
                    <h2 id="ticket-conversation-heading">Conversation</h2>
                    <p className="ticket-panel-description">
                        Messages are shown in chronological order.
                    </p>
                </div>
            </div>
            {loadError && <p className="ticket-error" role="alert">{loadError}</p>}
            {loading ? (
                <div className="niteops-skeleton-group" role="status" aria-label="Loading conversation" style={{ marginTop: '14px' }}>
                    <span className="niteops-skeleton h-md w-70" />
                    <span className="niteops-skeleton h-md w-90" />
                </div>
            ) : messages.length === 0 ? (
                <p className="ticket-empty">No conversation messages yet.</p>
            ) : (
                <ol className="ticket-conversation-list">
                    {messages.map(item => (
                        <li
                            className={`ticket-message-card ${item.visibility === 'internal' ? 'internal' : ''}`}
                            key={item.id}
                        >
                            <div className="ticket-message-heading">
                                <strong>{item.author_name || 'User'}</strong>
                                <span>{formatRoleLabel(item.author_role)}</span>
                                <time dateTime={item.created_at}>
                                    {formatTicketDate(item.created_at)}
                                </time>
                                {item.visibility === 'internal' && (
                                    <span className="ticket-visibility-label">Internal note</span>
                                )}
                                {item.visibility === 'public' && (
                                    <span className="ticket-visibility-label">Public reply</span>
                                )}
                            </div>
                            <p className="ticket-message-text">{item.message}</p>
                        </li>
                    ))}
                </ol>
            )}
            {!loading && pagination && pagination.totalPages > 1 && (
                <Pagination
                    pagination={pagination}
                    onPageChange={setPage}
                />
            )}
            {canCompose && (
                <form className="ticket-message-form" onSubmit={submit}>
                    {canUseInternalNotes && (
                        <label className="management-field" htmlFor="ticket-message-visibility">
                            <span>Message type</span>
                            <select
                                id="ticket-message-visibility"
                                value={visibility}
                                onChange={event => setVisibility(event.target.value)}
                                disabled={submitting || workspaceBusy}
                            >
                                <option value="public">Public reply</option>
                                <option value="internal">Internal note</option>
                            </select>
                        </label>
                    )}
                    {visibility === 'internal' && canUseInternalNotes && (
                        <p className="ticket-internal-notice">
                            Internal notes are visible to staff only.
                        </p>
                    )}
                    <label className="management-field" htmlFor="ticket-message-content">
                        <span>{visibility === 'internal' ? 'Internal note' : 'Reply'}</span>
                        <textarea
                            id="ticket-message-content"
                            value={message}
                            onChange={event => setMessage(event.target.value)}
                            minLength={1}
                            maxLength={10000}
                            rows={5}
                            required
                            disabled={submitting || workspaceBusy}
                        />
                    </label>
                    {error && <p className="ticket-error" role="alert">{error}</p>}
                    {notice && <p className="ticket-success" role="status">{notice}</p>}
                    <div className="ticket-message-form-actions">
                        <small>{message.length} / 10,000 characters</small>
                        <button
                            type="submit"
                            className="management-button primary"
                            disabled={!canSubmit || submitting || !message.trim()}
                        >
                            {submitting
                                ? 'Sending…'
                                : visibility === 'internal'
                                    ? 'Add internal note'
                                    : 'Send reply'}
                        </button>
                    </div>
                </form>
            )}
            {!canCompose && !readOnly && !writableStatuses.includes(ticket.status) && (
                <p className="ticket-inline-hint">
                    This ticket does not accept additional messages in its current status.
                </p>
            )}
            {readOnly && (
                <p className="ticket-inline-hint">Replies are disabled while the organization is read-only.</p>
            )}
            {workspaceBusy && !readOnly && (
                <p className="ticket-inline-hint">Replies are temporarily disabled while ticket details refresh.</p>
            )}
        </section>
    );
}
