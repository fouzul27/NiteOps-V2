// Login hashing benchmark (no database needed).
//
// Measures the password hashing path that every login attempt goes through,
// using the application's own src/utils/password.js, so the same script gives
// a before/after comparison if the implementation is changed (for example to a
// native bcrypt or argon2 binding).
//
// It reports:
//   * latency of one verification,
//   * throughput when several logins are in flight at once on one process,
//   * how long a bystander task waits for the event loop while they run.
//     (Other users' requests on the same process wait the same way.)
//
// This is a benchmark, not a pass/fail test, and it is intentionally not
// registered as a test:* script. Numbers depend on the CPU; run it on the
// hardware you plan to deploy on.
//
//   node tests/login-hashing-benchmark.js
//   node tests/login-hashing-benchmark.js 1 4 16     (custom burst sizes)

import os from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

import {
    hashPassword,
    verifyPassword
} from '../src/utils/password.js';

const bursts = process.argv.slice(2).map(Number).filter(Number.isInteger);
const burstSizes = bursts.length ? bursts : [1, 4, 16, 64];

const cpu = os.cpus();
console.log(JSON.stringify({
    node: process.version,
    cpu: cpu[0].model.trim(),
    logicalCores: cpu.length
}));

const password = 'correct horse battery staple 42';
const stored = await hashPassword(password);

const samples = [];

for (let i = 0; i < 8; i++) {
    const started = performance.now();
    await verifyPassword(password, stored);
    samples.push(performance.now() - started);
}

samples.sort((a, b) => a - b);

console.log(JSON.stringify({
    test: 'sequential verification',
    n: samples.length,
    minMs: Math.round(samples[0]),
    medianMs: Math.round(samples[Math.floor(samples.length / 2)]),
    maxMs: Math.round(samples[samples.length - 1])
}));

async function burst(count) {
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();

    const waits = [];

    const probe = setInterval(() => {
        const started = performance.now();
        setImmediate(() => waits.push(performance.now() - started));
    }, 20);

    const started = performance.now();

    await Promise.all(
        Array.from({ length: count }, () =>
            verifyPassword(password, stored))
    );

    const elapsedMs = performance.now() - started;

    clearInterval(probe);
    delay.disable();

    waits.sort((a, b) => a - b);

    return {
        test: `${count} concurrent verifications`,
        totalMs: Math.round(elapsedMs),
        verificationsPerSecond: +(count / (elapsedMs / 1000)).toFixed(2),
        eventLoopDelayP99Ms: Math.round(delay.percentile(99) / 1e6),
        eventLoopDelayMaxMs: Math.round(delay.max / 1e6),
        bystanderTicksCompleted: waits.length,
        bystanderMaxWaitMs: waits.length
            ? Math.round(waits[waits.length - 1])
            : null
    };
}

for (const size of burstSizes) {
    console.log(JSON.stringify(await burst(size)));
}

// A login attempt for an account that does not exist still verifies against a
// dummy hash (to keep timing equal), so it costs the same as a real one.
const unknown = performance.now();
await verifyPassword('not-the-password', stored);
console.log(JSON.stringify({
    test: 'attempt for an unknown account (dummy hash)',
    ms: Math.round(performance.now() - unknown)
}));

process.exit(0);
