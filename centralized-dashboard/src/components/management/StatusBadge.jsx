import React from 'react';

const toneByStatus = {
    active: 'success',
    expiring_soon: 'warning',
    scheduled: 'info',
    inactive: 'muted',
    suspended: 'danger',
    expired: 'danger'
};

export default function StatusBadge({ status }) {
    const value = status || 'unknown';
    const label = value.replaceAll('_', ' ');

    return (
        <span className={`management-badge ${toneByStatus[value] || 'muted'}`}>
            {label.charAt(0).toUpperCase() + label.slice(1)}
        </span>
    );
}
