import React, { useState } from 'react';
import { ShieldCheck } from 'lucide-react';

import MfaPanel from '../components/auth/MfaPanel.jsx';
import DashboardLayout from '../layouts/DashboardLayout.jsx';
import { canAccessRoute, getNavigation } from '../config/navigation.js';
import { getRoleLabel, isValidRole } from '../config/roles.js';
import { useAuth } from '../hooks/useAuth.js';
import DashboardPage from './DashboardPage.jsx';
import LicensesPage from './LicensesPage.jsx';
import NotificationsPage from './NotificationsPage.jsx';
import OrganizationsPage from './OrganizationsPage.jsx';
import ReportsPage from './ReportsPage.jsx';
import ResolutionReviewPage from './ResolutionReviewPage.jsx';
import SlaPoliciesPage from './SlaPoliciesPage.jsx';
import SupportTeamsPage from './SupportTeamsPage.jsx';
import TeamManagementPortalPage from './TeamManagementPortalPage.jsx';
import TicketsPage from './TicketsPage.jsx';
import UsersPage from './UsersPage.jsx';

function AccountSettings({ user }) {
    return (
        <div className="v2-page">
            <div className="v2-page-heading">
                <div>
                    <h1>Account Settings</h1>
                    <p>Review your authenticated account details and security controls.</p>
                </div>
            </div>
            <section className="v2-panel">
                <h2>Account information</h2>
                <dl className="v2-account-details">
                    <dt>Full name</dt>
                    <dd>{user.name || 'Not provided'}</dd>
                    <dt>Username</dt>
                    <dd>{user.username || 'Not provided'}</dd>
                    <dt>Email</dt>
                    <dd>{user.email || 'Not provided'}</dd>
                    <dt>Role</dt>
                    <dd>{getRoleLabel(user.role)}</dd>
                    {(user.role === 'administrator' || user.role === 'team_member') && (
                        <>
                            <dt>Support team</dt>
                            <dd>{user.teamName || 'Assigned team'}</dd>
                        </>
                    )}
                </dl>
                <h2>Multi-factor authentication</h2>
                <MfaPanel />
            </section>
        </div>
    );
}

export default function WorkspacePage() {
    const { user, signOut } = useAuth();
    const [route, setRoute] = useState('overview');
    const [pendingTicketId, setPendingTicketId] = useState('');
    const [pendingCreateTicket, setPendingCreateTicket] = useState(false);

    if (!user || !isValidRole(user.role)) {
        return (
            <main className="v2-auth">
                <p role="alert">Workspace access unavailable.</p>
            </main>
        );
    }

    const activeRoute = canAccessRoute(user.role, route)
        ? route
        : 'overview';

    function navigate(next, ticketId = '', { openCreate = false } = {}) {
        if (canAccessRoute(user.role, next)) {
            setPendingTicketId(ticketId || '');
            setPendingCreateTicket(Boolean(openCreate));
            setRoute(next);
        }
    }

    const active = getNavigation(user.role)
        .flatMap(section => section.items)
        .find(item => item.id === activeRoute);

    let content;

    if (activeRoute === 'overview') {
        content = (
            <DashboardPage
                user={user}
                onNavigate={navigate}
                onCreateTicket={() => navigate('tickets', '', { openCreate: true })}
            />
        );
    } else if (activeRoute === 'organizations' && user.role === 'super_admin') {
        content = <OrganizationsPage />;
    } else if (activeRoute === 'teams' && user.role === 'super_admin') {
        content = <SupportTeamsPage />;
    } else if (activeRoute === 'users' && user.role === 'super_admin') {
        content = <UsersPage />;
    } else if (activeRoute === 'licenses') {
        content = <LicensesPage />;
    } else if (activeRoute === 'tickets') {
        content = (
            <TicketsPage
                key="service-desk"
                initialTicketId={pendingTicketId}
                onClearInitialTicket={() => setPendingTicketId('')}
                initialCreateOpen={pendingCreateTicket}
                onClearInitialCreate={() => setPendingCreateTicket(false)}
            />
        );
    } else if (activeRoute === 'completed-work' && user.role === 'team_member') {
        content = (
            <TicketsPage
                key="completed-work"
                completedWorkMode
                initialTicketId={pendingTicketId}
                onClearInitialTicket={() => setPendingTicketId('')}
            />
        );
    } else if (activeRoute === 'my-team' && user.role === 'administrator') {
        content = (
            <TeamManagementPortalPage
                mode="team"
                onOpenTicket={ticketId => navigate('tickets', ticketId)}
            />
        );
    } else if (activeRoute === 'clients' && user.role === 'administrator') {
        content = (
            <TeamManagementPortalPage
                mode="clients"
                onOpenTicket={ticketId => navigate('tickets', ticketId)}
            />
        );
    } else if (activeRoute === 'resolution-review' && user.role === 'administrator') {
        content = (
            <ResolutionReviewPage
                onOpenTicket={ticketId => navigate('tickets', ticketId)}
            />
        );
    } else if (activeRoute === 'reports') {
        content = <ReportsPage user={user} />;
    } else if (activeRoute === 'sla') {
        content = <SlaPoliciesPage />;
    } else if (activeRoute === 'notifications') {
        content = <NotificationsPage onNavigate={navigate} />;
    } else if (activeRoute === 'settings') {
        content = <AccountSettings user={user} />;
    } else {
        content = (
            <div className="v2-page">
                <section className="v2-panel">
                    <div className="v2-empty-state">
                        <ShieldCheck size={30} />
                        <h2>{active?.label || 'Workspace route unavailable'}</h2>
                        <p>This route is not available for the current role.</p>
                    </div>
                </section>
            </div>
        );
    }

    return (
        <DashboardLayout
            user={user}
            route={activeRoute}
            onNavigate={next => navigate(next)}
            onLogout={signOut}
        >
            {content}
        </DashboardLayout>
    );
}
