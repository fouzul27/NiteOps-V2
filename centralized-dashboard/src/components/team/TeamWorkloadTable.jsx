import React from 'react';
import { Users } from 'lucide-react';

import { getRoleLabel } from '../../config/roles.js';

const dateFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short'
});

function formatActivity(value) {
    if (!value) return 'No activity yet';

    const date = new Date(value);

    return Number.isNaN(date.getTime())
        ? 'No activity yet'
        : dateFormat.format(date);
}

// Team-scoped workload returned by GET /api/dashboard/team.
export default function TeamWorkloadTable({ report }) {

    if (!report) return null;

    const members = Array.isArray(report.members)
        ? report.members
        : [];

    if (!members.length) {
        return (
            <div className="v2-empty-state">
                <Users size={30} />
                <p>No team accounts were returned.</p>
            </div>
        );
    }

    return (
        <div className="live-table-scroll">
            <table className="live-table">
                <thead>
                    <tr>
                        <th>Account</th>
                        <th>Open</th>
                        <th>Assigned</th>
                        <th>In progress</th>
                        <th>Resolving</th>
                        <th>Waiting</th>
                        <th>Reopened</th>
                        <th>Completed</th>
                        <th>Last activity</th>
                    </tr>
                </thead>
                <tbody>
                    {members.map(member => (
                        <tr key={member.id}>
                            <td>
                                <strong>{member.name}</strong>
                                <small>
                                    {getRoleLabel(member.role)}
                                    {member.status !== 'active'
                                        ? ` · ${member.status}`
                                        : ''}
                                </small>
                            </td>
                            <td>{member.open}</td>
                            <td>{member.assigned}</td>
                            <td>{member.inProgress}</td>
                            <td>{member.resolving}</td>
                            <td>{member.waiting}</td>
                            <td>{member.reopened}</td>
                            <td>{member.completed}</td>
                            <td>{formatActivity(member.lastActivityAt)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
