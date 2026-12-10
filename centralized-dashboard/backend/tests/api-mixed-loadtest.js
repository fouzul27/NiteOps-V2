import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

process.env.NODE_ENV = 'development';
process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'niteops_loadtest_v2';
process.env.DB_MIGRATION_MODE = 'false';

const { default: pool } =
    await import('../src/config/database.js');

const { hashPassword } =
    await import('../src/utils/password.js');

const BASE = 'http://127.0.0.1:5051';

const metrics = [];
const sessions = [];

let databaseVerified = false;
let initialTicketCount;
let initialMixedCount;

function percentile(values, p) {

    const sorted = [...values].sort((a, b) => a - b);

    return sorted[
        Math.max(0, Math.ceil(sorted.length * p) - 1)
    ];
}

function report() {

    const groups = new Map();

    for (const item of metrics) {

        if (!groups.has(item.name)) {
            groups.set(item.name, []);
        }

        groups.get(item.name).push(item);
    }

    console.table(
        [...groups.entries()].map(([name, items]) => {

            const times = items.map(item => item.ms);

            return {
                endpoint: name,
                requests: items.length,
                passed: items.filter(i => i.ok).length,
                failed: items.filter(i => !i.ok).length,
                avgMs: Number((
                    times.reduce((a, b) => a + b, 0) /
                    times.length
                ).toFixed(2)),
                p95Ms: Number(
                    percentile(times, 0.95).toFixed(2)
                ),
                maxMs: Number(Math.max(...times).toFixed(2))
            };
        })
    );
}

async function request(
    name,
    endpoint,
    options = {},
    expected = 200
) {

    const started = performance.now();

    let ok = false;

    try {

        const response = await fetch(
            `${BASE}${endpoint}`,
            {
                ...options,
                signal: AbortSignal.timeout(30000)
            }
        );

        const body = await response.json();

        assert.equal(
            response.status,
            expected,
            `${name}: unexpected HTTP ${response.status}`
        );

        if (expected === 200 || expected === 201) {
            assert.equal(body.success, true);
        }

        ok = true;

        return { response, body };

    } finally {

        metrics.push({
            name,
            ms: performance.now() - started,
            ok
        });
    }
}

async function login(user, password) {

    const { response, body } = await request(
        'POST login',
        '/api/auth/login',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: BASE
            },
            body: JSON.stringify({
                identifier: user.username,
                password
            })
        }
    );

    const session = response.headers
        .getSetCookie()
        .find(value =>
            value.startsWith('niteops_session=')
        );

    assert.ok(session);

    const cookie = session.split(';')[0];

    sessions.push({
        ...user,
        cookie
    });

    assert.equal(body.user.id, user.id);
    assert.equal(body.user.role, user.role);

    assert.equal(
        body.user.organizationId ?? null,
        user.organization_id ?? null
    );

    assert.match(session, /HttpOnly/i);
    assert.match(session, /SameSite=Strict/i);
}

async function batch(items, size, action) {

    for (let i = 0; i < items.length; i += size) {

        const results = await Promise.allSettled(
            items.slice(i, i + size).map(action)
        );

        const errors = results.filter(
            result => result.status === 'rejected'
        );

        if (errors.length) {
            throw errors[0].reason;
        }
    }
}

const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));


