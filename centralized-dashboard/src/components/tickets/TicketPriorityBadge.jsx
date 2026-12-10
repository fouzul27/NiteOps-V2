import React from 'react';

const priorityTones = {
    low: 'muted',
    medium: 'info',
    high: 'warning',
    critical: 'danger'
};

export default function TicketPriorityBadge({ priority }) {
    const value = priority || 'unknown';
    const label = value.charAt(0).toUpperCase() + value.slice(1);

    return (
        <span className={`ticket-priority-badge ${priorityTones[value] || 'muted'}`}>
            {label}
        </span>
    );
}
