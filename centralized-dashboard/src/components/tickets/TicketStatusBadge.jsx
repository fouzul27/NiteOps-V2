import React from 'react';
import { formatTicketStatus, getTicketStatusTone } from './ticketUtils.js';

export default function TicketStatusBadge({ status, reviewStatus = null }) {
    const value = status || 'unknown';
    const label = formatTicketStatus(value, reviewStatus);
    const tone = getTicketStatusTone(value, reviewStatus);

    return (
        <span className={`ticket-status-badge ${tone}`}>
            {label}
        </span>
    );
}
