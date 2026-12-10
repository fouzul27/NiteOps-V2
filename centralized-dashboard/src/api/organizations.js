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

export function listOrganizations(params = {}, signal) {
    return apiRequest(withQuery('/organizations', params), { signal });
}

export function getOrganization(id, signal) {
    return apiRequest(`/organizations/${encodeURIComponent(id)}`, { signal });
}

export function createOrganization(payload) {
    return apiRequest('/organizations', {
        method: 'POST',
        body: payload
    });
}

export function updateOrganization(id, payload) {
    return apiRequest(`/organizations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload
    });
}
