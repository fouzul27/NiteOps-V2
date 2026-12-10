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

export function getLicense(organizationId, signal) {
    return apiRequest(
        `/licenses/${encodeURIComponent(organizationId)}`,
        { signal }
    );
}

export function getLicenseHistory(organizationId, params = {}, signal) {
    return apiRequest(
        withQuery(
            `/licenses/${encodeURIComponent(organizationId)}/history`,
            params
        ),
        { signal }
    );
}

export function renewLicense(organizationId, payload) {
    return apiRequest(
        `/licenses/${encodeURIComponent(organizationId)}/renew`,
        { method: 'PATCH', body: payload }
    );
}

export function suspendLicense(organizationId, payload) {
    return apiRequest(
        `/licenses/${encodeURIComponent(organizationId)}/suspend`,
        { method: 'PATCH', body: payload }
    );
}

export function reactivateLicense(organizationId, payload) {
    return apiRequest(
        `/licenses/${encodeURIComponent(organizationId)}/reactivate`,
        { method: 'PATCH', body: payload }
    );
}

export function updateLicenseLimit(organizationId, payload) {
    return apiRequest(
        `/licenses/${encodeURIComponent(organizationId)}/user-limit`,
        { method: 'PATCH', body: payload }
    );
}
