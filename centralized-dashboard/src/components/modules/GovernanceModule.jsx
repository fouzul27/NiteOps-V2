import React, { useState } from 'react';
import {
  Users,
  Building2,
  Plus,
  CheckCircle2,
  Ban,
  Search,
  Eye,
  Pencil
} from 'lucide-react';

import UserManagementPanel from '../UserManagementPanel';

export default function GovernanceModule({
  subView = 'org_management',
  organizations,
  onOpenOnboardModal,
  onViewOrganization,
  onEditOrganization,
  users = [],
  onCreateUser,
  onDeleteUser
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const isUserManagement = subView === 'user_management';
  const HeaderIcon = isUserManagement ? Users : Building2;

  const connected = Array.isArray(organizations);
  const records = connected ? organizations : [];

  const activeCount = records.filter(
    org => org.status?.toLowerCase() === 'active'
  ).length;

  const inactiveCount = records.filter(
    org => org.status?.toLowerCase() === 'inactive'
  ).length;

  const metrics = [
    {
      label: 'TOTAL ORGANIZATIONS',
      value: records.length,
      icon: Building2,
      color: '#00D6D0',
      description: 'Registered operator organizations'
    },
    {
      label: 'ACTIVE ORGANIZATIONS',
      value: activeCount,
      icon: CheckCircle2,
      color: '#10B981',
      description: 'Organizations with active access'
    },
    {
      label: 'INACTIVE ORGANIZATIONS',
      value: inactiveCount,
      icon: Ban,
      color: '#F59E0B',
      description: 'Organizations with disabled access'
    }
  ];

  const filtered = records.filter(org => {
    const matchesSearch = [
      org.name,
      org.code,
      org.username,
      org.email
    ].join(' ').toLowerCase()
      .includes(search.trim().toLowerCase());

    const matchesStatus =
      statusFilter === 'all' ||
      org.status?.toLowerCase() === statusFilter;

    return matchesSearch && matchesStatus;
  });

  const cell = {
    padding: '14px 12px',
    borderBottom: '1px solid #24364D',
    fontSize: '0.82rem'
  };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: '20px'
    }}>

      {/* Page Header */}
      <div className="glass-panel">
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px'
        }}>
          <HeaderIcon size={22} color="#00D6D0" />

          <h1 style={{
            fontSize: '1.4rem',
            fontWeight: 800,
            margin: 0,
            color: '#F1F5F9'
          }}>
            {isUserManagement
              ? 'User Management'
              : 'Organization Management'}
          </h1>
        </div>

        <p style={{
          color: '#94A3B8',
          fontSize: '0.85rem',
          margin: '8px 0 0'
        }}>
          {isUserManagement
            ? 'Manage Service Desk users and access permissions.'
            : 'Manage registered operator organizations and platform access.'}
        </p>
      </div>

      {isUserManagement ? (
        <UserManagementPanel
          users={users}
          onCreateUser={onCreateUser}
          onDeleteUser={onDeleteUser}
        />
      ) : (
        <>
          {/* Organization Summary */}
          <div style={{
            display: 'grid',
            gridTemplateColumns:
              'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '16px'
          }}>
            {metrics.map(metric => {
              const Icon = metric.icon;

              return (
                <div
                  className="glass-panel"
                  key={metric.label}
                  style={{ padding: '18px 20px' }}
                >
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}>
                    <span style={{
                      color: '#94A3B8',
                      fontSize: '0.72rem',
                      fontWeight: 600
                    }}>
                      {metric.label}
                    </span>

                    <Icon size={17} color={metric.color} />
                  </div>

                  <div style={{
                    fontSize: '1.9rem',
                    fontWeight: 800,
                    color: metric.color,
                    margin: '10px 0 4px'
                  }}>
                    {connected ? metric.value : '\u2014'}
                  </div>

                  <span style={{
                    color: '#64748B',
                    fontSize: '0.76rem'
                  }}>
                    {metric.description}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Organizations Table */}
          <div className="glass-panel">

            <div className="section-header" style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
              marginBottom: '18px'
            }}>
              <h3 className="section-title" style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '1.05rem',
                margin: 0
              }}>
                <Building2 size={18} color="#00D6D0" />
                Registered Organizations
              </h3>

              <button
                type="button"
                className="btn btn-primary"
                onClick={onOpenOnboardModal}
                disabled={!onOpenOnboardModal}
              >
                <Plus size={16} />
                Register Organization
              </button>
            </div>

            {/* Search and Filters */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
              marginBottom: '18px'
            }}>
              <div style={{
                position: 'relative',
                flex: '1 1 240px',
                maxWidth: '380px'
              }}>
                <Search size={15} style={{
                  position: 'absolute',
                  left: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: '#64748B',
                  pointerEvents: 'none'
                }} />

                <input
                  className="form-input"
                  placeholder="Search organizations..."
                  aria-label="Search organizations"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  style={{ paddingLeft: '36px' }}
                />
              </div>

              <select
                className="form-input"
                aria-label="Filter organization status"
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                style={{ width: '160px' }}
              >
                <option value="all">All Status</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>

              <span style={{
                marginLeft: 'auto',
                color: '#94A3B8',
                fontSize: '0.78rem'
              }}>
                {connected
                  ? `${filtered.length} organizations`
                  : 'Database connection pending'}
              </span>
            </div>

            {/* Data Table */}
            <div style={{ overflowX: 'auto' }}>
              <table style={{
                width: '100%',
                borderCollapse: 'collapse',
                textAlign: 'left'
              }}>
                <thead>
                  <tr style={{
                    background: '#101D30',
                    color: '#64748B'
                  }}>
                    {[
                      'ORGANIZATION',
                      'ORG. CODE',
                      'USERNAME',
                      'EMAIL',
                      'STATUS',
                      'ACTIONS'
                    ].map(title => (
                      <th key={title} style={{
                        padding: '12px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        whiteSpace: 'nowrap'
                      }}>
                        {title}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {filtered.map(org => {
                    const status = org.status?.toLowerCase();

                    const color = status === 'active'
                      ? '#10B981'
                      : status === 'inactive'
                        ? '#F59E0B'
                        : '#94A3B8';

                    return (
                      <tr key={org.id}>
                        <td style={cell}>
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px'
                          }}>
                            <div style={{
                              width: '36px',
                              height: '36px',
                              display: 'grid',
                              placeItems: 'center',
                              borderRadius: '8px',
                              background: '#00D6D015',
                              border: '1px solid #00D6D035'
                            }}>
                              <Building2
                                size={17}
                                color="#00D6D0"
                              />
                            </div>

                            <div>
                              <strong>{org.name}</strong>

                              <div style={{
                                color: '#64748B',
                                fontSize: '0.72rem',
                                marginTop: '4px'
                              }}>
                                Operator Organization
                              </div>
                            </div>
                          </div>
                        </td>

                        <td style={{
                          ...cell,
                          color: '#00D6D0'
                        }}>
                          {org.code || '-'}
                        </td>

                        <td style={cell}>
                          {org.username || '-'}
                        </td>

                        <td style={cell}>
                          {org.email || '-'}
                        </td>

                        <td style={cell}>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '4px 9px',
                            borderRadius: '20px',
                            color,
                            background: `${color}18`,
                            textTransform: 'capitalize'
                          }}>
                            <span style={{
                              width: '6px',
                              height: '6px',
                              borderRadius: '50%',
                              background: color
                            }} />

                            {status || 'Unknown'}
                          </span>
                        </td>

                        <td style={cell}>
                          <div style={{
                            display: 'flex',
                            gap: '8px'
                          }}>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={!onViewOrganization}
                              onClick={() =>
                                onViewOrganization?.(org.id)}
                              aria-label={`View ${org.name}`}
                              title="View organization"
                              style={{ padding: '7px' }}
                            >
                              <Eye size={14} />
                            </button>

                            <button
                              type="button"
                              className="btn btn-secondary"
                              disabled={!onEditOrganization}
                              onClick={() =>
                                onEditOrganization?.(org.id)}
                              aria-label={`Edit ${org.name}`}
                              title="Edit organization"
                              style={{ padding: '7px' }}
                            >
                              <Pencil size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{
                        padding: '30px',
                        textAlign: 'center',
                        color: '#94A3B8'
                      }}>
                        <Building2 size={26} style={{
                          display: 'block',
                          margin: '0 auto 12px',
                          color: '#64748B'
                        }} />

                        <div style={{ fontSize: '0.85rem' }}>
                          {!connected
                            ? 'Organization data is not connected yet.'
                            : records.length === 0
                              ? 'No organizations registered yet.'
                              : 'No matching organizations found.'}
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
