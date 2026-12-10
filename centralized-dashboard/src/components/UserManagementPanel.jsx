import React, { useState } from 'react';
import {
  Users,
  UserPlus,
  ShieldCheck,
  Lock,
  Trash2
} from 'lucide-react';

const roles = [
  {
    name: 'Super Admin',
    color: '#F59E0B',
    description: 'Full platform authority. Manage organizations, users, tickets, assignments and SLA policies.'
  },
  {
    name: 'Operator',
    color: '#00D6D0',
    description: 'Manage assigned tickets, communicate with clients and resolve service requests.'
  },
  {
    name: 'Client',
    color: '#C084FC',
    description: 'Create service requests, track ticket progress and communicate with support.'
  }
];

const initialForm = {
  name: '',
  username: '',
  email: '',
  password: ''
};

export default function UserManagementPanel({
  users = [],
  onCreateUser,
  onDeleteUser
}) {
  const [form, setForm] = useState(initialForm);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');

  const update = (key, value) => {
    setForm(prev => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMessage('');

    if (!form.name.trim() || !form.username.trim()) {
      setMessage('Please complete all required fields.');
      return;
    }

    if (!onCreateUser) {
      setMessage('Account creation backend is not connected yet.');
      return;
    }

    try {
      setSaving(true);

      await onCreateUser({
        ...form,
        name: form.name.trim(),
        username: form.username.trim().toLowerCase(),
        email: form.email.trim().toLowerCase(),
        role: 'client'
      });

      setForm(initialForm);
      setMessage('Client account created successfully.');
    } catch (err) {
      setMessage(err.message || 'Account creation failed.');
    } finally {
      setSaving(false);
    }
  };

  const roleLabel = (role) => {
    return {
      superadmin: 'Super Admin',
      operator: 'Operator',
      client: 'Client'
    }[role] || role;
  };

  const filteredUsers = users.filter(user => {
    const matchesSearch = [
      user.name,
      user.username,
      user.email
    ].join(' ').toLowerCase().includes(search.toLowerCase());

    const matchesRole =
      roleFilter === 'all' ||
      roleLabel(user.role) === roleFilter;

    return matchesSearch && matchesRole;
  });

  const labelStyle = {
    display: 'block',
    fontSize: '0.78rem',
    color: '#94A3B8',
    marginBottom: '5px'
  };

  const cellStyle = {
    padding: '12px 10px',
    borderBottom: '1px solid #24364D'
  };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: '20px'
    }}>

      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))',
        gap: '20px'
      }}>

        {/* Create User Form */}
        <div className="glass-panel">
          <div className="section-header"
            style={{ marginBottom: '16px' }}>

            <h3 className="section-title" style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '1.05rem'
            }}>
              <UserPlus size={18} color="#00F5D4" />
              Create New Portal User
            </h3>
          </div>

          <form onSubmit={handleSubmit} style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}>

            <div>
              <label htmlFor="user-name" style={labelStyle}>
                Full Name *
              </label>
              <input
                id="user-name"
                className="form-input"
                placeholder="Enter full name"
                value={form.name}
                onChange={e => update('name', e.target.value)}
                required
              />
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '10px'
            }}>
              <div>
                <label htmlFor="user-username" style={labelStyle}>
                  Username *
                </label>
                <input
                  id="user-username"
                  className="form-input"
                  placeholder="Username"
                  value={form.username}
                  onChange={e => update('username', e.target.value)}
                  required
                />
              </div>

              <div>
                <label htmlFor="user-email" style={labelStyle}>
                  Email *
                </label>
                <input
                  id="user-email"
                  type="email"
                  className="form-input"
                  placeholder="user@company.com"
                  value={form.email}
                  onChange={e => update('email', e.target.value)}
                  required
                />
              </div>
            </div>

            <div>
              <label htmlFor="user-password" style={labelStyle}>
                Temporary Password *
              </label>
              <input
                id="user-password"
                type="password"
                className="form-input"
                placeholder="Minimum 12 characters"
                autoComplete="new-password"
                value={form.password}
                onChange={e => update('password', e.target.value)}
                minLength={12}
                required
              />
            </div>

            <div>
              <label htmlFor="user-role" style={labelStyle}>
                Account Role
              </label>
              <input
                id="user-role"
                className="form-input"
                value="Client"
                readOnly
              />
            </div>

            <div style={{
              fontSize: '0.76rem',
              color: '#94A3B8'
            }}>
              Operator accounts are created through
              Organization Registration.
            </div>

            {message && (
              <div role="status" style={{
                fontSize: '0.8rem',
                color: '#94A3B8'
              }}>
                {message}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={saving}
              style={{
                width: '100%',
                justifyContent: 'center',
                marginTop: '4px'
              }}
            >
              <UserPlus size={15} />
              {saving ? 'Creating...' : 'Create User'}
            </button>
          </form>
        </div>

        {/* RBAC Panel */}
        <div className="glass-panel" style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between'
        }}>
          <div>
            <div className="section-header"
              style={{ marginBottom: '16px' }}>

              <h3 className="section-title" style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '1.05rem'
              }}>
                <ShieldCheck size={18} color="#38BDF8" />
                Role-Based Access Control (RBAC)
              </h3>
            </div>

            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '12px'
            }}>
              {roles.map(role => (
                <div key={role.name} style={{
                  padding: '12px 14px',
                  borderRadius: '8px',
                  background: `${role.color}0D`,
                  border: `1px solid ${role.color}40`
                }}>
                  <strong style={{
                    color: role.color,
                    fontSize: '0.85rem'
                  }}>
                    {role.name}
                  </strong>

                  <p style={{
                    color: '#94A3B8',
                    fontSize: '0.82rem',
                    lineHeight: 1.6,
                    margin: '5px 0 0'
                  }}>
                    {role.description}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '12px',
            marginTop: '16px',
            background: '#101D30',
            border: '1px solid #24364D',
            borderRadius: '8px',
            color: '#94A3B8',
            fontSize: '0.78rem'
          }}>
            <Lock size={16} color="#00D6D0" />
            Role permissions require backend authorization.
          </div>
        </div>
      </div>

      {/* Portal Accounts Table */}
      <div className="glass-panel">

        <div className="section-header" style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '16px'
        }}>
          <h3 className="section-title" style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '1.05rem'
          }}>
            <Users size={18} color="#00F5D4" />
            Portal Accounts ({users.length})
          </h3>

          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px'
          }}>
            <input
              className="form-input"
              placeholder="Search users..."
              aria-label="Search users"
              value={search}
              onChange={e => setSearch(e.target.value)}
              style={{ width: '200px' }}
            />

            <select
              className="form-input"
              aria-label="Filter by role"
              value={roleFilter}
              onChange={e => setRoleFilter(e.target.value)}
              style={{ width: '140px' }}
            >
              <option value="all">All Roles</option>
              {roles.map(role => (
                <option key={role.name} value={role.name}>
                  {role.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '0.82rem'
          }}>
            <thead>
              <tr style={{
                background: '#101D30',
                color: '#64748B',
                textAlign: 'left'
              }}>
                {[
                  'USER',
                  'USERNAME',
                  'ROLE',
                  'ORGANIZATION',
                  'CREATED',
                  'STATUS',
                  'ACTIONS'
                ].map(title => (
                  <th key={title} style={{
                    padding: '12px 10px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap'
                  }}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>

            <tbody>
              {filteredUsers.map(user => {
                const label = roleLabel(user.role);

                const color = roles.find(
                  r => r.name === label
                )?.color || '#94A3B8';

                const active =
                  user.status?.toLowerCase() === 'active';

                return (
                  <tr key={user.id}>
                    <td style={cellStyle}>
                      <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px'
                      }}>
                        <div style={{
                          width: '32px',
                          height: '32px',
                          borderRadius: '50%',
                          background: '#00D6D025',
                          color: '#00D6D0',
                          display: 'grid',
                          placeItems: 'center',
                          fontWeight: 700
                        }}>
                          {user.name?.charAt(0).toUpperCase()}
                        </div>

                        <div>
                          <strong>{user.name}</strong>
                          <div style={{
                            fontSize: '0.74rem',
                            color: '#64748B'
                          }}>
                            {user.email}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td style={cellStyle}>
                      {user.username}
                    </td>

                    <td style={cellStyle}>
                      <span style={{
                        padding: '4px 8px',
                        borderRadius: '6px',
                        color,
                        background: `${color}20`,
                        border: `1px solid ${color}40`,
                        whiteSpace: 'nowrap'
                      }}>
                        {label}
                      </span>
                    </td>

                    <td style={cellStyle}>
                      {user.organizationName || '-'}
                    </td>

                    <td style={cellStyle}>
                      {user.createdAt || '-'}
                    </td>

                    <td style={cellStyle}>
                      <span style={{
                        color: active ? '#10B981' : '#94A3B8'
                      }}>
                        {user.status || 'Unknown'}
                      </span>
                    </td>

                    <td style={cellStyle}>
                      {label === 'Client' && onDeleteUser ? (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          aria-label={`Remove ${user.name}`}
                          style={{ color: '#F87171' }}
                          onClick={() => {
                            if (window.confirm(
                              `Remove ${user.name}?`
                            )) {
                              onDeleteUser(user.id);
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      ) : '-'}
                    </td>
                  </tr>
                );
              })}

              {filteredUsers.length === 0 && (
                <tr>
                  <td colSpan={7} style={{
                    padding: '26px',
                    textAlign: 'center',
                    color: '#94A3B8'
                  }}>
                    <Users size={24} style={{
                      display: 'block',
                      margin: '0 auto 10px',
                      color: '#64748B'
                    }} />

                    {users.length === 0
                      ? 'No account data available.'
                      : 'No matching users found.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

