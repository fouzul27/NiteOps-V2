import React from 'react';
import { formatTicketStatus } from './ticketUtils.js';

const statusTones = {
    new: 'info',
    assigned: 'cyan',
    in_progress: 'primary',
    resolving: 'primary',
    waiting_client: 'warning',
    waiting_internal: 'warning',
    resolved: 'success',
    reopened: 'danger',
    closed: 'muted'
};

export default function TicketStatusBadge({ status, reviewStatus = null }) {
    const value = status || 'unknown';
    const label = formatTicketStatus(value, reviewStatus);

    return (
        <span className={`ticket-status-badge ${statusTones[value] || 'muted'}`}>
            {label}
        </span>
    );
}
