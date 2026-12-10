export class ApiError extends Error {

    constructor(message, status, code, errors = []) {

        super(message);

        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.errors = Array.isArray(errors) ? errors : [];
    }
}

export async function apiRequest(
    endpoint,
    {
        method = 'GET',
        body,
        signal,
        headers = {}
    } = {}
) {

    if (
        typeof endpoint !== 'string' ||
        !endpoint.startsWith('/') ||
        endpoint.startsWith('//') ||
        endpoint.includes('\\')
    ) {
        throw new Error('Invalid API endpoint');
    }

    const url = new URL(
        `/api${endpoint}`,
        window.location.origin
    );

    if (
        url.origin !== window.location.origin ||
        !url.pathname.startsWith('/api/')
    ) {
        throw new Error('Invalid API destination');
    }

    const requestHeaders = new Headers(headers);

    requestHeaders.set(
        'Accept',
        'application/json'
    );

    let requestBody;

    if (body instanceof FormData) {

        requestBody = body;

        requestHeaders.delete('Content-Type');

    } else if (body !== undefined) {

        requestHeaders.set(
            'Content-Type',
            'application/json'
        );

        requestBody = JSON.stringify(body);
    }

    let response;

    try {

        response = await fetch(url, {
            method,
            credentials: 'same-origin',
            headers: requestHeaders,
            body: requestBody,
            signal,
            cache: 'no-store',
            redirect: 'error'
        });

    } catch (error) {

        if (error.name === 'AbortError') {
            throw error;
        }

        throw new ApiError(
            'Unable to connect to NiteOps.',
            0,
            'NETWORK_ERROR'
        );
    }

    if (response.status === 204) {
        return null;
    }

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

    if (!response.ok || data?.success === false) {

        if (
            response.status === 401 &&
            typeof window !== 'undefined' &&
            ![
                '/auth/login',
                '/auth/mfa/verify',
                '/auth/session',
                '/auth/logout'
            ].includes(endpoint)
        ) {
            window.dispatchEvent(new CustomEvent('niteops:session-expired'));
        }

        throw new ApiError(
            data?.message || 'Request failed.',
            response.status,
            data?.code || 'API_ERROR',
            data?.errors
        );
    }

    return data;
}