async function runMixedWorkload() {

    console.log('\n===== MIXED WORKLOAD =====');

    assert.equal(sessions.length, 150);

    const identity = (await pool.query(`
        SELECT current_database() AS database
    `)).rows[0];

    assert.equal(identity.database, 'niteops_loadtest_v2');

    const prefix = `MIXED-V2-${randomBytes(8).toString('hex')}`;

    const clients = sessions.filter(
        s => s.role === 'client'
    );

    const administrators = sessions.filter(
        s => s.role === 'administrator'
    );

    const created = new Set();

    const metricStart = metrics.length;

    const started = performance.now();

    const deadline = started + 300000;

    let completed = 0;
    let failed = 0;
    let active = 0;
    let peak = 0;

    async function call(
        user, name, path,
        method = 'GET',
        payload,
        expected = 200
    ) {

        active++;
        peak = Math.max(peak, active);

        try {

            const result = await request(
                `${method} ${name}`,
                `/api${path}`,
                {
                    method,
                    headers: {
                        Cookie: user.cookie,
                        Origin: BASE,
                        'Content-Type': 'application/json'
                    },
                    ...(payload === undefined
                        ? {}
                        : { body: JSON.stringify(payload) })
                },
                expected
            );

            return result.body.data;

        } finally {
            active--;
        }
    }

    async function currentTicket(id) {

        const result = await pool.query(`
            SELECT id, version, status, organization_id
            FROM tickets
            WHERE id = $1
              AND subject LIKE $2
        `, [id, `${prefix}%`]);

        assert.equal(result.rowCount, 1);

        return result.rows[0];
    }

    async function workflow(client, index) {

        const admin = administrators.find(
            s => s.organization_id === client.organization_id
        );

        assert.ok(admin);

        const subject = `${prefix}-${index}`;

        await call(
            client,
            'ticket creation',
            '/tickets',
            'POST',
            {
                subject,
                description: 'Synthetic mixed workload support request.',
                priority: 'medium',
                impact: 'medium'
            },
            201
        );

        const inserted = await pool.query(`
            SELECT id, organization_id
            FROM tickets
            WHERE subject = $1
        `, [subject]);

        assert.equal(inserted.rowCount, 1);

        const ticket = inserted.rows[0];

        assert.equal(
            ticket.organization_id,
            client.organization_id
        );

        const id = ticket.id;

        created.add(id);

        const path = `/tickets/${id}`;

        async function change(name, suffix, method, payload, status) {

            const before = await currentTicket(id);

            await call(
                admin,
                name,
                `${path}${suffix}`,
                method,
                {
                    ...payload,
                    version: before.version
                }
            );

            const after = await currentTicket(id);

            assert.equal(after.status, status);

            assert.ok(after.version > before.version);
        }

        await change(
            'ticket assignment',
            '/assign',
            'PATCH',
            { administratorId: admin.id },
            'assigned'
        );

        await change(
            'ticket progress',
            '/status',
            'PATCH',
            { status: 'in_progress' },
            'in_progress'
        );

        await change(
            'ticket update',
            '',
            'PATCH',
            { priority: 'high' },
            'in_progress'
        );

        await call(
            client,
            'public reply',
            `${path}/messages`,
            'POST',
            { message: 'Synthetic client reply.' },
            201
        );

        const note = `PRIVATE-NOTE-${prefix}-${index}`;

        await call(
            admin,
            'internal note',
            `${path}/internal-notes`,
            'POST',
            { message: note },
            201
        );

        const visible = await call(
            client,
            'client messages',
            `${path}/messages`
        );

        assert.ok(
            !JSON.stringify(visible).includes(note),
            'Internal note exposed to client'
        );

        const foreign = clients.find(
            s => s.organization_id !== client.organization_id
        );

        assert.ok(foreign);

        const denied = await fetch(
            `${BASE}/api${path}`,
            {
                headers: { Cookie: foreign.cookie },
                signal: AbortSignal.timeout(10000)
            }
        );

        await denied.text();

        assert.ok(
            [403, 404].includes(denied.status),
            'Cross-organization access violation'
        );

        await change(
            'ticket waiting',
            '/status',
            'PATCH',
            { status: 'waiting_client' },
            'waiting_client'
        );

        await change(
            'ticket resume',
            '/status',
            'PATCH',
            { status: 'in_progress' },
            'in_progress'
        );

        await change(
            'ticket resolution',
            '/resolve',
            'POST',
            { resolution: 'Synthetic issue resolved.' },
            'resolved'
        );

        await change(
            'ticket reopening',
            '/reopen',
            'POST',
            { reason: 'Synthetic reopening verification.' },
            'reopened'
        );

        await change(
            'reopened ticket progress',
            '/status',
            'PATCH',
            { status: 'in_progress' },
            'in_progress'
        );

        await change(
            'ticket final resolution',
            '/resolve',
            'POST',
            { resolution: 'Synthetic final resolution.' },
            'resolved'
        );

        await change(
            'ticket closure',
            '/close',
            'POST',
            { reason: 'Synthetic workflow completed.' },
            'closed'
        );

        completed++;
    }

    const reads = [
        ['ticket listing', '/tickets?page=1&limit=20'],
        ['dashboard summary', '/dashboard/summary'],
        ['notifications', '/notifications'],
        ['unread notifications', '/notifications/unread-count']
    ];

    const monitor = setInterval(() => {

        console.log({
            elapsedSeconds: Math.round(
                (performance.now() - started) / 1000
            ),
            created: created.size,
            completed,
            failed,
            activeRequests: active,
            peakRequests: peak
        });

    }, 15000);

    try {

        await Promise.allSettled(
            sessions.map(async (user, index) => {

                try {

                    await sleep(index * 40);

                    if (user.role === 'client') {
                        await workflow(user, index);
                    }

                    let iteration = index;

                    while (
                        performance.now() < deadline &&
                        failed === 0
                    ) {

                        const [name, path] =
                            reads[iteration++ % reads.length];

                        await call(user, name, path);

                        await sleep(
                            3000 + Math.random() * 2000
                        );
                    }

                } catch (error) {

                    failed++;

                    console.error(
                        'WORKLOAD FAILURE:',
                        error.message
                    );
                }
            })
        );

    } finally {
        clearInterval(monitor);
    }

    const workloadMetrics = metrics.slice(metricStart);

    const groups = new Map();

    for (const item of workloadMetrics) {

        if (!groups.has(item.name)) {
            groups.set(item.name, []);
        }

        groups.get(item.name).push(item);
    }

    const results = [...groups.entries()].map(
        ([name, items]) => {

            const p95 = percentile(
                items.map(item => item.ms),
                0.95
            );

            const target = name.includes('dashboard')
                ? 750
                : name.startsWith('GET')
                    ? 500
                    : 1000;

            return {
                operation: name,
                requests: items.length,
                failed: items.filter(i => !i.ok).length,
                p95Ms: Number(p95.toFixed(2)),
                targetMs: target,
                passed: p95 <= target
            };
        }
    );

    console.table(results);

    const stored = (await pool.query(`
        SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (
                WHERE status = 'closed'
            )::int AS closed
        FROM tickets
        WHERE subject LIKE $1
    `, [`${prefix}%`])).rows[0];

    console.log({
        simulatedUsers: sessions.length,
        requests: workloadMetrics.length,
        failedWorkflows: failed,
        completedWorkflows: completed,
        peakSimultaneousRequests: peak,
        stored
    });

    assert.equal(failed, 0);
    assert.equal(completed, clients.length);
    assert.equal(stored.total, clients.length);
    assert.equal(stored.closed, clients.length);

    assert.ok(results.every(r => r.passed));

    assert.equal(
        workloadMetrics.filter(item => !item.ok).length,
        0
    );

    console.log('PASS: Mixed workload acceptance');
}

