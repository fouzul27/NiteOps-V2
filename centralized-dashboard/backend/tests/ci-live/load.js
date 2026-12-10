// Bounded load run against a live server (see tests/ci-live/common.js).
//
//   1. Login storm: CI_LIVE_STORM_USERS virtual users sign in at the same
//      instant. They retry on 503 AUTH_BUSY, honouring Retry-After with
//      jitter, the way a client should. Then the remaining users sign in at
//      CI_LIVE_LOGIN_RATE per second. The storm is kept bounded on purpose:
//      the login limiters also count the 503 retries (finding M1), so a larger
//      storm just locks users out with 429 and leaves nothing to measure.
//   2. Steady mixed load: each user reads and writes at a think-time pace.
//   3. Throughout, a health probe measures how long a trivial request waits.
//      That is the event-loop stall other users would see.
//
// It also samples the server's CPU and memory (Linux) and the database's write
// counters, which show the per-request cost of rate limiting and sessions.
//
// A CI runner is small and shares its CPU with the server, the database and
// this script. Use the numbers to compare runs and to catch regressions, not as
// absolute capacity. Real capacity needs a production-like environment.
//
// Environment:
//   CI_LIVE_PROFILE    smoke (default) | standard
//   CI_LIVE_VUS, CI_LIVE_DURATION_SEC, CI_LIVE_THINK_MS   override the profile
//   CI_LIVE_STORM_USERS  users signing in simultaneously (default 40)
//   CI_LIVE_LOGIN_RATE   logins per second for everyone else (default 3)
//   CI_LIVE_ENFORCE    "true" turns threshold breaches into a failing exit code

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import {
    PASSWORD,
    api,
    appendSummary,
    percentile,
    readFixtures,
    request,
    sessionCookie,
    sleep,
    startServer,
    writeJson
} from './common.js';

const fixtures = readFixtures();

const profile = process.env.CI_LIVE_PROFILE === 'standard'
    ? 'standard'
    : 'smoke';

const defaults = profile === 'standard'
    ? { vus: 300, durationSec: 120, thinkMs: 2000 }
    : { vus: 60, durationSec: 30, thinkMs: 1500 };

const population = fixtures.loadOrgs * fixtures.loadUsersPerOrg;

const vuCount = Math.min(
    Number(process.env.CI_LIVE_VUS || defaults.vus),
    population
);

const durationSec = Number(
    process.env.CI_LIVE_DURATION_SEC || defaults.durationSec
);

const thinkMs = Number(process.env.CI_LIVE_THINK_MS || defaults.thinkMs);
const enforce = process.env.CI_LIVE_ENFORCE === 'true';

const stormUsers = Math.min(
    Number(process.env.CI_LIVE_STORM_USERS || 40),
    vuCount
);

const loginRate = Number(process.env.CI_LIVE_LOGIN_RATE || 3);

const server = await startServer('load', {
    DB_POOL_MAX: process.env.CI_LIVE_DB_POOL_MAX || '10'
});

const { default: pool } = await import('../../src/config/database.js');

const sorted = values => [...values].sort((a, b) => a - b);
const ms = value => (value === null ? 'n/a' : `${Math.round(value)} ms`);
const exponential = mean => -Math.log(1 - Math.random()) * mean;

// ------------------------------------------------------------- probes

const probe = { phase: 'storm', stop: false, storm: [], ramp: [], steady: [] };

async function runProbe() {
    while (!probe.stop) {
        const started = performance.now();

        try {
            await request({ path: '/api/health', timeoutMs: 10000 });
            probe[probe.phase].push(performance.now() - started);
        } catch {
            probe[probe.phase].push(10000);
        }

        await sleep(100);
    }
}

function readProcess(pid) {
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        const status = readFileSync(`/proc/${pid}/status`, 'utf8');

        return {
            ticks: Number(fields[11]) + Number(fields[12]),
            rssMb: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024
        };
    } catch {
        return null;
    }
}

const resource = { cpu: [], rssMb: [] };

