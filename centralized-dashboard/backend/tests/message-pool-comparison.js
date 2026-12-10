import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

process.env.NODE_ENV = 'development';
process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'niteops_loadtest_v2';
process.env.DB_MIGRATION_MODE = 'false';
const poolSize = process.argv[2] || '10';

assert.ok(['10', '15', '20'].includes(poolSize));

process.env.DB_POOL_MAX = poolSize;

console.log('TEST POOL SIZE:', poolSize);

const { default: pool } =
    await import('../src/config/database.js');

const { listTicketMessages } =
    await import('../src/services/ticket.service.js');

function percentile(values, fraction) {

    const sorted = [...values].sort((a, b) => a - b);

    return sorted[
        Math.max(0, Math.ceil(sorted.length * fraction) - 1)
    ];
}

async function benchmark(name, fixtures, concurrency) {

    const durations = [];
    let cursor = 0;
    let failures = 0;
    let peakWaiting = 0;

    const started = performance.now();

    const monitor = setInterval(() => {

        peakWaiting = Math.max(
            peakWaiting,
            pool.waitingCount
        );

    }, 5);

    try {

        await Promise.all(
            Array.from(
                { length: concurrency },
                async () => {

                    while (cursor < fixtures.length) {

                        const item = fixtures[cursor++];

                        const start = performance.now();

                        try {

                            const result =
                                await listTicketMessages(
                                    item.actor_id,
                                    item.ticket_id,
                                    {
                                        page: 1,
                                        limit: 20,
                                        sortOrder: 'asc'
                                    }
                                );

                            assert.ok(
                                Array.isArray(result.messages)
                            );

                            assert.ok(
                                result.messages.length > 0
                            );

                            assert.ok(
                                result.messages.every(
                                    m => m.visibility === 'public'
                                )
                            );

                            assert.equal(
                                result.pagination.total,
                                item.public_count
                            );

                            assert.ok(
                                result.messages.every(
                                    m => m.ticket_id === item.ticket_id
                                )
                            );

                        } catch (error) {

                            failures++;

                            console.error(
                                'Benchmark error:',
                                error.message
                            );

                        } finally {

                            durations.push(
                                performance.now() - start
                            );
                        }
                    }
                }
            )
        );

    } finally {

        clearInterval(monitor);
    }

    const result = {
        stage: name,
        concurrency,
        requests: durations.length,
        failures,
        avgMs: Number((
            durations.reduce((a, b) => a + b, 0)
            / durations.length
        ).toFixed(2)),
        p95Ms: Number(
            percentile(durations, 0.95).toFixed(2)
        ),
        p99Ms: Number(
            percentile(durations, 0.99).toFixed(2)
        ),
        maxMs: Number(
            Math.max(...durations).toFixed(2)
        ),
        peakWaiting,
        durationMs: Number(
            (performance.now() - started).toFixed(2)
        )
    };

    console.table([result]);

    assert.equal(failures, 0);

    return result;
}

async function snapshot() {

    return (await pool.query(`
        SELECT
            (
                SELECT COUNT(*)::int
                FROM tickets
            ) AS tickets,
            (
                SELECT COUNT(*)::int
                FROM ticket_messages
            ) AS messages,
            (
                SELECT COUNT(*)::int
                FROM sessions
                WHERE revoked_at IS NULL
            ) AS sessions,
            (
                SELECT COUNT(*)::int
                FROM attachment_upload_tracking
            ) AS recovery,
            (
                SELECT deadlocks::text
                FROM pg_stat_database
                WHERE datname = current_database()
            ) AS deadlocks
    `)).rows[0];
}

try {

    console.log('\n===== DATABASE SAFETY =====');

    const identity = (await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS role,
            host(inet_server_addr()) AS host
    `)).rows[0];

    assert.equal(
        identity.database,
        'niteops_loadtest_v2'
    );

    console.table([identity]);
    assert.equal(identity.role, 'niteops_runtime');

    assert.ok(
        ['127.0.0.1', '::1'].includes(identity.host)
    );

    const before = await snapshot();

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
    assert.equal(before.tickets, ticketBaseline.total);
    assert.ok(ticketBaseline.mixed >= 140);
    assert.equal(before.sessions, 0);
    assert.equal(before.recovery, 71);

    console.table([before]);

    console.log('PASS: Isolated database verified');

    console.log('\n===== MESSAGE FIXTURES =====');

    const fixtures = (await pool.query(`
        SELECT
            t.id AS ticket_id,
            t.created_by AS actor_id,
            COUNT(m.id) FILTER (
                WHERE m.visibility = 'public'
            )::int AS public_count
        FROM tickets t
        JOIN users u
            ON u.id = t.created_by
        JOIN ticket_messages m
            ON m.ticket_id = t.id
           AND m.organization_id = t.organization_id
        WHERE t.subject LIKE 'MIXED-V2-%'
          AND t.status = 'closed'
          AND u.username LIKE 'loadtest-v2-client-%'
          AND u.role = 'client'
          AND u.status = 'active'
        GROUP BY t.id, t.created_by
        HAVING COUNT(m.id) FILTER (
            WHERE m.visibility = 'public'
        ) > 0
        AND COUNT(m.id) FILTER (
            WHERE m.visibility = 'internal'
        ) > 0
        ORDER BY t.id
    `)).rows;

    assert.equal(fixtures.length, ticketBaseline.mixed);

    console.log(
        'Verified message fixtures:',
        fixtures.length
    );

    console.log('\n===== MESSAGE INDEXES =====');

    const indexes = await pool.query(`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'ticket_messages'
        ORDER BY indexname
    `);

    console.table(indexes.rows);

    console.log('\n===== SQL EXECUTION PLAN =====');

    const plan = await pool.query(`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT
            m.id,
            m.ticket_id,
            m.author_id,
            u.name AS author_name,
            u.role AS author_role,
            m.message,
            m.visibility,
            m.created_at
        FROM ticket_messages m
        JOIN users u ON u.id = m.author_id
        WHERE m.organization_id = (
            SELECT organization_id
            FROM tickets
            WHERE id = $1
        )
          AND m.ticket_id = $1
          AND m.visibility = 'public'
        ORDER BY m.created_at ASC, m.id ASC
        LIMIT 20 OFFSET 0
    `, [fixtures[0].ticket_id]);

    for (const row of plan.rows) {

        console.log(row['QUERY PLAN']);
    }

    console.log('\n===== SERVICE WARMUP =====');

    await benchmark(
        'Warmup',
        fixtures.slice(0, 10),
        1
    );

    console.log('\n===== CONCURRENCY BENCHMARK =====');

    const results = [];

    for (const concurrency of [1, 10, 25, 50, 100, 140]) {

        results.push(
            await benchmark(
                `Concurrency ${concurrency}`,
                fixtures,
                concurrency
            )
        );
    }

    console.log('\n===== FINAL PERFORMANCE RESULTS =====');

    console.table(results);

    console.log('\n===== DATABASE CONSISTENCY =====');

    const after = await snapshot();

    assert.deepEqual(after, before);

    assert.equal(pool.waitingCount, 0);

    console.table([after]);

    console.log('PASS: Database counts unchanged');
    console.log('PASS: No new deadlocks during benchmark');
    console.log('PASS: Client message visibility');
    console.log('PASS: No remaining connection waiters');

    console.log('\nMESSAGE BENCHMARK COMPLETE');

} catch (error) {

    console.error('BENCHMARK FAILED:', error.message);

    process.exitCode = 1;

} finally {

    await pool.end();

    console.log('Database pool closed');
}