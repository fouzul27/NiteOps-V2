import { getRoleLabel, isValidRole } from '../../config/roles.js';
export function formatTicketError(error) {
    if (Array.isArray(error?.errors) && error.errors.length > 0) {
        return error.errors.map(item => {
            const path = Array.isArray(item.path)
                ? item.path.join('.')
                : item.path;
            return path
                ? `${path}: ${item.message}`
                : item.message;
        }).filter(Boolean).join(' ');
    }

    if (
        error?.message &&
        error.message !== 'Request failed.'
    ) {
        return error.message;
    }

    if (error?.code) {
        return error.code.replaceAll('_', ' ').toLowerCase();
    }

    return 'The request could not be completed.';
}

export function isVersionConflict(error) {
    return error?.code === 'VERSION_CONFLICT' ||
        error?.code === 'TICKET_ALREADY_ASSIGNED';
}

export function formatTicketDate(value) {
    if (!value) return '—';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    return new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date);
}

export const TICKET_STATUS_LABELS = Object.freeze({
    new: 'Open',
    assigned: 'Assigned',
    in_progress: 'In Progress',
    resolving: 'Resolving',
    waiting_client: 'Waiting for Client',
    waiting_internal: 'Waiting Internally',
    resolved: 'Completed / Awaiting Review',
    reopened: 'Reopened / Rework',
    closed: 'Closed'
});

export function formatTicketStatus(status, reviewStatus = null) {
    if (status === 'resolved' && reviewStatus === 'approved') {
        return 'Completed / Approved';
    }
    return TICKET_STATUS_LABELS[status] || formatTicketLabel(status);
}

export function formatTicketLabel(value) {
    if (!value) return '—';
    const label = String(value).replaceAll('_', ' ');
    return label.charAt(0).toUpperCase() + label.slice(1);
}

// Roles are shown by their product names (Team Lead, Team Member, ...)
// rather than by their stored identifiers.
export function formatRoleLabel(role) {
    return isValidRole(role) ? getRoleLabel(role) : formatTicketLabel(role);
}

export function formatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) {
        return `${(value / 1024).toFixed(1)} KiB`;
    }
    return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
