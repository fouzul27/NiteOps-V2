import { apiRequest } from './client.js';

// GET /api/sla/:organizationId/policies
// Resolves to { data: { policies, access: { licenseStatus, readOnly } } }
export function listSlaPolicies(organizationId, signal) {
    return apiRequest(
        `/sla/${encodeURIComponent(organizationId)}/policies`,
        { signal }
    );
}

export const getSlaPolicies = listSlaPolicies;

// PUT /api/sla/:organizationId/policies/:priority
// payload: { firstResponseMinutes, resolutionMinutes, warningPercentage,
//            pauseOnWaitingClient, isActive }
export function updateSlaPolicy(organizationId, priority, payload) {
    return apiRequest(
        `/sla/${encodeURIComponent(organizationId)}/policies/${encodeURIComponent(priority)}`,
        { method: 'PUT', body: payload }
    );
}
