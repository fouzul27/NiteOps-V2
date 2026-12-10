import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, RefreshCw, ExternalLink } from 'lucide-react';

import * as notificationsApi from '../api/notifications.js';
import { useAuth } from '../hooks/useAuth.js';
import Pagination from '../components/management/Pagination.jsx';
import '../styles/management.css';
import '../styles/notifications.css';

const TYPE_META = {
    ticket_created: { label: 'Ticket created', tone: 'info' },
    ticket_assigned: { label: 'Ticket assigned', tone: 'info' },
    ticket_updated: { label: 'Ticket updated', tone: 'info' },
    ticket_reply: { label: 'New reply', tone: 'info' },
    ticket_internal_note: { label: 'Internal note', tone: 'muted' },
    ticket_resolved: { label: 'Ticket resolved', tone: 'success' },
    ticket_reopened: { label: 'Ticket reopened', tone: 'warning' },
    ticket_closed: { label: 'Ticket closed', tone: 'muted' },
    sla_warning: { label: 'SLA warning', tone: 'warning' },
    sla_breached: { label: 'SLA breached', tone: 'danger' },
    license_expiring: { label: 'License expiring', tone: 'warning' },
    license_expired: { label: 'License expired', tone: 'danger' },
    license_renewed: { label: 'License renewed', tone: 'success' },
    license_suspended: { label: 'License suspended', tone: 'danger' },
    license_reactivated: { label: 'License reactivated', tone: 'success' },
    system: { label: 'System', tone: 'muted' }
};

// Clients never receive internal notes or license notices, and team
// members never receive license notices, so those filter options are
// only offered to the roles that can receive them.
function typeOptionsFor(role) {
    return Object.keys(TYPE_META).filter(type => {
        if (role === 'client') {
            return type !== 'ticket_internal_note' && !type.startsWith('license_');
        }
        if (role === 'team_member') {
            return !type.startsWith('license_');
        }
        return true;
    });
}

function formatRelative(iso) {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';

    const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 60) return 'Just now';

    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;

    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;

    const days = Math.round(hours / 24);
    if (days < 30) return `${days} d ago`;

    return new Date(iso).toLocaleDateString();
}

