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

export function listTeams(params = {}, signal) {
    return apiRequest(withQuery('/teams', params), { signal });
}

export function getTeam(teamId, signal) {
    return apiRequest(`/teams/${encodeURIComponent(teamId)}`, { signal });
}

export function createTeam(payload) {
    return apiRequest('/teams', {
        method: 'POST',
        body: payload
    });
}

export function updateTeam(teamId, payload) {
    return apiRequest(`/teams/${encodeURIComponent(teamId)}`, {
        method: 'PATCH',
        body: payload
    });
}

export function updateTeamStatus(teamId, payload) {
    return apiRequest(`/teams/${encodeURIComponent(teamId)}/status`, {
        method: 'PATCH',
        body: payload
    });
}

export function listTeamMembers(teamId, params = {}, signal) {
    return apiRequest(
        withQuery(`/teams/${encodeURIComponent(teamId)}/members`, params),
        { signal }
    );
}

export function getAssignmentCandidates(teamId, signal) {
    return apiRequest(
        `/teams/${encodeURIComponent(teamId)}/assignment-candidates`,
        { signal }
    );
}

export function getTeamWorkload(teamId, signal) {
    return apiRequest(
        `/teams/${encodeURIComponent(teamId)}/workload`,
        { signal }
    );
}

export function createTeamMember(teamId, { name, username, email, password }) {
    return apiRequest(`/teams/${encodeURIComponent(teamId)}/members`, {
        method: 'POST',
        body: { name, username, email, password }
    });
}

export function createTeamClient(teamId, { name, username, email, password }) {
    return apiRequest(`/teams/${encodeURIComponent(teamId)}/clients`, {
        method: 'POST',
        body: { name, username, email, password }
    });
}

