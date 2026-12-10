import { apiRequest } from './client.js';

// Fired after notifications are read, so the bell badge in the layout
// can refresh without waiting for its next poll.
export const NOTIFICATIONS_CHANGED_EVENT = 'niteops:notifications-changed';

function withQuery(endpoint, params = {}) {
    const query = new URLSearchParams();

    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            query.set(key, String(value));
        }
    });

    const suffix = query.toString();
    return suffix ? `${endpoint}?${suffix}` : endpoint;
}

// GET /api/notifications
// params: page, limit (1-100), status (all|read|unread), type, sortOrder (asc|desc)
export function listNotifications(params = {}, signal) {
    return apiRequest(withQuery('/notifications', params), { signal });
}

// GET /api/notifications/unread-count
// The backend rejects any query string on this endpoint.
export function getUnreadCount(signal) {
    return apiRequest('/notifications/unread-count', { signal });
}

// PATCH /api/notifications/:id/read
export function markNotificationRead(id) {
    return apiRequest(
        `/notifications/${encodeURIComponent(id)}/read`,
        { method: 'PATCH' }
    );
}

// PATCH /api/notifications/read-all
export function markAllNotificationsRead() {
    return apiRequest('/notifications/read-all', { method: 'PATCH' });
}
