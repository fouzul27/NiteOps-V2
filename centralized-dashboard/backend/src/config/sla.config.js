export const SLA_PRIORITIES = Object.freeze([
    'low',
    'medium',
    'high',
    'critical'
]);

export const DEFAULT_SLA_POLICIES = Object.freeze({
    low: Object.freeze({
        firstResponseMinutes: 240,
        resolutionMinutes: 2880
    }),
    medium: Object.freeze({
        firstResponseMinutes: 120,
        resolutionMinutes: 1440
    }),
    high: Object.freeze({
        firstResponseMinutes: 30,
        resolutionMinutes: 480
    }),
    critical: Object.freeze({
        firstResponseMinutes: 15,
        resolutionMinutes: 240
    })
});

export const SLA_DEFAULTS = Object.freeze({
    warningPercentage: 80,
    pauseOnWaitingClient: true,
    isActive: true
});

export const SLA_MONITOR_CONFIG = Object.freeze({
    intervalMs: 60000,
    batchSize: 200
});

export const SLA_POLICY_LIMITS = Object.freeze({
    minDurationMinutes: 1,
    maxDurationMinutes: 525600,
    minWarningPercentage: 1,
    maxWarningPercentage: 99
});
