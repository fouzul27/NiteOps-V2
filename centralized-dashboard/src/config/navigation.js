const ALL = ['super_admin', 'administrator', 'team_member', 'client'];
const STAFF = ['super_admin', 'administrator'];
const SUPER = ['super_admin'];
const MEMBER = ['team_member'];

const sections = [
    {
        title: 'Workspace',
        items: [
            { id: 'overview', label: 'Overview', roles: ALL },
            {
                id: 'tickets',
                label: 'Service Desk',
                labels: {
                    team_member: 'My Tickets',
                    client: 'My Tickets'
                },
                roles: ALL
            },
            { id: 'completed-work', label: 'Completed Work', roles: MEMBER }
        ]
    },
    {
        title: 'Administration',
        items: [
            { id: 'organizations', label: 'Organizations', roles: STAFF },
            { id: 'teams', label: 'Support Teams', roles: STAFF },
            { id: 'users', label: 'User Management', roles: STAFF },
            { id: 'licenses', label: 'Licenses', roles: SUPER },
            { id: 'sla', label: 'SLA Policies', roles: STAFF }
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

// Authorized secondary routes reachable via in-page links/buttons
const SECONDARY_ROUTES = Object.freeze({
    administrator: ['resolution-review', 'my-team', 'clients', 'licenses']
});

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
    if (SECONDARY_ROUTES[role]?.includes(route)) {
        return true;
    }
    return getNavigation(role).some(section =>
        section.items.some(item => item.id === route)
    );
}
