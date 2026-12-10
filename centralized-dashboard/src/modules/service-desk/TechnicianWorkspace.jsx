import React from 'react';
import {
  ArrowLeft,
  ClipboardList,
  UserCheck,
  Clock,
  AlertTriangle
} from 'lucide-react';

export default function TechnicianWorkspace({ onBack }) {
  const summaries = [
    {
      title: 'Assigned Tickets',
      icon: UserCheck
    },
    {
      title: 'Unassigned Tickets',
      icon: ClipboardList
    },
    {
      title: 'SLA Overdue',
      icon: Clock
    },
    {
      title: 'Escalated Tickets',
      icon: AlertTriangle
    }
  ];

  return (
    <div>
      <button
        type="button"
        className="sd-back-btn"
        onClick={onBack}
      >
        <ArrowLeft size={16} />
        Back to Service Desk
      </button>

      <div style={{ margin: '24px 0' }}>
        <h2>Technician Workspace</h2>
        <p style={{ color: '#94a3b8' }}>
          Manage ticket assignments, priorities,
          escalations and resolutions.
        </p>
      </div>

      <div className="sd-grid">
        {summaries.map(({ title, icon: Icon }) => (
          <div className="sd-card" key={title}>
            <Icon size={24} />
            <h3>{title}</h3>
            <h2>—</h2>
            <p>Data unavailable</p>
          </div>
        ))}
      </div>

      <div className="sd-notice">
        Technician ticket records, workload and SLA
        information are awaiting backend integration.
      </div>
    </div>
  );
}