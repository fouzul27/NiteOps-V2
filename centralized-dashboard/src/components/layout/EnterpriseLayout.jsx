import OrganizationRegistration from '../../modules/organizations/OrganizationRegistration';
import React, { useState } from 'react';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import { CheckCircle2, X, AlertTriangle, Plus } from 'lucide-react';

export default function EnterpriseLayout({
  activeRoute = 'service_desk',
  onRouteChange,
  role = 'superadmin',
  clients = [],
  selectedOrgId = '',
  onSelectOrg,
  searchQuery = '',
  onSearchChange,
  onLogout,
  toastMessage = '',
  // Modals & triggers
  showPasswordModal,
  setShowPasswordModal,
  onPasswordChange,
  currentPwdInput,
  setCurrentPwdInput,
  newPwdInput,
  setNewPwdInput,
  pwdModalMsg,
  showOnboardModal,
  setShowOnboardModal,
  onOnboardSubmit,
  onboardForm,
  setOnboardForm,
  children
}) {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  return (
    <div
      className="enterprise-shell"
      style={{
        display: 'flex',
        minHeight: '100vh',
        background: '#080F1C',
        color: '#F1F5F9',
        fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
      }}
    >
      {/* Toast Notification */}
      {toastMessage && (
        <div
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            zIndex: 200,
            background: '#192B42',
            border: '1px solid #00D6D0',
            color: '#F1F5F9',
            padding: '12px 18px',
            borderRadius: '10px',
            boxShadow: '0 10px 25px rgba(0, 214, 208, 0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            fontSize: '0.85rem',
            fontWeight: 600,
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <CheckCircle2 size={16} color="#00D6D0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Persistent Left Sidebar */}
      <Sidebar
        activeRoute={activeRoute}
        onRouteChange={onRouteChange}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        role={role}
        onLogout={onLogout}
      />

      {/* Main Column */}
      <div
        className="enterprise-main"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          background: '#080F1C'
        }}
      >
        {/* Topbar */}
        <Topbar
          clients={clients}
          selectedOrgId={selectedOrgId}
          onSelectOrg={onSelectOrg}
          searchQuery={searchQuery}
          onSearchChange={onSearchChange}
          role={role}
          onOpenPasswordModal={() => setShowPasswordModal(true)}
          onLogout={onLogout}
        />

        {/* Workspace Content */}
        <main
          className="enterprise-workspace"
          style={{
            flex: 1,
            padding: '24px 28px',
            overflowY: 'auto'
          }}
        >
          {children}
        </main>

        {/* Enterprise Global Footer */}
        <footer
          style={{
            padding: '14px 28px',
            textAlign: 'center',
            fontSize: '0.74rem',
            color: '#64748B',
            borderTop: '1px solid #24364D',
            background: '#0B1423'
          }}
        >
          © 2026 NSK Groups · NitechSpark Division · NiteOps™ Service Desk · All Rights Reserved
        </footer>
      </div>

      {/* ===================================================================== */}
      {/* MODALS                                                                */}
      {/* ===================================================================== */}

      {/* Change Password Modal */}
      {showPasswordModal && (
        <div className="modal-overlay" onClick={() => setShowPasswordModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Change Super Admin Password</h3>
              <button className="btn btn-secondary" style={{ padding: '6px' }} onClick={() => setShowPasswordModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={onPasswordChange}>
              <div className="form-group">
                <label className="form-label">Current Master Password</label>
                <input
                  type="password"
                  className="form-input"
                  value={currentPwdInput}
                  onChange={(e) => setCurrentPwdInput(e.target.value)}
                  required
                />
              </div>
              <div className="form-group">
                <label className="form-label">New Master Password</label>
                <input
                  type="password"
                  className="form-input"
                  value={newPwdInput}
                  onChange={(e) => setNewPwdInput(e.target.value)}
                  required
                />
              </div>
              {pwdModalMsg?.text && (
                <div style={{ fontSize: '0.82rem', marginBottom: '14px', color: pwdModalMsg.isError ? '#f87171' : '#34d399' }}>
                  {pwdModalMsg.text}
                </div>
              )}
              <button type="submit" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }}>
                Update Password
              </button>
            </form>
          </div>
        </div>
      )}

      {role === 'superadmin' && showOnboardModal && (
  <OrganizationRegistration
    onClose={() => setShowOnboardModal(false)}
  />
)}
</div>
  );
}



