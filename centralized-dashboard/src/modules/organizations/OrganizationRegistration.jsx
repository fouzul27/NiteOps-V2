import React, { useState } from 'react';
import { X, Plus } from 'lucide-react';

export default function OrganizationRegistration({ onClose, onRegister }) {
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    username: '',
    password: '',
    status: 'active'
  });

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const code = form.name.trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const update = (key, value) => {
    setForm(prev => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.name.trim() || !form.username.trim()) {
      setError('Please complete all required fields.');
      return;
    }

    if (!onRegister) {
      setError('Registration backend is not connected yet.');
      return;
    }

    try {
      setSaving(true);
      await onRegister({
        ...form,
        name: form.name.trim(),
        username: form.username.trim().toLowerCase(),
        email: form.email.trim().toLowerCase()
      });
      onClose();
    } catch (err) {
      setError(err.message || 'Registration failed.');
    } finally {
      setSaving(false);
    }
  };

  const grid = {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '12px'
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="organization-title"
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 className="modal-title" id="organization-title">
            Register Operator Organization
          </h3>

          <button
            type="button"
            className="btn btn-secondary"
            style={{ padding: '6px' }}
            onClick={onClose}
            aria-label="Close registration"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>

          <div className="form-group">
            <label className="form-label" htmlFor="org-name">
              Organization Name *
            </label>
            <input
              id="org-name"
              className="form-input"
              placeholder="e.g. Acme Technologies"
              value={form.name}
              onChange={e => update('name', e.target.value)}
              required
            />
          </div>

          <div style={grid}>
            <div className="form-group">
              <label className="form-label" htmlFor="org-code">
                Organization Code
              </label>
              <input
                id="org-code"
                className="form-input text-mono"
                value={code ? `${code}-001` : ''}
                placeholder="Auto-generated"
                readOnly
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="org-user">
                Login Username *
              </label>
              <input
                id="org-user"
                className="form-input"
                placeholder="e.g. acme.support"
                value={form.username}
                onChange={e => update('username', e.target.value)}
                required
              />
            </div>
          </div>

          <div style={grid}>
            <div className="form-group">
              <label className="form-label" htmlFor="org-email">
                Business Email *
              </label>
              <input
                id="org-email"
                type="email"
                className="form-input"
                placeholder="support@company.com"
                value={form.email}
                onChange={e => update('email', e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="org-phone">
                Contact Number
              </label>
              <input
                id="org-phone"
                type="tel"
                className="form-input"
                placeholder="+91"
                value={form.phone}
                onChange={e => update('phone', e.target.value)}
              />
            </div>
          </div>

          <div style={grid}>
            <div className="form-group">
              <label className="form-label" htmlFor="org-password">
                Temporary Password *
              </label>
              <input
                id="org-password"
                type="password"
                className="form-input text-mono"
                placeholder="Min. 12 characters"
                autoComplete="new-password"
                value={form.password}
                onChange={e => update('password', e.target.value)}
                minLength={12}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="org-status">
                Account Status
              </label>
              <select
                id="org-status"
                className="form-input"
                value={form.status}
                onChange={e => update('status', e.target.value)}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>

          <div style={{
            padding: '10px 12px',
            marginBottom: '16px',
            borderRadius: '6px',
            background: '#101D30',
            border: '1px solid #24364D',
            fontSize: '0.78rem',
            color: '#94A3B8'
          }}>
            Account Role:
            <strong style={{ color: '#00D6D0', marginLeft: '6px' }}>
              Operator
            </strong>
            <div style={{ marginTop: '5px' }}>
              One login account per registered operator organization.
            </div>
          </div>

          {error && (
            <div role="alert" style={{
              color: '#F87171',
              fontSize: '0.82rem',
              marginBottom: '12px'
            }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={saving}
            style={{ width: '100%', justifyContent: 'center' }}
          >
            <Plus size={16} />
            {saving ? 'Registering...' : 'Register Organization'}
          </button>

        </form>
      </div>
    </div>
  );
}