async function sampleResources() {
    let previous = readProcess(server.pid);
    let previousAt = performance.now();

    while (!probe.stop && previous) {
        await sleep(2000);

        const current = readProcess(server.pid);
        const now = performance.now();

        if (!current) break;

        // 100 clock ticks per second on Linux; 100% is one full core.
        resource.cpu.push(
            ((current.ticks - previous.ticks) / 100) /
            ((now - previousAt) / 1000) * 100
        );
        resource.rssMb.push(current.rssMb);

        previous = current;
        previousAt = now;
    }
}

async function databaseSnapshot() {
    try {
        const tables = (await pool.query(`
            SELECT relname,
                   n_tup_ins::bigint AS ins,
                   n_tup_upd::bigint AS upd,
                   n_dead_tup::bigint AS dead,
                   pg_total_relation_size(relid)::bigint AS bytes
            FROM pg_stat_user_tables
            WHERE relname = ANY($1)
        `, [[
            'api_rate_limits', 'sessions', 'tickets',
            'ticket_messages', 'audit_logs', 'notifications'
        ]])).rows;

        let lsn = null;

        try {
            lsn = (await pool.query(
                'SELECT pg_current_wal_lsn()::text AS lsn'
            )).rows[0].lsn;
        } catch {
            // not permitted for this role; WAL volume is then not reported
        }

        return { tables, lsn };
    } catch {
        return null;
    }
}

// -------------------------------------------------------- virtual users

const vus = Array.from({ length: vuCount }, (_, index) => {
    const org = (index % fixtures.loadOrgs) + 1;
    const number = Math.floor(index / fixtures.loadOrgs) + 1;

    return {
        index,
        username: `cilive-l-${org}-${number}`,
        ip: `10.${(index >> 8) & 255}.${index & 255}.1`,
        cookie: null,
        ticketId: null,
        firstStatus: null,
        attempts: 0,
        loginMs: 0,
        failed: false
    };
});

// lockedOut counts users who retried AUTH_BUSY until the per-account or
// per-IP limit (which also counts 503s) answered 429. See finding M1.
const login = { busy: 0, failures: 0, lockedOut: 0 };

async function loginWithRetry(vu) {
    const started = performance.now();

    for (;;) {
        vu.attempts++;

        const response = await request({
            method: 'POST',
            path: '/api/auth/login',
            json: { identifier: vu.username, password: PASSWORD },
            ip: vu.ip,
            timeoutMs: 60000
        });

        if (vu.firstStatus === null) vu.firstStatus = response.status;

        if (response.status === 200) {
            vu.cookie = sessionCookie(response);
            vu.loginMs = performance.now() - started;
            return;
        }

        if (response.status === 503 && vu.attempts < 200) {
            login.busy++;

            const wait = (Number(response.headers['retry-after']) || 3) * 1000;

            await sleep(wait + Math.random() * 1000);
            continue;
        }

        vu.failed = true;
        login.failures++;

        if (response.status === 429) login.lockedOut++;

        console.error(
            `login failed for ${vu.username}: ${response.status} ` +
            response.text.slice(0, 120)
        );

        return;
    }
}

const stats = {
    requests: 0,
    rateLimited: 0,
    serverErrors: 0,
    otherErrors: 0,
    networkErrors: 0
};

const endpoints = new Map();

async function call(vu, name, kind, method, path, json) {
    const entry = endpoints.get(name) ?? { name, kind, ok: 0, latencies: [] };

    endpoints.set(name, entry);

    try {
        const response = await api(vu, method, path, json, { timeoutMs: 60000 });

        stats.requests++;
        entry.latencies.push(response.ms);

        if (response.status >= 200 && response.status < 300) {
            entry.ok++;
        } else if (response.status === 429) {
            stats.rateLimited++;
        } else if (response.status >= 500) {
            stats.serverErrors++;
        } else {
            stats.otherErrors++;
        }

        return response;
    } catch {
        stats.networkErrors++;
        return null;
    }
}

// The opening create happens for every user at the same instant, which is a
// spike rather than steady state. It is reported as its own "burst" row and
// kept out of the steady write latency threshold.
async function createTicket(vu, opening = false) {
    const response = await call(
        vu,
        opening ? 'create ticket (opening burst)' : 'create ticket',
        opening ? 'burst' : 'write',
        'POST', '/api/tickets', {
        subject: `Load test ticket ${vu.index}`,
        description: 'Created by the CI live load run for capacity checks.'
    });

    const data = response?.json?.data;
    const id = (data?.ticket ?? data)?.id;

    if (id) vu.ticketId = id;
}