export default function NotificationsPage({ onNavigate }) {
    const { user } = useAuth();

    const [status, setStatus] = useState('all');
    const [type, setType] = useState('all');
    const [sortOrder, setSortOrder] = useState('desc');
    const [page, setPage] = useState(1);

    const [notifications, setNotifications] = useState([]);
    const [pagination, setPagination] = useState(null);
    const [unreadCount, setUnreadCount] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    const [refresh, setRefresh] = useState(0);
    const [busyId, setBusyId] = useState('');
    const [markingAll, setMarkingAll] = useState(false);
    const pending = useRef(false);

    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');

        Promise.all([
            notificationsApi.listNotifications(
                { page, limit: 20, status, type, sortOrder },
                controller.signal
            ),
            notificationsApi.getUnreadCount(controller.signal)
        ])
            .then(([list, count]) => {
                const rows = list?.data?.notifications;
                const receivedPagination = list?.data?.pagination;
                const receivedCount = count?.data?.unreadCount;
                if (!Array.isArray(rows) || !receivedPagination ||
                    !Number.isInteger(receivedCount) || receivedCount < 0) {
                    throw new Error('The notification service returned an invalid response.');
                }
                const visibleRows = user.role === 'client'
                    ? rows.filter(item =>
                        item.notification_type !== 'ticket_internal_note' &&
                        !item.notification_type?.startsWith('license_')
                    )
                    : user.role === 'team_member'
                        ? rows.filter(item =>
                            !item.notification_type?.startsWith('license_')
                        )
                        : rows;
                setNotifications(visibleRows);
                setPagination(receivedPagination);
                setUnreadCount(receivedCount);

                // The last page can disappear after a filter change or
                // after items are removed from an "unread" view.
                const { totalPages } = receivedPagination;
                if (page > 1 && page > totalPages) {
                    setPage(Math.max(totalPages, 1));
                }
            })
            .catch(requestError => {
                if (requestError.name !== 'AbortError') {
                    setNotifications([]);
                    setPagination(null);
                    setUnreadCount(null);
                    setError(requestError.message || 'Unable to load notifications.');
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });

        return () => controller.abort();
    }, [page, status, type, sortOrder, refresh, user.role]);

    const changed = useCallback(() => {
        setRefresh(value => value + 1);
        window.dispatchEvent(
            new Event(notificationsApi.NOTIFICATIONS_CHANGED_EVENT)
        );
    }, []);

    async function markRead(notification) {
        if (pending.current) return;
        pending.current = true;
        setBusyId(notification.id);
        setSuccess('');
        setError('');

        try {
            await notificationsApi.markNotificationRead(notification.id);
            changed();
        } catch (requestError) {
            setError(requestError.message || 'Unable to mark the notification as read.');
        } finally {
            pending.current = false;
            setBusyId('');
        }
    }

    async function markAllRead() {
        if (pending.current) return;
        pending.current = true;
        setMarkingAll(true);
        setSuccess('');
        setError('');

        try {
            const response = await notificationsApi.markAllNotificationsRead();
            const count = response.data?.updatedCount ?? 0;
            setSuccess(
                count === 1
                    ? '1 notification marked as read.'
                    : `${count} notifications marked as read.`
            );
            changed();
        } catch (requestError) {
            setError(requestError.message || 'Unable to mark notifications as read.');
        } finally {
            pending.current = false;
            setMarkingAll(false);
        }
    }

    function changeFilter(setter) {
        return event => {
            setter(event.target.value);
            setPage(1);
            setSuccess('');
        };
    }

    return (
        <section className="management-page">
            <div className="management-heading">
                <div>
                    <span className="management-eyebrow">
                        <Bell size={15} /> Account
                    </span>
                    <h1>Notifications</h1>
                    <p>
                        {unreadCount === null
                            ? 'Ticket, SLA and license activity for your account.'
                            : unreadCount === 0
                                ? 'You are all caught up.'
                                : `${unreadCount} unread ${unreadCount === 1 ? 'notification' : 'notifications'}.`}
                    </p>
                </div>

                <div className="management-row-actions">
                    <button
                        type="button"
                        className="management-button secondary"
                        onClick={() => setRefresh(value => value + 1)}
                        disabled={loading}
                    >
                        <RefreshCw size={16} />
                        Refresh
                    </button>
                    <button
                        type="button"
                        className="management-button primary"
                        onClick={markAllRead}
                        disabled={markingAll || !unreadCount}
                    >
                        <CheckCheck size={16} />
                        {markingAll ? 'Working...' : 'Mark all as read'}
                    </button>
                </div>
            </div>

            {success && <p className="management-success" role="status">{success}</p>}
            {error && (
                <div className="management-error" role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>{error}</span>
                    <button type="button" className="management-button secondary" onClick={() => setRefresh(value => value + 1)}>
                        Retry
                    </button>
                </div>
            )}

            <section className="management-panel">
                <div className="management-filters">
                    <label className="management-filter">
                        <span>Status</span>
                        <select value={status} onChange={changeFilter(setStatus)}>
                            <option value="all">All</option>
                            <option value="unread">Unread</option>
                            <option value="read">Read</option>
                        </select>
                    </label>

                    <label className="management-filter">
                        <span>Type</span>
                        <select value={type} onChange={changeFilter(setType)}>
                            <option value="all">All types</option>
                            {typeOptionsFor(user.role).map(value => (
                                <option key={value} value={value}>
                                    {TYPE_META[value].label}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className="management-filter">
                        <span>Sort</span>
                        <select value={sortOrder} onChange={changeFilter(setSortOrder)}>
                            <option value="desc">Newest first</option>
                            <option value="asc">Oldest first</option>
                        </select>
                    </label>
                </div>

                {loading && notifications.length === 0 ? (
                    <div style={{ display: 'grid', gap: 10 }} role="status" aria-label="Loading notifications">
                        <div className="niteops-skeleton niteops-skeleton-row" />
                        <div className="niteops-skeleton niteops-skeleton-row" />
                        <div className="niteops-skeleton niteops-skeleton-row" />
                    </div>
                ) : notifications.length === 0 ? (
                    <p className="management-empty">
                        {status === 'unread'
                            ? 'No unread notifications.'
                            : 'No notifications match these filters.'}
                    </p>
                ) : (
                    <ul
                        className="notification-list"
                        aria-busy={loading}
                    >
                        {notifications.map(item => {
                            const meta = TYPE_META[item.notification_type]
                                || { label: item.notification_type, tone: 'muted' };

                            return (
                                <li
                                    key={item.id}
                                    className={`notification-item${item.is_read ? '' : ' unread'}`}
                                >
                                    <span className="notification-marker" aria-hidden="true" />

                                    <div className="notification-body">
                                        <div className="notification-meta">
                                            <span className={`management-badge ${meta.tone}`}>
                                                {meta.label}
                                            </span>
                                            <time
                                                dateTime={item.created_at}
                                                title={new Date(item.created_at).toLocaleString()}
                                            >
                                                {formatRelative(item.created_at)}
                                            </time>
                                            {!item.is_read && (
                                                <span className="management-visually-hidden">
                                                    Unread
                                                </span>
                                            )}
                                        </div>

                                        <h3>{item.title}</h3>
                                        <p>{item.message}</p>
                                    </div>

                                    <div className="notification-actions">
                                        {item.ticket_id && onNavigate && (
                                            <button
                                                type="button"
                                                className="management-button secondary compact"
                                                onClick={() => onNavigate('tickets', item.ticket_id)}
                                            >
                                                <ExternalLink size={14} />
                                                View ticket
                                            </button>
                                        )}
                                        {!item.is_read && (
                                            <button
                                                type="button"
                                                className="management-button secondary compact"
                                                onClick={() => markRead(item)}
                                                disabled={busyId === item.id || markingAll}
                                            >
                                                {busyId === item.id ? 'Saving...' : 'Mark as read'}
                                            </button>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}

                <Pagination pagination={pagination} onPageChange={setPage} />
            </section>
        </section>
    );
}
