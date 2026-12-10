import { apiRequest } from './client.js';

export function login(credentials) {

    return apiRequest('/auth/login', {
        method: 'POST',
        body: credentials
    });
}

export function getSession(signal) {

    return apiRequest('/auth/me', {
        signal
    });
}

export function logout() {

    return apiRequest('/auth/logout', {
        method: 'POST'
    });
}

export function changePassword(credentials) {

    return apiRequest('/auth/change-password', {
        method: 'POST',
        body: credentials
    });
}

export function verifyMfa(payload) {

    return apiRequest('/auth/mfa/verify', {
        method: 'POST',
        body: payload
    });
}

export function getMfaStatus() {

    return apiRequest('/auth/mfa');
}

export function startMfaSetup() {

    return apiRequest('/auth/mfa/setup', {
        method: 'POST',
        body: {}
    });
}

export function enableMfa(code) {

    return apiRequest('/auth/mfa/enable', {
        method: 'POST',
        body: { code }
    });
}

export function disableMfa(proof) {

    return apiRequest('/auth/mfa/disable', {
        method: 'POST',
        body: proof
    });
}

export function regenerateRecoveryCodes(proof) {

    return apiRequest('/auth/mfa/recovery-codes', {
        method: 'POST',
        body: proof
    });
}