const actions = [
    [40, vu => call(vu, 'list tickets', 'read', 'GET', '/api/tickets?limit=20')],
    [15, vu => call(vu, 'dashboard summary', 'read', 'GET', '/api/dashboard/summary')],
    [15, vu => call(vu, 'unread notifications', 'read', 'GET', '/api/notifications/unread-count')],
    [10, vu => vu.ticketId
        ? call(vu, 'ticket detail', 'read', 'GET', `/api/tickets/${vu.ticketId}`)
        : createTicket(vu)],
    [12, vu => createTicket(vu)],
    [8, vu => vu.ticketId
        ? call(vu, 'reply to ticket', 'write', 'POST', `/api/tickets/${vu.ticketId}/messages`, {
            message: 'Load test reply.'
        })
        : createTicket(vu)]
];

const totalWeight = actions.reduce((sum, [weight]) => sum + weight, 0);

function chooseAction() {
    let pick = Math.random() * totalWeight;

    for (const [weight, action] of actions) {
        pick -= weight;

        if (pick <= 0) return action;
    }

    return actions[0][1];
}

async function runUser(vu, endAt) {
    await createTicket(vu, true);

    while (performance.now() < endAt) {
        await sleep(exponential(thinkMs));

        if (performance.now() >= endAt) break;

        await chooseAction()(vu);
    }
}

// ----------------------------------------------------------------- run

let exitCode = 0;

