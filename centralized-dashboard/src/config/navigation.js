const ALL = ['super_admin', 'administrator', 'team_member', 'client'];
const STAFF = ['super_admin', 'administrator'];
const SUPER = ['super_admin'];
const LEAD = ['administrator'];
const MEMBER = ['team_member'];

const sections = [
    {
        title: 'Workspace',
        items: [
            { id: 'overview', label: 'Overview', roles: ALL },
            {
                id: 'tickets',
                label: 'Service Desk',
                labels: { team_member: 'My Tickets' },
                roles: ALL
            },
            { id: 'my-team', label: 'My Team', roles: LEAD },
            { id: 'clients', label: 'Clients', roles: LEAD },
            { id: 'resolution-review', label: 'Resolution Review', roles: LEAD },
            { id: 'completed-work', label: 'Completed Work', roles: MEMBER }
        ]
    },
    {
        title: 'Platform Administration',
        items: [
            { id: 'organizations', label: 'Organizations', roles: SUPER },
            { id: 'teams', label: 'Support Teams', roles: SUPER },
            { id: 'users', label: 'User Management', roles: SUPER },
            { id: 'licenses', label: 'Licenses', roles: STAFF },
            { id: 'sla', label: 'SLA Policies', roles: STAFF },
            { id: 'reports', label: 'Reports', roles: STAFF }
        ]
    },
    {
        title: 'Account',
        items: [
            { id: 'notifications', label: 'Notifications', roles: ALL },
            { id: 'settings', label: 'Account Settings', roles: ALL }
        ]
    }
];

export function getNavigation(role) {
    return sections.map(section => ({
        ...section,
        items: section.items
            .filter(item => item.roles.includes(role))
            .map(item => ({
                ...item,
                label: item.labels?.[role] ?? item.label
            }))
    })).filter(section => section.items.length > 0);
}

export function canAccessRoute(role, route) {
    return getNavigation(role).some(section =>
        section.items.some(item => item.id === route)
    );
}