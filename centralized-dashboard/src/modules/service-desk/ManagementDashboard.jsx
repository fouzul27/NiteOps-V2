import React from 'react';
import {
  ArrowLeft,
  Ticket,
  Clock,
  CheckCircle,
  ShieldCheck,
  Users
} from 'lucide-react';

export default function ManagementDashboard({ onBack }) {
  const metrics = [
    { title: 'Total Tickets', icon: Ticket },
    { title: 'Open Tickets', icon: Clock },
    { title: 'Resolved Tickets', icon: CheckCircle },
    { title: 'SLA Compliance', icon: ShieldCheck },
    { title: 'Active Technicians', icon: Users }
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
        <h2>Management Dashboard</h2>
        <p style={{ color: '#94a3b8' }}>
          Monitor service desk performance, ticket
          activity and technician workload.
        </p>
      </div>

      <div className="sd-grid">
        {metrics.map(({ title, icon: Icon }) => (
          <div className="sd-card" key={title}>
            <Icon size={24} />
            <h3>{title}</h3>
            <h2>—</h2>
            <p>Data unavailable</p>
          </div>
        ))}
      </div>

      <div style={{ marginTop: '24px' }}
           className="sd-grid">

        <div className="sd-card">
          <h3>Ticket Priority Overview</h3>
          <p>Priority statistics awaiting API integration.</p>
        </div>

        <div className="sd-card">
          <h3>Technician Performance</h3>
          <p>Performance records currently unavailable.</p>
        </div>

        <div className="sd-card">
          <h3>Ticket Status Overview</h3>
          <p>Ticket status statistics currently unavailable.</p>
        </div>

      </div>

      <div className="sd-notice">
        Management statistics are awaiting backend API integration.
      </div>
    </div>
  );
}