async function runLoadStage(name, concurrency, seconds) {

    console.log(`\n===== ${name} =====`);
    console.log('Concurrent users:', concurrency);
    console.log('Duration:', seconds, 'seconds');

    const selected = [];

    for (const role of ['super_admin', 'administrator']) {

        const user = sessions.find(s => s.role === role);

        if (user && selected.length < concurrency) {
            selected.push(user);
        }
    }

    for (const user of sessions) {

        if (selected.length >= concurrency) break;

        if (!selected.includes(user)) {
            selected.push(user);
        }
    }

    assert.equal(selected.length, concurrency);

    const offset = metrics.length;
    const started = performance.now();
    const deadline = started + seconds * 1000;

    const failures = [];

    const endpoints = [
        ['GET tickets', '/api/tickets?page=1&limit=20'],
        ['GET tickets', '/api/tickets?page=1&limit=20'],
        ['GET dashboard summary', '/api/dashboard/summary'],
        ['GET notifications', '/api/notifications'],
        ['GET unread count', '/api/notifications/unread-count'],
        ['GET session', '/api/auth/me']
    ];

    let activeRequests = 0;
    let peakActiveRequests = 0;

    const monitor = setInterval(() => {

        console.log(JSON.stringify({
            stage: name,
            elapsedSeconds: Math.round(
                (performance.now() - started) / 1000
            ),
            completedRequests: metrics.length - offset,
            activeRequests,
            peakActiveRequests,
            failures: failures.length
        }));

    }, 15000);

    try {

        await Promise.all(selected.map(async (user, index) => {

            await sleep(index / concurrency * 3000);

            let iteration = index;

            while (performance.now() < deadline) {

                const [label, endpoint] =
                    endpoints[iteration++ % endpoints.length];

                activeRequests++;

                peakActiveRequests = Math.max(
                    peakActiveRequests,
                    activeRequests
                );

                try {

                    await request(
                        label,
                        endpoint,
                        {
                            headers: {
                                Cookie: user.cookie
                            }
                        }
                    );

                } catch (error) {

                    failures.push({
                        endpoint: label,
                        error: error.message
                    });

                } finally {

                    activeRequests--;
                }

                if (failures.length >= 20) break;

                await sleep(
                    3000 + Math.random() * 2000
                );
            }
        }));

    } finally {

        clearInterval(monitor);
    }

    const records = metrics.slice(offset);

    assert.ok(records.length > 0);

    const elapsed =
        (performance.now() - started) / 1000;

    const passed =
        records.filter(record => record.ok).length;

    const successRate =
        passed / records.length * 100;

    const groups = new Map();

    for (const record of records) {

        if (!groups.has(record.name)) {
            groups.set(record.name, []);
        }

        groups.get(record.name).push(record);
    }

    const results = [...groups].map(([endpoint, rows]) => {

        const times = rows.map(row => row.ms);

        return {
            endpoint,
            requests: rows.length,
            failures: rows.filter(row => !row.ok).length,
            p50Ms: Number(
                percentile(times, 0.50).toFixed(2)
            ),
            p95Ms: Number(
                percentile(times, 0.95).toFixed(2)
            ),
            p99Ms: Number(
                percentile(times, 0.99).toFixed(2)
            ),
            maxMs: Number(
                Math.max(...times).toFixed(2)
            )
        };
    });

    console.table(results);

    console.table([{
        stage: name,
        users: concurrency,
        requests: records.length,
        passed,
        failed: records.length - passed,
        successRate: Number(successRate.toFixed(3)),
        requestsPerSecond: Number(
            (records.length / elapsed).toFixed(2)
        ),
        peakActiveRequests
    }]);

    if (failures.length) {
        console.table(failures.slice(0, 10));
    }

    assert.ok(
        successRate >= 99.9,
        'Request success target not achieved'
    );

    for (const result of results) {

        const target =
            result.endpoint.includes('dashboard')
                ? 750
                : 500;

        assert.ok(
            result.p95Ms <= target,
            `${result.endpoint} exceeded p95 target`
        );
    }

    console.log(`PASS: ${name}`);
}

