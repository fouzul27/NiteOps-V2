import {
    SLA_MONITOR_CONFIG
} from '../config/sla.config.js';

import {
    scanSlaDeadlines
} from '../services/sla-monitor.service.js';

let timer = null;
let running = null;
let started = false;

function tick() {

    if (!started || running) return;

    running = Promise.resolve()
        .then(() => scanSlaDeadlines())
        .then(result => {

            if (result.skipped) return;

            if (
                result.warnings > 0 ||
                result.breaches > 0 ||
                (result.recoveredNotifications ?? 0) > 0
            ) {
                console.log(
                    '[SLA Monitor]',
                    JSON.stringify(result)
                );
            }
        })
        .catch(error => {

            console.error(
                '[SLA Monitor] Scan failed:',
                error.code || error.name
            );
        })
        .finally(() => {
            running = null;
        });
}

export function startSlaMonitorWorker() {

    if (started) return false;

    started = true;

    timer = setInterval(
        tick,
        SLA_MONITOR_CONFIG.intervalMs
    );

    timer.unref();

    console.log(
        '[SLA Monitor] Worker started'
    );

    tick();

    return true;
}

export async function stopSlaMonitorWorker() {

    started = false;

    if (timer) {
        clearInterval(timer);
        timer = null;
    }

    if (running) {
        await running;
    }

    console.log(
        '[SLA Monitor] Worker stopped'
    );
}
