import { apiRequest } from './client.js';

function withQuery(endpoint, params = {}) {
    const query = new URLSearchParams();

    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            query.set(key, String(value));
        }
    });

    const suffix = query.toString();
    return suffix ? `${endpoint}?${suffix}` : endpoint;
}

export function listUsers(params = {}, signal) {
    return apiRequest(withQuery('/users', params), { signal });
}

export function listOrganizationUsers(organizationId, params = {}, signal) {
    return apiRequest(
        withQuery(
            `/users/organization/${encodeURIComponent(organizationId)}`,
            params
        ),
        { signal }
    );
}

export function getUser(id, signal) {
    return apiRequest(`/users/${encodeURIComponent(id)}`, { signal });
}

export function createClient(organizationId, {
    name,
    username,
    email,
    password
}) {
    return apiRequest(
        `/users/organization/${encodeURIComponent(organizationId)}`,
        {
            method: 'POST',
            body: { name, username, email, password }
        }
    );
}

// Team Members are created by the Team Lead inside their own team,
// or by Super Admin specifying a target teamId.
export function createTeamMember(organizationId, {
    name,
    username,
    email,
    password,
    teamId
}) {
    return apiRequest(
        `/users/organization/${encodeURIComponent(organizationId)}/team-members`,
        {
            method: 'POST',
            body: {
                name,
                username,
                email,
                password,
                ...(teamId ? { teamId } : {})
            }
        }
    );
}

export function createTeamLead(payload) {
    return apiRequest('/users/team-leads', {
        method: 'POST',
        body: payload
    });
}

export function updateUser(id, payload) {
    return apiRequest(`/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload
    });
}

export function updateUserStatus(id, payload) {
    return apiRequest(`/users/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: payload
    });
}

export function resetUserPassword(id, payload) {
    return apiRequest(
        `/users/${encodeURIComponent(id)}/reset-password`,
        { method: 'PATCH', body: payload }
    );
}
