
import React, { useState } from 'react';
import {
  Headset,
  Ticket,
  Users,
  ArrowLeft
} from 'lucide-react';

import ManagementDashboard from './ManagementDashboard';
import TechnicianWorkspace from './TechnicianWorkspace';
import './ServiceDesk.css';

export default function ServiceDeskModule({ role }) {
  const [activeView, setActiveView] = useState('home');

  const isSuperAdmin = role === 'superadmin';
  const canAccessTechnician =
    role === 'superadmin' || role === 'operator';

  const [ticketForm, setTicketForm] = useState({
    title: '',
    category: '',
    description: '',
    impact: ''
  });

  const handleChange = (e) => {
    const { name, value } = e.target;

    setTicketForm((prev) => ({
      ...prev,
      [name]: value
    }));
  };

  return (
    <section className="service-desk">
      <div className="sd-header">
        <Headset size={28} />
        <div>
          <h1>Service Desk</h1>
          <p>Enterprise IT Support and Ticket Management</p>
        </div>
      </div>

      {activeView === 'home' && (
        <>
          <div className="sd-grid">

            <button
              type="button"
              className="sd-card sd-clickable"
              onClick={() => setActiveView('tickets')}
            >
              <Ticket size={24} />
              <h3>My Tickets</h3>
              <p>View and track support requests.</p>
            </button>

            <button
              type="button"
              className="sd-card sd-clickable"
              onClick={() => setActiveView('create')}
            >
              <Ticket size={24} />
              <h3>Create Ticket</h3>
              <p>Submit a new IT support request.</p>
            </button>

            {canAccessTechnician && (
              <button
                type="button"
                className="sd-card sd-clickable"
                onClick={() => setActiveView('technician')}
              >
                <Users size={24} />
                <h3>Technician Workspace</h3>
                <p>Manage assignments and resolutions.</p>
              </button>
            )}

            

            {isSuperAdmin && (
              <button
                type="button"
                className="sd-card sd-clickable"
                onClick={() => setActiveView('management')}
              >
                <Users size={24} />
                <h3>Management Dashboard</h3>
                <p>Monitor service desk performance and statistics.</p>
              </button>
            )}

          </div>

          <div className="sd-notice">
            Service Desk API integration pending.
          </div>
        </>
      )}

      {activeView === 'management' && isSuperAdmin && (
        <ManagementDashboard
          onBack={() => setActiveView('home')}
        />
      )}

      

      {activeView === 'technician' && canAccessTechnician && (
        <TechnicianWorkspace
          onBack={() => setActiveView('home')}
        />
      )}

      {activeView === 'tickets' && (
        <div className="sd-form-panel">
          <button
            type="button"
            className="sd-back-btn"
            onClick={() => setActiveView('home')}
          >
            <ArrowLeft size={16} />
            Back to Service Desk
          </button>

          <h2>My Tickets</h2>
          <p>Track and manage your IT support requests.</p>

          <div className="sd-notice">
            Ticket records are currently unavailable.
            Backend API integration is pending.
          </div>
        </div>
      )}

      {activeView === 'create' && (
        <div className="sd-form-panel">

          <button
            type="button"
            className="sd-back-btn"
            onClick={() => setActiveView('home')}
          >
            <ArrowLeft size={16} />
            Back to Service Desk
          </button>

          <h2>Create Support Ticket</h2>
          <p>Provide details about your IT support request.</p>

          <form onSubmit={(e) => e.preventDefault()}>

            <div className="sd-form-group">
              <label htmlFor="ticket-title">Ticket Title</label>
              <input
                id="ticket-title"
                name="title"
                value={ticketForm.title}
                onChange={handleChange}
                placeholder="Enter ticket title"
                required
              />
            </div>

            <div className="sd-form-group">
              <label htmlFor="ticket-category">Category</label>
              <select
                id="ticket-category"
                name="category"
                value={ticketForm.category}
                onChange={handleChange}
                required
              >
                <option value="">Select category</option>
                <option value="hardware">Hardware</option>
                <option value="software">Software</option>
                <option value="network">Network</option>
                <option value="security">Security</option>
                <option value="access">Access Request</option>
                <option value="other">Other</option>
              </select>
            </div>

            <div className="sd-form-group">
              <label htmlFor="ticket-impact">Impact Level</label>
              <select
                id="ticket-impact"
                name="impact"
                value={ticketForm.impact}
                onChange={handleChange}
                required
              >
                <option value="">Select impact</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </div>

            <div className="sd-form-group">
              <label htmlFor="ticket-description">Description</label>
              <textarea
                id="ticket-description"
                name="description"
                value={ticketForm.description}
                onChange={handleChange}
                placeholder="Describe the issue in detail..."
                rows={5}
                required
              />
            </div>

            <div className="sd-form-group">
              <label htmlFor="ticket-attachments">Attachments</label>
              <input
                id="ticket-attachments"
                type="file"
                disabled
              />
              <small>Awaiting approved attachment rules.</small>
            </div>

            <div className="sd-form-actions">
              <button
                type="button"
                className="sd-cancel-btn"
                onClick={() => setActiveView('home')}
              >
                Cancel
              </button>

              <button
                type="submit"
                className="sd-submit-btn"
                disabled
              >
                Submit Ticket
              </button>
            </div>

          </form>

          <div className="sd-notice">
            Ticket submission is awaiting backend API integration.
          </div>
        </div>
      )}

      {((activeView === 'management' && !isSuperAdmin) ||
        (activeView === 'technician' && !canAccessTechnician)) && (
        <div className="sd-form-panel">
          <button
            type="button"
            className="sd-back-btn"
            onClick={() => setActiveView('home')}
          >
            <ArrowLeft size={16} />
            Back to Service Desk
          </button>

          <div className="sd-notice">
            You do not have permission to access this page.
          </div>
        </div>
      )}

    </section>
  );
}

