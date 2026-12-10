import {
    cleanupRateLimits,
    cleanupSessions
} from '../services/rate-limit-store.service.js';

let timer = null;
let running = null;

function tick() {
    if (running) return;

    running = Promise.all([
        cleanupRateLimits(),
        cleanupSessions()
    ])
        .catch(error => {
            console.error(
                'Rate limit cleanup failed:',
                error.code || error.name
            );
        })
        .finally(() => {
            running = null;
        });
}

export function startRateLimitCleanup() {
    if (timer) return;

    timer = setInterval(tick, 60000);
    timer.unref();

    tick();
}

export async function stopRateLimitCleanup() {
    if (timer) clearInterval(timer);

    timer = null;

    if (running) await running;
}
