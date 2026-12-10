import React, { useEffect, useRef, useState } from 'react';

import {
    LayoutDashboard,
    Headset,
    Building2,
    Users,
    UsersRound,
    KeyRound,
    Clock,
    BarChart3,
    CheckCircle2,
    Bell,
    Settings,
    LogOut,
    Menu,
    X,
    ChevronLeft,
    ChevronRight,
    ChevronDown
} from 'lucide-react';

import { getNavigation } from '../config/navigation.js';
import { getRoleLabel } from '../config/roles.js';
import {
    getUnreadCount,
    NOTIFICATIONS_CHANGED_EVENT
} from '../api/notifications.js';
import '../styles/dashboard.css';

const icons = {
    overview: LayoutDashboard,
    tickets: Headset,
    organizations: Building2,
    users: Users,
    team: UsersRound,
    teams: UsersRound,
    'my-team': UsersRound,
    'organization-workload': BarChart3,
    clients: Users,
    'completed-work': CheckCircle2,
    'resolution-review': CheckCircle2,
    licenses: KeyRound,
    sla: Clock,
    reports: BarChart3,
    notifications: Bell,
    settings: Settings
};

export default function DashboardLayout({
    user,
    route,
    onNavigate,
    onLogout,
    children
}) {
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [profileOpen, setProfileOpen] = useState(false);
    const [loggingOut, setLoggingOut] = useState(false);
    const [error, setError] = useState('');
    const [unreadCount, setUnreadCount] = useState(0);

    const profileRef = useRef(null);
    const mobileToggleRef = useRef(null);
    const sidebarRef = useRef(null);
    const logoutPending = useRef(false);

    const navigation = getNavigation(user.role);

    const active = navigation
        .flatMap(section => section.items)
        .find(item => item.id === route);

    const name = user.name || user.username || 'User';

    const initials = name.trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(word => word[0])
        .join('')
        .toUpperCase();

    function navigate(next) {
        onNavigate(next);
        setMobileOpen(false);
        setProfileOpen(false);
    }

    // Unread badge on the bell: poll while the tab is visible and
    // refresh straight away when notifications are read elsewhere.
    useEffect(() => {
        let controller = new AbortController();

        async function load() {
            if (document.hidden) return;

            controller.abort();
            controller = new AbortController();

            try {
                const response = await getUnreadCount(controller.signal);
                setUnreadCount(response.data.unreadCount);
            } catch {
                // The badge is a convenience: ignore network, licence
                // and abort errors rather than interrupting the user.
            }
        }

        load();

        const timer = setInterval(load, 60000);
        window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
        document.addEventListener('visibilitychange', load);

        return () => {
            clearInterval(timer);
            window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, load);
            document.removeEventListener('visibilitychange', load);
            controller.abort();
        };
    }, []);

    useEffect(() => {
        function outside(event) {
            if (!profileRef.current?.contains(event.target)) {
                setProfileOpen(false);
            }
        }

        function escape(event) {
            if (event.key === 'Escape') {
                setProfileOpen(false);
                if (mobileOpen) {
                    setMobileOpen(false);
                    mobileToggleRef.current?.focus();
                }
            }
        }

        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', escape);

        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', escape);
        };
    }, [mobileOpen]);

    useEffect(() => {
        if (mobileOpen) {
            sidebarRef.current?.querySelector('button')?.focus();
        }
    }, [mobileOpen]);

    async function logout() {
        if (logoutPending.current) return;

        logoutPending.current = true;
        setLoggingOut(true);
        setError('');

        try {
            await onLogout();
        } catch (err) {
            setError(err.message || 'Unable to sign out.');
        } finally {
            logoutPending.current = false;
            setLoggingOut(false);
        }
    }

    return (
        <div className={`v2-shell ${collapsed ? 'v2-collapsed' : ''}`}>

            {mobileOpen && (
                <button
                    className="v2-overlay"
                    aria-label="Close navigation"
                    onClick={() => {
                        setMobileOpen(false);
                        mobileToggleRef.current?.focus();
                    }}
                />
            )}

            <aside
                ref={sidebarRef}
                id="v2-navigation"
                className={`v2-sidebar ${mobileOpen ? 'v2-mobile-open' : ''}`}
            >
                <div className="v2-sidebar-brand">

                    <button
                        className="v2-brand-button"
                        onClick={() => navigate('overview')}
                        aria-label="NiteOps overview"
                    >
                        <img
                            className="v2-full-logo"
                            src="/niteops-logo-trimmed.png"
                            alt="NiteOps"
                        />
                        <img
                            className="v2-small-logo"
                            src="/niteops-icon.png"
                            alt="NiteOps"
                        />
                    </button>

                    <button
                        className="v2-icon-button v2-mobile-close"
                        aria-label="Close navigation"
                        onClick={() => {
                            setMobileOpen(false);
                            mobileToggleRef.current?.focus();
                        }}
                    >
                        <X size={19} />
                    </button>

                </div>

                <div className="v2-collapse-row">
                    <button
                        className="v2-icon-button"
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-expanded={!collapsed}
                        onClick={() => setCollapsed(value => !value)}
                    >
                        {collapsed
                            ? <ChevronRight size={17} />
                            : <ChevronLeft size={17} />}
                    </button>
                </div>

                <nav className="v2-nav" aria-label="Main navigation">

                    {navigation.map(section => (
                        <section key={section.title}>

                            <h2 className="v2-nav-heading">
                                {section.title}
                            </h2>

                            {section.items.map(item => {
                                const Icon = icons[item.id];

                                return (
                                    <button
                                        key={item.id}
                                        className={`v2-nav-item ${route === item.id ? 'active' : ''}`}
                                        aria-current={route === item.id ? 'page' : undefined}
                                        aria-label={item.label}
                                        title={item.label}
                                        onClick={() => navigate(item.id)}
                                    >
                                        <Icon size={19} />
                                        <span>{item.label}</span>
                                    </button>
                                );
                            })}

                        </section>
                    ))}

                </nav>

                <div className="v2-sidebar-footer">

                    <div className="v2-sidebar-identity">
                        <strong>{getRoleLabel(user.role)}</strong>
                        <small>Authenticated workspace</small>
                    </div>

                    <button
                        className="v2-icon-button"
                        aria-label="Sign out"
                        title="Sign out"
                        onClick={logout}
                        disabled={loggingOut}
                    >
                        <LogOut size={19} />
                    </button>

                </div>

            </aside>

            <div className="v2-main">

                <header className="v2-topbar">

                    <div className="v2-topbar-left">

                        <button
                            ref={mobileToggleRef}
                            className="v2-icon-button v2-mobile-toggle"
                            aria-label="Open navigation"
                            aria-controls="v2-navigation"
                            aria-expanded={mobileOpen}
                            onClick={() => setMobileOpen(true)}
                        >
                            <Menu size={21} />
                        </button>

                        <div className="v2-breadcrumb">
                            <small>Workspace</small>
                            <strong>{active?.label || 'Overview'}</strong>
                        </div>

                    </div>

                    <div className="v2-topbar-right">

                        <button
                            className="v2-icon-button v2-bell"
                            aria-label={
                                unreadCount > 0
                                    ? `Notifications, ${unreadCount} unread`
                                    : 'Notifications'
                            }
                            onClick={() => navigate('notifications')}
                        >
                            <Bell size={20} />
                            {unreadCount > 0 && (
                                <span className="v2-bell-badge" aria-hidden="true">
                                    {unreadCount > 99 ? '99+' : unreadCount}
                                </span>
                            )}
                        </button>

                        <div className="v2-profile" ref={profileRef}>

                            <button
                                className="v2-profile-button"
                                aria-expanded={profileOpen}
                                onClick={() => setProfileOpen(value => !value)}
                            >
                                <span className="v2-avatar">{initials}</span>

                                <span className="v2-profile-text">
                                    <strong>{name}</strong>
                                    <small>{getRoleLabel(user.role)}</small>
                                </span>

                                <ChevronDown size={15} />
                            </button>

                            {profileOpen && (
                                <div className="v2-profile-menu">

                                    <button onClick={() => navigate('settings')}>
                                        <Settings size={16} />
                                        Account settings
                                    </button>

                                    <button
                                        onClick={logout}
                                        disabled={loggingOut}
                                    >
                                        <LogOut size={16} />
                                        {loggingOut ? 'Signing out...' : 'Sign out'}
                                    </button>

                                </div>
                            )}

                        </div>

                    </div>

                </header>

                <main className="v2-workspace">

                    {error && (
                        <div className="v2-workspace-error" role="alert">
                            {error}
                        </div>
                    )}

                    {children}

                </main>

                <footer className="v2-footer">
                    © 2026 NSK Groups · NitechSpark Division · NiteOps
                </footer>

            </div>

        </div>
    );
}