try {
    console.log(
        `Profile ${profile}: ${vuCount} users, ${durationSec} s steady, ` +
        `think time ${thinkMs} ms${enforce ? ' (thresholds enforced)' : ''}`
    );

    const probing = runProbe();
    const sampling = sampleResources();

    // Taken before any login so session inserts are counted for the whole run
    // (the steady-phase snapshot below misses them).
    const beforeLogins = await databaseSnapshot();

    // Phase 1a: login storm.
    const stormGroup = vus.slice(0, stormUsers);
    const stormStarted = performance.now();

    await Promise.all(stormGroup.map(loginWithRetry));

    const stormSeconds = (performance.now() - stormStarted) / 1000;

    // Phase 1b: everyone else signs in at a steady pace.
    probe.phase = 'ramp';

    const rampStarted = performance.now();
    const rampLogins = [];

    for (const vu of vus.slice(stormUsers)) {
        rampLogins.push(loginWithRetry(vu));
        await sleep(1000 / loginRate);
    }

    await Promise.all(rampLogins);

    const rampSeconds = (performance.now() - rampStarted) / 1000;
    const active = vus.filter(vu => !vu.failed);

    console.log(
        `Login storm: ${stormGroup.filter(vu => !vu.failed).length}/${stormUsers} ` +
        `signed in after ${stormSeconds.toFixed(1)} s. Paced logins: ` +
        `${vuCount - stormUsers} users in ${rampSeconds.toFixed(1)} s. ` +
        `${active.length}/${vuCount} signed in, ${login.busy} AUTH_BUSY responses, ` +
        `${login.lockedOut} locked out by 429`
    );

    // Phase 2: steady load.
    probe.phase = 'steady';

    const before = await databaseSnapshot();
    const steadyStarted = performance.now();
    const endAt = steadyStarted + durationSec * 1000;

    await Promise.all(active.map(vu => runUser(vu, endAt)));

    const steadySeconds = (performance.now() - steadyStarted) / 1000;

    await sleep(1500);

    const after = await databaseSnapshot();

    probe.stop = true;
    await Promise.all([probing, sampling]);

    // ------------------------------------------------------------ report

    const readLatencies = sorted(
        [...endpoints.values()]
            .filter(entry => entry.kind === 'read')
            .flatMap(entry => entry.latencies)
    );

    const writeLatencies = sorted(
        [...endpoints.values()]
            .filter(entry => entry.kind === 'write')
            .flatMap(entry => entry.latencies)
    );

    const errors = stats.rateLimited + stats.serverErrors +
        stats.otherErrors + stats.networkErrors;

    const errorRate = stats.requests + stats.networkErrors > 0
        ? errors / (stats.requests + stats.networkErrors)
        : 1;

    const stormProbe = sorted(probe.storm);
    const steadyProbe = sorted(probe.steady);
    const loginTimes = sorted(active.map(vu => vu.loginMs));
    const firstBusy = stormGroup.filter(vu => vu.firstStatus === 503).length;

    const cpu = resource.cpu;
    const rss = resource.rssMb;

    const tableDelta = (name, base = before) => {
        const a = base?.tables.find(row => row.relname === name);
        const b = after?.tables.find(row => row.relname === name);

        return a && b
            ? {
                inserts: Number(b.ins) - Number(a.ins),
                updates: Number(b.upd) - Number(a.upd),
                deadTuples: Number(b.dead),
                megabytes: Number(b.bytes) / 1048576
            }
            : null;
    };

    let walBytes = null;

    if (before?.lsn && after?.lsn) {
        try {
            walBytes = Number((await pool.query(
                'SELECT pg_wal_lsn_diff($1::pg_lsn, $2::pg_lsn)::bigint AS bytes',
                [after.lsn, before.lsn]
            )).rows[0].bytes);
        } catch {
            walBytes = null;
        }
    }

    const results = {
        profile,
        users: vuCount,
        steadySeconds,
        stormSeconds,
        rampSeconds,
        stormUsers,
        login: {
            signedIn: active.length,
            failed: login.failures,
            lockedOutBy429: login.lockedOut,
            authBusyResponses: login.busy,
            stormUsersWhoseFirstAttemptWas503: firstBusy,
            p50: percentile(loginTimes, 50),
            p95: percentile(loginTimes, 95),
            max: loginTimes.at(-1) ?? null
        },
        probe: {
            stormP95: percentile(stormProbe, 95),
            stormMax: stormProbe.at(-1) ?? null,
            rampMax: sorted(probe.ramp).at(-1) ?? null,
            steadyP95: percentile(steadyProbe, 95),
            steadyP99: percentile(steadyProbe, 99),
            steadyMax: steadyProbe.at(-1) ?? null
        },
        steady: {
            requests: stats.requests,
            requestsPerSecond: stats.requests / steadySeconds,
            rateLimited: stats.rateLimited,
            serverErrors: stats.serverErrors,
            otherErrors: stats.otherErrors,
            networkErrors: stats.networkErrors,
            errorRate,
            readP50: percentile(readLatencies, 50),
            readP95: percentile(readLatencies, 95),
            writeP50: percentile(writeLatencies, 50),
            writeP95: percentile(writeLatencies, 95)
        },
        server: {
            cpuAveragePercent: cpu.length
                ? cpu.reduce((a, b) => a + b, 0) / cpu.length
                : null,
            cpuMaxPercent: cpu.length ? Math.max(...cpu) : null,
            rssMaxMb: rss.length ? Math.max(...rss) : null
        },
        database: {
            apiRateLimits: tableDelta('api_rate_limits'),
            sessions: tableDelta('sessions', beforeLogins),
            walBytes,
            walBytesPerRequest: walBytes !== null && stats.requests
                ? walBytes / stats.requests
                : null
        },
        endpoints: [...endpoints.values()].map(entry => {
            const latencies = sorted(entry.latencies);

            return {
                name: entry.name,
                kind: entry.kind,
                count: latencies.length,
                ok: entry.ok,
                p50: percentile(latencies, 50),
                p95: percentile(latencies, 95),
                p99: percentile(latencies, 99)
            };
        })
    };

    const thresholds = [
        ['Every user could sign in', login.failures === 0],
        ['Error rate under 0.5%', errorRate < 0.005],
        ['No 429 for well-behaved clients', stats.rateLimited === 0],
        ['Read p95 under 500 ms', (results.steady.readP95 ?? Infinity) < 500],
        ['Write p95 under 1000 ms', (results.steady.writeP95 ?? Infinity) < 1000],
        ['Health probe p99 under 500 ms during steady load',
            (results.probe.steadyP99 ?? Infinity) < 500]
    ];

    const breached = thresholds.filter(([, ok]) => !ok);

    results.thresholds = thresholds.map(([name, ok]) => ({ name, ok }));

    writeJson('load.json', results);

    const perRequest = (delta, key) => delta && stats.requests
        ? (delta[key] / stats.requests).toFixed(2)
        : 'n/a';

    const markdown = [
        `### load (${profile}: ${vuCount} users, ${durationSec} s steady)`,
        '',
        'CI runner numbers: use them to compare runs, not as absolute capacity.',
        '',
        '| Phase | Result |',
        '| --- | --- |',
        `| Login storm | ${stormUsers} users at once: ${firstBusy} got 503 on the first ` +
            `attempt, all settled after ${stormSeconds.toFixed(1)} s. The other ` +
            `${vuCount - stormUsers} signed in at ${loginRate}/s in ` +
            `${rampSeconds.toFixed(1)} s. ${active.length}/${vuCount} signed in overall; ` +
            `${login.busy} AUTH_BUSY responses in total; ` +
            `${login.lockedOut} users locked out by 429 while retrying (M1) |`,
        `| Login time (with retries) | p50 ${ms(results.login.p50)}, ` +
            `p95 ${ms(results.login.p95)}, max ${ms(results.login.max)} |`,
        `| Health probe during the storm | p95 ${ms(results.probe.stormP95)}, ` +
            `max ${ms(results.probe.stormMax)} (paced logins: max ${ms(results.probe.rampMax)}) |`,
        `| Health probe during steady load | p95 ${ms(results.probe.steadyP95)}, ` +
            `p99 ${ms(results.probe.steadyP99)}, max ${ms(results.probe.steadyMax)} |`,
        `| Steady load | ${stats.requests} requests, ` +
            `${results.steady.requestsPerSecond.toFixed(1)} req/s, error rate ` +
            `${(errorRate * 100).toFixed(2)}% (429: ${stats.rateLimited}, 5xx: ` +
            `${stats.serverErrors}, other: ${stats.otherErrors}, network: ` +
            `${stats.networkErrors}) |`,
        `| Reads | p50 ${ms(results.steady.readP50)}, p95 ${ms(results.steady.readP95)} |`,
        `| Writes | p50 ${ms(results.steady.writeP50)}, p95 ${ms(results.steady.writeP95)} |`,
        `| Server process | ${results.server.cpuAveragePercent === null
            ? 'CPU and memory not sampled (needs Linux /proc)'
            : `CPU average ${results.server.cpuAveragePercent.toFixed(0)}%, max ` +
              `${results.server.cpuMaxPercent.toFixed(0)}% of one core; memory max ` +
              `${results.server.rssMaxMb.toFixed(0)} MB`} |`,
        `| Rate-limit table | ${perRequest(results.database.apiRateLimits, 'updates')} ` +
            `updates per request; ${results.database.apiRateLimits?.deadTuples ?? 'n/a'} ` +
            `dead tuples afterwards |`,
        `| Sessions table | ${results.database.sessions?.inserts ?? 'n/a'} rows ` +
            `inserted over the whole run (one per login), ` +
            `${results.database.sessions?.megabytes?.toFixed(1) ?? 'n/a'} MB |`,
        `| WAL | ${walBytes === null ? 'n/a' : `${(walBytes / 1048576).toFixed(1)} MB, ` +
            `${results.database.walBytesPerRequest.toFixed(0)} bytes per request`} |`,
        '',
        '| Endpoint | Kind | Count | OK | p50 | p95 | p99 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...results.endpoints.map(entry =>
            `| ${entry.name} | ${entry.kind} | ${entry.count} | ${entry.ok} | ` +
            `${ms(entry.p50)} | ${ms(entry.p95)} | ${ms(entry.p99)} |`),
        '',
        '| Threshold | Result |',
        '| --- | --- |',
        ...results.thresholds.map(item =>
            `| ${item.name} | ${item.ok ? 'PASS' : enforce ? 'FAIL' : 'WARN'} |`)
    ].join('\n');

    console.log(`\n${markdown}`);
    appendSummary(markdown);

    if (breached.length) {
        console.log(
            `\n${breached.length} threshold(s) breached` +
            (enforce ? ': failing the run.' : ' (report only; set CI_LIVE_ENFORCE=true to fail).')
        );

        if (enforce) exitCode = 1;
    }
} catch (error) {
    console.error(error);
    exitCode = 1;
} finally {
    probe.stop = true;
    await server.stop();
    await pool.end();
}

process.exit(exitCode);
