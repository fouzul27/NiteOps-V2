import { ApiError, apiRequest } from './client.js';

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

function ticketPath(ticketId, suffix = '') {
    return `/tickets/${encodeURIComponent(ticketId)}${suffix}`;
}

export function listTickets(params = {}, signal) {
    return apiRequest(withQuery('/tickets', params), { signal });
}

export function listOrganizationTickets(
    organizationId,
    params = {},
    signal
) {
    return apiRequest(
        withQuery(
            `/tickets/organization/${encodeURIComponent(organizationId)}`,
            params
        ),
        { signal }
    );
}

export function listTeamTickets(teamId, params = {}, signal) {
    return apiRequest(
        withQuery(
            `/tickets/team/${encodeURIComponent(teamId)}`,
            params
        ),
        { signal }
    );
}

export function createTicket(payload) {
    return apiRequest('/tickets', {
        method: 'POST',
        body: payload
    });
}

export function getTicket(ticketId, signal) {
    return apiRequest(ticketPath(ticketId), { signal });
}

export function updateTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId), {
        method: 'PATCH',
        body: payload
    });
}

export function assignTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/assign'), {
        method: 'PATCH',
        body: payload
    });
}

export function updateTicketStatus(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/status'), {
        method: 'PATCH',
        body: payload
    });
}

export function resolveTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/resolve'), {
        method: 'POST',
        body: payload
    });
}

export function reviewTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/review'), {
        method: 'POST',
        body: payload
    });
}

export function reopenTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/reopen'), {
        method: 'POST',
        body: payload
    });
}

export function closeTicket(ticketId, payload) {
    return apiRequest(ticketPath(ticketId, '/close'), {
        method: 'POST',
        body: payload
    });
}

export function listMessages(ticketId, params = {}, signal) {
    return apiRequest(
        withQuery(ticketPath(ticketId, '/messages'), params),
        { signal }
    );
}

export function createPublicReply(ticketId, message) {
    return apiRequest(ticketPath(ticketId, '/messages'), {
        method: 'POST',
        body: { message }
    });
}

export function createInternalNote(ticketId, message) {
    return apiRequest(ticketPath(ticketId, '/internal-notes'), {
        method: 'POST',
        body: { message }
    });
}

export function listTicketHistory(ticketId, params = {}, signal) {
    return apiRequest(
        withQuery(ticketPath(ticketId, '/history'), params),
        { signal }
    );
}

export function listTicketTimeline(ticketId, params = {}, signal) {
    return apiRequest(
        withQuery(ticketPath(ticketId, '/timeline'), params),
        { signal }
    );
}

export function listAttachments(ticketId, params = {}, signal) {
    return apiRequest(
        withQuery(ticketPath(ticketId, '/attachments'), params),
        { signal }
    );
}

export function uploadAttachments(
    ticketId,
    files,
    { visibility = 'public', messageId } = {}
) {
    const formData = new FormData();
    files.forEach(file => formData.append('files', file));
    formData.set('visibility', visibility);
    if (messageId !== undefined && messageId !== null) {
        formData.set('messageId', messageId);
    }

    return apiRequest(ticketPath(ticketId, '/attachments'), {
        method: 'POST',
        body: formData
    });
}

export async function downloadAttachment(
    ticketId,
    attachmentId,
    signal
) {
    const endpoint = ticketPath(
        ticketId,
        `/attachments/${encodeURIComponent(attachmentId)}/download`
    );
    const url = new URL(`/api${endpoint}`, window.location.origin);

    let response;
    try {
        response = await fetch(url, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { Accept: 'application/octet-stream' },
            signal,
            cache: 'no-store',
            redirect: 'error'
        });
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new ApiError(
            'Unable to connect to NiteOps.',
            0,
            'NETWORK_ERROR'
        );
    }

    if (!response.ok) {
        let data;
        try {
            data = await response.json();
        } catch {
            throw new ApiError(
                'Invalid server response.',
                response.status,
                'INVALID_RESPONSE'
            );
        }

        throw new ApiError(
            data?.message || data?.code?.replaceAll('_', ' ').toLowerCase() || 'Download failed.',
            response.status,
            data?.code || 'API_ERROR',
            data?.errors
        );
    }

    return response.blob();
}
