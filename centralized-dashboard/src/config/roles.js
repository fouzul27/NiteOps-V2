export const ROLES = Object.freeze({
    SUPER_ADMIN: 'super_admin',
    // Stored as 'administrator'; presented as "Service Desk Admin".
    ADMINISTRATOR: 'administrator',
    TEAM_MEMBER: 'team_member',
    CLIENT: 'client'
});

export const ROLE_LABELS = Object.freeze({
    [ROLES.SUPER_ADMIN]: 'Super Admin',
    [ROLES.ADMINISTRATOR]: 'Service Desk Admin',
    [ROLES.TEAM_MEMBER]: 'Technician',
    [ROLES.CLIENT]: 'Client'
});

export function isValidRole(role) {
    return Object.values(ROLES).includes(role);
}

export function getRoleLabel(role) {
    return isValidRole(role)
        ? ROLE_LABELS[role]
        : 'Unknown role';
}

// Roles that manage service desk operations and reporting.
export function isManager(role) {
    return role === ROLES.SUPER_ADMIN ||
        role === ROLES.ADMINISTRATOR;
}

// Roles that work tickets on the support side.
export function isSupportStaff(role) {
    return isManager(role) || role === ROLES.TEAM_MEMBER;
}