async function verifyApis(user) {

    const headers = {
        Cookie: user.cookie
    };

    await request(
        'GET session',
        '/api/auth/me',
        { headers }
    );

    await request(
        'GET tickets',
        '/api/tickets?page=1&limit=20',
        { headers }
    );

    await request(
        'GET dashboard summary',
        '/api/dashboard/summary',
        { headers }
    );

    await request(
        'GET notifications',
        '/api/notifications',
        { headers }
    );

    await request(
        'GET unread count',
        '/api/notifications/unread-count',
        { headers }
    );
}

try {

    console.log('\n===== DATABASE SAFETY =====');

    const identity = (await pool.query(`
        SELECT current_database() AS database,
               current_user AS username,
               host(inet_server_addr()) AS address
    `)).rows[0];

    assert.equal(identity.database, 'niteops_loadtest_v2');
    assert.equal(identity.username, 'niteops_runtime');

    assert.ok(
        ['127.0.0.1', '::1'].includes(identity.address)
    );

    const ticketBaseline = (await pool.query(`
        SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (
                WHERE subject NOT LIKE 'MIXED-V2-%'
            )::int AS original,
            COUNT(*) FILTER (
                WHERE subject LIKE 'MIXED-V2-%'
            )::int AS mixed,
            COUNT(*) FILTER (
                WHERE subject LIKE 'MIXED-V2-%'
                  AND status = 'closed'
            )::int AS closed,
            (SELECT COUNT(*)::int
             FROM schema_migrations) AS migrations
        FROM tickets
    `)).rows[0];

    assert.equal(ticketBaseline.migrations, 18);
    assert.equal(ticketBaseline.original, 900);
    assert.equal(ticketBaseline.mixed, ticketBaseline.closed);
    assert.equal(
        ticketBaseline.total,
        ticketBaseline.original + ticketBaseline.mixed
    );
    assert.equal(ticketBaseline.mixed % 140, 0);

    console.table([ticketBaseline]);
    initialTicketCount = ticketBaseline.total;
    initialMixedCount = ticketBaseline.mixed;

    const baseline = (await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
                  AND status = 'active'
            ) AS test_users,
            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username NOT LIKE 'loadtest-v2-%'
                  AND status = 'active'
            ) AS original_users,
            (
                SELECT COUNT(*)::int
                FROM sessions
                WHERE revoked_at IS NULL
            ) AS sessions,
            (
                SELECT COUNT(*)::int
                FROM tickets
            ) AS tickets,
            (
                SELECT COUNT(*)::int
                FROM attachment_upload_tracking
            ) AS recovery
    `)).rows[0];

    assert.deepEqual(baseline, {
        test_users: 150,
        original_users: 0,
        sessions: 0,
        tickets: initialTicketCount,
        recovery: 71
    });

    const preserved = (await pool.query(`
        SELECT
            COUNT(*) FILTER (
                WHERE subject NOT LIKE 'MIXED-V2-%'
            )::int AS original,
            COUNT(*) FILTER (
                WHERE subject LIKE 'MIXED-V2-%'
            )::int AS mixed,
            COUNT(*) FILTER (
                WHERE subject LIKE 'MIXED-V2-%'
                  AND status = 'closed'
            )::int AS closed
        FROM tickets
    `)).rows[0];

    assert.deepEqual(preserved, {
        original: 900,
        mixed: initialMixedCount,
        closed: initialMixedCount
    });

    console.table([preserved]);

    databaseVerified = true;
    console.log('PASS: Previous workload preserved');

    console.log('PASS: Isolated database and fixtures');

    await request('Readiness', '/api/ready');

    console.log('PASS: HTTP server readiness');

    const users = (await pool.query(`
        SELECT id, username, role, organization_id
        FROM users
        WHERE username LIKE 'loadtest-v2-%'
          AND status = 'active'
        ORDER BY username
    `)).rows;

    assert.equal(users.length, 150);

    const password = randomBytes(24).toString('hex');

    const hash = await hashPassword(password);

    const rotated = await pool.query(`
        UPDATE users
        SET password_hash = $1,
            updated_at = NOW()
        WHERE username LIKE 'loadtest-v2-%'
    `, [hash]);

    assert.equal(rotated.rowCount, 150);

    console.log('PASS: Private synthetic credentials');

    console.log('\n===== AUTHENTICATE 150 USERS =====');

    const loginStarted = performance.now();

    await batch(users, 4, async user => {

        await login(user, password);

        if (sessions.length % 10 === 0) {
            console.log(
                `Authenticated ${sessions.length}/150`
            );
        }
    });

    assert.equal(sessions.length, 150);

    assert.equal(
        new Set(sessions.map(s => s.cookie)).size,
        150
    );

    console.log(
        'Authentication duration:',
        ((performance.now() - loginStarted) / 1000)
            .toFixed(2),
        'seconds'
    );

    const active = (await pool.query(`
        SELECT COUNT(*)::int AS total
        FROM sessions
        WHERE revoked_at IS NULL
          AND expires_at > NOW()
    `)).rows[0];

    assert.equal(active.total, 150);

    console.log('PASS: 150 distinct active sessions');

    console.log('\n===== ROLE DISTRIBUTION =====');

    console.table(
        ['super_admin', 'administrator', 'client']
            .map(role => ({
                role,
                authenticated: sessions.filter(
                    user => user.role === role
                ).length
            }))
    );

    console.log('\n===== AUTHENTICATED API BASELINE =====');

    await batch(sessions, 10, verifyApis);

    console.log('PASS: 750 authenticated API requests');

    console.log('\n===== CROSS-TENANT ACCESS =====');

    const client = sessions.find(
        user => user.role === 'client'
    );

    const foreignTicket = (await pool.query(`
        SELECT id
        FROM tickets
        WHERE organization_id <> $1
        LIMIT 1
    `, [client.organization_id])).rows[0];

    assert.ok(foreignTicket);

    const denied = await fetch(
        `${BASE}/api/tickets/${foreignTicket.id}`,
        {
            headers: {
                Cookie: client.cookie
            },
            signal: AbortSignal.timeout(10000)
        }
    );

    assert.ok(
        [403, 404].includes(denied.status),
        `Unexpected cross-tenant status: ${denied.status}`
    );

    await denied.text();

    console.log('PASS: Foreign organization ticket denied');

    console.log('\n===== PERFORMANCE RESULTS =====');

    report();

    assert.equal(
        metrics.filter(item => !item.ok).length,
        0
    );

    console.log('\nAUTHENTICATION AND API BASELINE: PASSED');

    const deadlocksBefore = (await pool.query(`
        SELECT deadlocks::text
        FROM pg_stat_database
        WHERE datname = current_database()
    `)).rows[0].deadlocks;


    if (process.argv.includes('--mixed')) {

        await runMixedWorkload();

        const deadlocksAfter = (await pool.query(`
            SELECT deadlocks::text
            FROM pg_stat_database
            WHERE datname = current_database()
        `)).rows[0].deadlocks;

        assert.equal(deadlocksAfter, deadlocksBefore);

        console.log('PASS: No new database deadlocks');
    }

    if (process.argv.includes('--concurrent')) {

        await runLoadStage('SMOKE LOAD', 5, 30);

        await runLoadStage('BASELINE LOAD', 10, 60);

        await runLoadStage('MODERATE LOAD', 50, 120);

        await runLoadStage('HIGH LOAD', 100, 180);

        await runLoadStage('TARGET CAPACITY', 150, 300);

        await runLoadStage('SUSTAINED LOAD', 150, 900);

        const deadlocksAfter = (await pool.query(`
            SELECT deadlocks::text
            FROM pg_stat_database
            WHERE datname = current_database()
        `)).rows[0].deadlocks;

        assert.equal(
            deadlocksAfter,
            deadlocksBefore,
            'Database deadlocks detected'
        );

        console.log('PASS: No new database deadlocks');

        console.log('\nCONCURRENT READ LOAD: PASSED');
    }

} catch (error) {

    console.error('LOAD TEST FAILED:', error.message);

    report();

    process.exitCode = 1;

} finally {

    try {

        if (databaseVerified) {

            console.log('\n===== SESSION CLEANUP =====');

            const revoked = await pool.query(`
                UPDATE sessions
                SET revoked_at = NOW()
                WHERE revoked_at IS NULL
                  AND user_id IN (
                      SELECT id
                      FROM users
                      WHERE username LIKE 'loadtest-v2-%'
                  )
            `);

            console.log(
                'Test sessions revoked:',
                revoked.rowCount
            );

            const final = (await pool.query(`
                SELECT
                    (
                        SELECT COUNT(*)::int
                        FROM sessions
                        WHERE revoked_at IS NULL
                    ) AS sessions,
                    (
                        SELECT COUNT(*)::int
                        FROM tickets
                    ) AS tickets,
                    (
                        SELECT COUNT(*)::int
                        FROM attachment_upload_tracking
                    ) AS recovery
            `)).rows[0];

            assert.equal(final.sessions, 0);
            assert.equal(final.recovery, 71);

            if (process.argv.includes('--mixed')) {
                assert.ok(final.tickets >= initialTicketCount);
                assert.ok(final.tickets <= initialTicketCount + 140);

                if (!process.exitCode) {
                    assert.equal(final.tickets, initialTicketCount + 140);

                    const preserved = (await pool.query(`
                        SELECT
                            COUNT(*) FILTER (
                                WHERE subject NOT LIKE 'MIXED-V2-%'
                            )::int AS original,
                            COUNT(*) FILTER (
                                WHERE subject LIKE 'MIXED-V2-%'
                                  AND status = 'closed'
                            )::int AS closed
                        FROM tickets
                    `)).rows[0];

                    assert.deepEqual(preserved, {
                        original: 900,
                        closed: initialMixedCount + 140
                    });
                }
                console.log(
                    'Synthetic workload tickets retained:',
                    final.tickets - initialTicketCount
                );
            } else {
                assert.equal(final.tickets, initialTicketCount);
            }

            console.table([final]);

            console.log('PASS: Database consistency');
        }

    } catch (error) {

        console.error('CLEANUP FAILED:', error.message);

        process.exitCode = 1;

    } finally {

        await pool.end();

        console.log('Database pool closed');
    }
}