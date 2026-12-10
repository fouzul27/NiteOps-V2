import React from 'react';
import {
  LayoutDashboard,
  Headset,
  Server,
  Network,
  Shield,
  ShieldAlert,
  Laptop,
  KeyRound,
  Users,
  Building2,
  Boxes,
  Radio,
  BarChart3,
  Activity,
  FileCode,
  Settings,
  Layers,
  Terminal,
  ChevronLeft,
  ChevronRight,
  LogOut,
  ExternalLink
} from 'lucide-react';
import BrandLogo from '../BrandLogo';

export default function Sidebar({
  activeRoute = 'service_desk',
  onRouteChange,
  isCollapsed = false,
  onToggleCollapse,
  role = 'superadmin',
  incidentCount = 0,
  onLogout
}) {
  const isSuperAdmin = role === 'superadmin';

  const navSections = [
    {
      title: 'WORKSPACE',
      items: [
        {
          id: 'service_desk',
          label: 'Service Desk',
          icon: Headset,
          badge: null
        }
      ]
    },
    {
      title: 'ADMINISTRATION',
      roles: ['superadmin'],
      items: [
        {
          id: 'org_management',
          label: 'Organizations',
          icon: Building2,
          badge: null
        },
        {
          id: 'user_management',
          label: 'User Management',
          icon: Users,
          badge: null
        }
      ]
    }
  ];

  return (
    <aside
      className={`enterprise-sidebar ${isCollapsed ? 'collapsed' : ''}`}
      style={{
        width: isCollapsed ? '72px' : '260px',
        minWidth: isCollapsed ? '72px' : '260px',
        transition: 'all 0.22s cubic-bezier(0.4, 0, 0.2, 1)',
        background: '#0B1423',
        borderRight: '1px solid #24364D',
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        position: 'sticky',
        top: 0,
        zIndex: 50,
        overflow: 'hidden'
      }}
    >
      {/* Brand Header */}
      <div
        style={{
          padding: isCollapsed ? '16px 12px' : '18px 20px',
          borderBottom: '1px solid #24364D',
          display: 'flex',
          alignItems: 'center',
          justifyContent: isCollapsed ? 'center' : 'space-between',
          background: 'rgba(8, 15, 28, 0.6)'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            cursor: 'pointer',
            overflow: 'hidden'
          }}
          onClick={() => onRouteChange('service_desk')}
          title="NiteOps Service Desk"
        >
          <BrandLogo
            size={isCollapsed ? 36 : 60}
            sidebar={true}
            collapsed={isCollapsed}
          />
        </div>

        {!isCollapsed && (
          <button
            type="button"
            onClick={onToggleCollapse}
            style={{
              background: 'transparent',
              border: '1px solid #24364D',
              borderRadius: '6px',
              padding: '4px',
              cursor: 'pointer',
              color: '#94A3B8',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
            title="Collapse Sidebar"
          >
            <ChevronLeft size={16} />
          </button>
        )}
      </div>

      {isCollapsed && (
        <div style={{ padding: '8px', display: 'flex', justifyContent: 'center' }}>
          <button
            type="button"
            onClick={onToggleCollapse}
            style={{
              background: 'transparent',
              border: '1px solid #24364D',
              borderRadius: '6px',
              padding: '4px',
              cursor: 'pointer',
              color: '#94A3B8',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
            title="Expand Sidebar"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}

      {/* Navigation Groups */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          overflowX: 'hidden',
          padding: isCollapsed ? '12px 6px' : '14px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px'
        }}
      >
        {navSections.map((section, idx) => {
          if (section.roles && !section.roles.includes(role)) {
            return null;
          }

          return (
            <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
              {!isCollapsed && (
                <div
                  style={{
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    color: '#64748B',
                    padding: '4px 10px 6px 10px',
                    textTransform: 'uppercase'
                  }}
                >
                  {section.title}
                </div>
              )}

              {section.items.map((item) => {
                const isActive = activeRoute === item.id;
                const IconComponent = item.icon;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onRouteChange(item.id)}
                    title={isCollapsed ? item.label : undefined}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: isCollapsed ? '10px 0' : '9px 12px',
                      justifyContent: isCollapsed ? 'center' : 'flex-start',
                      borderRadius: '8px',
                      border: 'none',
                      cursor: 'pointer',
                      background: isActive ? 'rgba(0, 214, 208, 0.12)' : 'transparent',
                      color: isActive ? '#00D6D0' : '#94A3B8',
                      position: 'relative',
                      transition: 'all 0.15s ease',
                      textAlign: 'left',
                      fontWeight: isActive ? 600 : 500,
                      fontSize: '0.84rem'
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive) {
                        e.currentTarget.style.background = 'rgba(255, 255, 255, 0.04)';
                        e.currentTarget.style.color = '#F1F5F9';
                      }
                    }}
                    onMouseLeave={(e) => {
                      if (!isActive) {
                        e.currentTarget.style.background = 'transparent';
                        e.currentTarget.style.color = '#94A3B8';
                      }
                    }}
                  >
                    {isActive && (
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: '6px',
                          bottom: '6px',
                          width: '3px',
                          borderRadius: '0 4px 4px 0',
                          background: '#00D6D0',
                          boxShadow: '0 0 10px rgba(0, 214, 208, 0.6)'
                        }}
                      />
                    )}

                    <IconComponent
                      size={18}
                      style={{
                        flexShrink: 0,
                        color: isActive ? '#00D6D0' : '#94A3B8'
                      }}
                    />

                    {!isCollapsed && (
                      <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {item.label}
                      </span>
                    )}

                    {!isCollapsed && item.badge && (
                      <span
                        style={{
                          fontSize: '0.65rem',
                          fontWeight: 700,
                          padding: '2px 6px',
                          borderRadius: '10px',
                          background:
                            item.badgeVariant === 'danger'
                              ? 'rgba(239, 68, 68, 0.2)'
                              : 'rgba(0, 214, 208, 0.15)',
                          color: item.badgeVariant === 'danger' ? '#EF4444' : '#00D6D0',
                          border: `1px solid ${
                            item.badgeVariant === 'danger'
                              ? 'rgba(239, 68, 68, 0.4)'
                              : 'rgba(0, 214, 208, 0.3)'
                          }`
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* Footer / User Profile summary */}
      <div
        style={{
          padding: isCollapsed ? '12px 6px' : '14px 16px',
          borderTop: '1px solid #24364D',
          background: 'rgba(8, 15, 28, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: isCollapsed ? 'center' : 'space-between'
        }}
      >
        {!isCollapsed && (
          <div style={{ overflow: 'hidden' }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#F1F5F9', whiteSpace: 'nowrap' }}>
              {role === 'superadmin' ? 'Super Admin' : 'Operator'}
            </div>
            <div style={{ fontSize: '0.7rem', color: '#64748B', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#10B981' }} />
              Active Session
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onLogout}
          style={{
            background: 'transparent',
            border: 'none',
            color: '#64748B',
            cursor: 'pointer',
            padding: '6px',
            borderRadius: '6px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'color 0.15s'
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = '#EF4444')}
          onMouseLeave={(e) => (e.currentTarget.style.color = '#64748B')}
          title="Sign Out of NiteOps"
        >
          <LogOut size={16} />
        </button>
      </div>
    </aside>
  );
}

