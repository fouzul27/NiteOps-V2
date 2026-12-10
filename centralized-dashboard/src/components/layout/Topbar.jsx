import React, { useState, useRef, useEffect } from 'react';
import {
  Search,
  Bell,
  ShieldCheck,
  Lock,
  Building2,
  ChevronDown,
  Settings,
  LogOut,
  Crown,
  UserCheck,
  CheckCircle2,
  AlertTriangle,
  X
} from 'lucide-react';

export default function Topbar({
  clients = [],
  selectedOrgId = '',
  onSelectOrg,
  searchQuery = '',
  onSearchChange,
  systemStatus = 'normal',
  role = 'superadmin',
  incidents = [],
  onOpenPrivacyModal,
  onOpenPasswordModal,
  onLogout,
  onSelectIncident
}) {
  const [showNotifications, setShowNotifications] = useState(false);
  const [showOrgDropdown, setShowOrgDropdown] = useState(false);
  const notifRef = useRef(null);
  const orgRef = useRef(null);

  const isSuperAdmin = role === 'superadmin';
  const currentOrg = clients.find((c) => c.id === selectedOrgId) || clients[0] || {
    id: 'NSK-GROUPS-001',
    name: 'NSK Groups'
  };

  const recentIncidents = [];
  const unreadAlertCount = 0;

  useEffect(() => {
    function handleClickOutside(e) {
      if (notifRef.current && !notifRef.current.contains(e.target)) {
        setShowNotifications(false);
      }
      if (orgRef.current && !orgRef.current.contains(e.target)) {
        setShowOrgDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <header
      className="enterprise-topbar"
      style={{
        height: '64px',
        background: '#0B1423',
        borderBottom: '1px solid #24364D',
        padding: '0 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        position: 'sticky',
        top: 0,
        zIndex: 40
      }}
    >
      {/* Left: Organization Selector & Global Search */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flex: 1, maxWidth: '640px' }}>
        {/* Organization Selector */}
        <div ref={orgRef} style={{ position: 'relative' }}>
          <button
            type="button"
            onClick={() => setShowOrgDropdown(!showOrgDropdown)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '7px 12px',
              background: '#14243A',
              border: '1px solid #24364D',
              borderRadius: '8px',
              color: '#F1F5F9',
              fontSize: '0.82rem',
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            <Building2 size={15} color="#00D6D0" />
            <span style={{ maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {currentOrg.name}
            </span>
            <ChevronDown size={14} color="#64748B" />
          </button>

          {showOrgDropdown && (
            <div
              style={{
                position: 'absolute',
                top: '110%',
                left: 0,
                width: '240px',
                background: '#14243A',
                border: '1px solid #24364D',
                borderRadius: '8px',
                boxShadow: '0 10px 25px -5px rgba(0,0,0,0.5)',
                padding: '6px',
                zIndex: 60
              }}
            >
              <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, padding: '6px 10px' }}>
                ORGANIZATION TENANTS
              </div>
              {clients.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onSelectOrg(c.id);
                    setShowOrgDropdown(false);
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: 'none',
                    background: c.id === currentOrg.id ? 'rgba(0, 214, 208, 0.12)' : 'transparent',
                    color: c.id === currentOrg.id ? '#00D6D0' : '#F1F5F9',
                    fontSize: '0.8rem',
                    fontWeight: 500,
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '2px'
                  }}
                >
                  <span style={{ fontWeight: 600 }}>{c.name}</span>
                  <span style={{ fontSize: '0.7rem', color: '#64748B', fontFamily: 'monospace' }}>{c.id}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Global Search */}
        <div style={{ position: 'relative', flex: 1, maxWidth: '380px' }}>
          <Search
            size={15}
            color="#64748B"
            style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
          />
          <input
            type="text"
            placeholder="Search tickets..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            style={{
              width: '100%',
              padding: '7px 32px 7px 34px',
              background: '#101D30',
              border: '1px solid #24364D',
              borderRadius: '8px',
              color: '#F1F5F9',
              fontSize: '0.82rem',
              outline: 'none',
              transition: 'border-color 0.15s ease'
            }}
            onFocus={(e) => (e.target.style.borderColor = '#00D6D0')}
            onBlur={(e) => (e.target.style.borderColor = '#24364D')}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              style={{
                position: 'absolute',
                right: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                color: '#64748B',
                cursor: 'pointer',
                padding: '2px'
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Right: Telemetry Pulse, Notifications, Badges, Profile */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
        {/* Notification Bell Flyout */}
        <div ref={notifRef} style={{ position: 'relative' }}>
          <button
            type="button"
            onClick={() => setShowNotifications(!showNotifications)}
            style={{
              background: '#14243A',
              border: '1px solid #24364D',
              borderRadius: '8px',
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#F1F5F9',
              cursor: 'pointer',
              position: 'relative'
            }}
            title="Service Desk Notifications"
          >
            <Bell size={16} />
            {unreadAlertCount > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: '-4px',
                  right: '-4px',
                  width: '16px',
                  height: '16px',
                  borderRadius: '50%',
                  background: '#EF4444',
                  color: '#FFFFFF',
                  fontSize: '0.62rem',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: '2px solid #0B1423'
                }}
              >
                {unreadAlertCount > 9 ? '9+' : unreadAlertCount}
              </span>
            )}
          </button>

          {showNotifications && (
            <div
              style={{
                position: 'absolute',
                top: '120%',
                right: 0,
                width: '360px',
                background: '#14243A',
                border: '1px solid #24364D',
                borderRadius: '10px',
                boxShadow: '0 12px 30px rgba(0,0,0,0.6)',
                zIndex: 70,
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid #24364D',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between'
                }}
              >
                <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#F1F5F9' }}>
                  Notifications
                </div>
                <span
                  style={{
                    fontSize: '0.7rem',
                    padding: '2px 8px',
                    borderRadius: '12px',
                    background: unreadAlertCount > 0 ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)',
                    color: unreadAlertCount > 0 ? '#EF4444' : '#10B981',
                    fontWeight: 700
                  }}
                >
                  {unreadAlertCount} Alert(s)
                </span>
              </div>

              <div style={{ maxHeight: '320px', overflowY: 'auto' }}>
                {recentIncidents.length === 0 ? (
                  <div style={{ padding: '24px 16px', textAlign: 'center', color: '#64748B', fontSize: '0.8rem' }}>
                    <CheckCircle2 size={24} color="#10B981" style={{ margin: '0 auto 8px auto' }} />
                    No new notifications.
                  </div>
                ) : (
                  recentIncidents.map((inc, i) => (
                    <div
                      key={i}
                      style={{
                        padding: '10px 14px',
                        borderBottom: '1px solid rgba(36, 54, 77, 0.6)',
                        display: 'flex',
                        gap: '10px',
                        alignItems: 'flex-start',
                        cursor: 'pointer'
                      }}
                      onClick={() => {
                        if (onSelectIncident) onSelectIncident(inc);
                        setShowNotifications(false);
                      }}
                    >
                      <div style={{ marginTop: '2px' }}>
                        {inc.severity === 'DANGER' ? (
                          <AlertTriangle size={15} color="#EF4444" />
                        ) : inc.severity === 'WARNING' ? (
                          <AlertTriangle size={15} color="#F59E0B" />
                        ) : (
                          <CheckCircle2 size={15} color="#00D6D0" />
                        )}
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: '0.78rem', color: '#F1F5F9', fontWeight: 600 }}>
                          {inc.message}
                        </div>
                        <div style={{ fontSize: '0.68rem', color: '#64748B', marginTop: '2px' }}>
                          <span style={{ color: '#00D6D0', fontFamily: 'monospace' }}>{inc.endpointLabel}</span> ·{' '}
                          {inc.time}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* User Role Badge */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '5px 12px',
            borderRadius: '8px',
            background: isSuperAdmin ? 'rgba(245, 158, 11, 0.12)' : 'rgba(0, 214, 208, 0.12)',
            border: `1px solid ${isSuperAdmin ? 'rgba(245, 158, 11, 0.3)' : 'rgba(0, 214, 208, 0.3)'}`,
            color: isSuperAdmin ? '#F59E0B' : '#00D6D0',
            fontSize: '0.78rem',
            fontWeight: 700
          }}
        >
          {isSuperAdmin ? <Crown size={14} /> : <UserCheck size={14} />}
          <span>{isSuperAdmin ? 'Super Admin' : 'Operator'}</span>
        </div>

        {/* Master Password Setting (Super Admin only) */}
        {isSuperAdmin && (
          <button
            type="button"
            onClick={onOpenPasswordModal}
            style={{
              background: '#14243A',
              border: '1px solid #24364D',
              borderRadius: '8px',
              width: '36px',
              height: '36px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#94A3B8',
              cursor: 'pointer'
            }}
            title="Change Super Admin Password"
          >
            <Settings size={15} />
          </button>
        )}

        {/* Logout */}
        <button
          type="button"
          onClick={onLogout}
          style={{
            background: '#14243A',
            border: '1px solid #24364D',
            borderRadius: '8px',
            padding: '7px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            color: '#94A3B8',
            fontSize: '0.78rem',
            fontWeight: 600,
            cursor: 'pointer'
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = '#EF4444')}
          onMouseLeave={(e) => (e.currentTarget.style.color = '#94A3B8')}
          title="Sign Out"
        >
          <LogOut size={14} />
          <span>Exit</span>
        </button>
      </div>
    </header>
  );
}

