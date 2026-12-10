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
    listNotifications,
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
    clients: Users,
    'completed-work': CheckCircle2,
    'resolution-review': CheckCircle2,
    licenses: KeyRound,
    sla: Clock,
    reports: BarChart3,
    notifications: Bell,
    settings: Settings
};

const SECONDARY_LABELS = {
    'resolution-review': 'Resolution Review',
    'my-team': 'My Team',
    clients: 'Clients',
    licenses: 'Licenses'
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
    const [notifOpen, setNotifOpen] = useState(false);
    const [recentNotifs, setRecentNotifs] = useState([]);
    const [notifLoading, setNotifLoading] = useState(false);
    const [loggingOut, setLoggingOut] = useState(false);
    const [error, setError] = useState('');
    const [unreadCount, setUnreadCount] = useState(0);

    const profileRef = useRef(null);
    const notifRef = useRef(null);
    const mobileToggleRef = useRef(null);
    const sidebarRef = useRef(null);
    const logoutPending = useRef(false);

    const navigation = getNavigation(user.role);

    const active = navigation
        .flatMap(section => section.items)
        .find(item => item.id === route);

    const activeLabel = active?.label || SECONDARY_LABELS[route] || 'Overview';

    const name = user.name || user.username || 'User';

    const initials = name.trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(word => word[0])
        .join('')
        .toUpperCase();

    function navigate(next, ticketId = '') {
        onNavigate(next, ticketId);
        setMobileOpen(false);
        setProfileOpen(false);
        setNotifOpen(false);
    }

    // Unread badge on the bell: poll while visible and refresh on notification events.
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
                // Convenience indicator: ignore transient abort/network errors.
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
        if (!notifOpen) return undefined;
        const controller = new AbortController();
        setNotifLoading(true);
        listNotifications({ page: 1, limit: 5, sortOrder: 'desc' }, controller.signal)
            .then(response => {
                if (!controller.signal.aborted) {
                    const rows = response?.data?.notifications || [];
                    const filtered = user.role === 'client'
                        ? rows.filter(item =>
                            item.notification_type !== 'ticket_internal_note' &&
                            !item.notification_type?.startsWith('license_')
                        )
                        : user.role === 'team_member'
                            ? rows.filter(item => !item.notification_type?.startsWith('license_'))
                            : rows;
                    setRecentNotifs(filtered.slice(0, 5));
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setRecentNotifs([]);
            })
            .finally(() => {
                if (!controller.signal.aborted) setNotifLoading(false);
            });
        return () => controller.abort();
    }, [notifOpen, user.role]);

    useEffect(() => {
        function outside(event) {
            if (!profileRef.current?.contains(event.target)) {
                setProfileOpen(false);
            }
            if (!notifRef.current?.contains(event.target)) {
                setNotifOpen(false);
            }
        }

        function escape(event) {
            if (event.key === 'Escape') {
                setProfileOpen(false);
                setNotifOpen(false);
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
                                const Icon = icons[item.id] || Headset;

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
                        <small>{user.organizationName || 'Service Desk'}</small>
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

                        <nav className="v2-breadcrumb" aria-label="Breadcrumb">
                            <small>{getRoleLabel(user.role)} · NiteOps Service Desk</small>
                            <strong>{activeLabel}</strong>
                        </nav>

                    </div>

                    <div className="v2-topbar-right">

                        <div className="v2-notif-menu-wrap" ref={notifRef}>
                            <button
                                className="v2-icon-button v2-bell"
                                aria-label={
                                    unreadCount > 0
                                        ? `Notifications, ${unreadCount} unread`
                                        : 'Notifications'
                                }
                                aria-expanded={notifOpen}
                                onClick={() => {
                                    setProfileOpen(false);
                                    setNotifOpen(value => !value);
                                }}
                            >
                                <Bell size={20} />
                                {unreadCount > 0 && (
                                    <span className="v2-bell-badge" aria-hidden="true">
                                        {unreadCount > 99 ? '99+' : unreadCount}
                                    </span>
                                )}
                            </button>

                            {notifOpen && (
                                <div className="v2-notif-popover" role="region" aria-label="Recent notifications">
                                    <div className="v2-notif-popover-header">
                                        <strong>Notifications ({unreadCount} unread)</strong>
                                        <button
                                            type="button"
                                            className="v2-link-button"
                                            onClick={() => navigate('notifications')}
                                        >
                                            View all
                                        </button>
                                    </div>
                                    {notifLoading ? (
                                        <div className="niteops-skeleton-group" aria-busy="true">
                                            <span className="niteops-skeleton h-md w-100" />
                                            <span className="niteops-skeleton h-md w-90" />
                                        </div>
                                    ) : recentNotifs.length === 0 ? (
                                        <p className="v2-muted" style={{ margin: '8px 0' }}>
                                            No notifications yet.
                                        </p>
                                    ) : (
                                        <ul className="v2-notif-popover-list">
                                            {recentNotifs.map(item => (
                                                <li key={item.id}>
                                                    <button
                                                        type="button"
                                                        className={`v2-notif-popover-item ${item.is_read ? '' : 'unread'}`}
                                                        onClick={() => navigate(item.ticket_id ? 'tickets' : 'notifications', item.ticket_id || '')}
                                                    >
                                                        <strong>{item.title}</strong>
                                                        <small>{item.message}</small>
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    <div className="v2-notif-popover-footer">
                                        <button
                                            type="button"
                                            className="v2-link-button"
                                            onClick={() => navigate('notifications')}
                                        >
                                            Open notifications center
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="v2-profile" ref={profileRef}>

                            <button
                                className="v2-profile-button"
                                aria-expanded={profileOpen}
                                onClick={() => {
                                    setNotifOpen(false);
                                    setProfileOpen(value => !value);
                                }}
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
                                        Account Settings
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
                    © 2026 NSK Groups · NitechSpark Division · NiteOps Service Desk
                </footer>

            </div>

        </div>
    );
}
