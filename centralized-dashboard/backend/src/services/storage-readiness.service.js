import {
    attachmentStorage
} from './storage.service.js';

const SUCCESS_TTL = 15000;
const FAILURE_TTL = 5000;

let cached = null;
let pending = null;

export async function checkStorageReadiness(
    { force = false } = {}
) {
    if (pending) return pending;

    if (
        !force &&
        cached &&
        Date.now() < cached.expiresAt
    ) {
        return cached.ready;
    }

    pending = (async () => {
        try {
            await attachmentStorage.initialize();

            cached = {
                ready: true,
                expiresAt: Date.now() + SUCCESS_TTL
            };

            return true;

        } catch (error) {
            cached = {
                ready: false,
                expiresAt: Date.now() + FAILURE_TTL
            };

            console.error('Attachment storage unavailable', {
                code: error.code || error.name
            });

            return false;
        }
    })();

    try {
        return await pending;
    } finally {
        pending = null;
    }
}
