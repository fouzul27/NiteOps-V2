import assert from 'node:assert/strict';
import path from 'node:path';

import {
    randomBytes,
    randomUUID
} from 'node:crypto';

import {
    monitorEventLoopDelay
} from 'node:perf_hooks';

import {
    mkdir
} from 'node:fs/promises';

process.env.NODE_ENV = 'development';

process.env.DB_HOST = 'localhost';
process.env.DB_PORT = '5432';
process.env.DB_NAME = 'niteops_loadtest_v2';
process.env.DB_MIGRATION_MODE = 'false';

process.env.PORT = '5051';

process.env.FRONTEND_ORIGIN =
    'http://127.0.0.1:5051';

process.env.TRUST_PROXY_HOPS = '0';

process.env.JWT_SECRET =
    randomBytes(64).toString('hex');

process.env.ATTACHMENT_STORAGE_DRIVER = 'local';

process.env.ATTACHMENT_SCAN_DRIVER = 'disabled';

process.env.ATTACHMENT_RECOVERY_ENABLED = 'false';

assert.ok(process.env.LOCALAPPDATA);

const storageRoot = path.resolve(
    process.env.LOCALAPPDATA,
    'NiteOps',
    'LoadTesting',
    randomUUID(),
    'attachments'
);

process.env.ATTACHMENT_LOCAL_ROOT = storageRoot;

const { default: pool } =
    await import('../src/config/database.js');

let server;
let monitor;
let eventLoop;
let stopping = false;

async function shutdown() {

    if (stopping) return;

    stopping = true;

    if (monitor) clearInterval(monitor);

    if (eventLoop) eventLoop.disable();

    if (server) {

        await new Promise(resolve => {

            server.close(resolve);

            server.closeIdleConnections();
        });
    }

    await pool.end();

    console.log('LOAD TEST SERVER STOPPED');
}

try {

    console.log('\n===== DATABASE ISOLATION =====');

    const identity = (await pool.query(`
        SELECT
            current_database() AS database,
            current_user AS username,
            host(inet_server_addr()) AS address,
            (
                SELECT COUNT(*)::int
                FROM schema_migrations
            ) AS migrations,
            (
                SELECT COUNT(*)::int
                FROM users
                WHERE username LIKE 'loadtest-v2-%'
            ) AS users,
            (
                SELECT COUNT(*)::int
                FROM tickets
            ) AS tickets,
            (
                SELECT COUNT(*)::int
                FROM attachment_upload_tracking
            ) AS recovery
    `)).rows[0];

    assert.equal(
        identity.database,
        'niteops_loadtest_v2'
    );

    assert.equal(
        identity.username,
        'niteops_runtime'
    );

    assert.ok(
        ['127.0.0.1', '::1'].includes(identity.address)
    );

    assert.equal(identity.migrations, 18);
    assert.equal(identity.users, 150);
    assert.ok(identity.tickets >= 900);
    assert.equal(identity.recovery, 71);

    console.table([identity]);

    console.log('PASS: Isolated database verified');

    console.log('\n===== STORAGE ISOLATION =====');

    await mkdir(storageRoot, {
        recursive: true,
        mode: 0o700
    });

    const {
        attachmentStorage
    } = await import(
        '../src/services/storage.service.js'
    );

    await attachmentStorage.initialize();

    const sample = Buffer.from(
        'NiteOps isolated storage verification'
    );

    const saved = await attachmentStorage.save(sample);

    try {

        const loaded = await attachmentStorage.read(
            saved.storageKey,
            {
                sizeBytes: saved.sizeBytes,
                checksum: saved.checksum
            }
        );

        assert.deepEqual(loaded.buffer, sample);

    } finally {

        await attachmentStorage.remove(
            saved.storageKey
        );
    }

    console.log('PASS: Isolated storage read/write');

    console.log('Storage directory:', storageRoot);

    console.log('\n===== SCANNER ISOLATION =====');

    const {
        malwareScanner
    } = await import(
        '../src/services/malware-scanner.service.js'
    );

    assert.equal(malwareScanner.driver, 'disabled');

    const scanner = await malwareScanner.initialize();

    assert.equal(scanner.status, 'disabled');

    console.log('PASS: Local test scanner configuration');

    console.log('\n===== APPLICATION STARTUP =====');

    const appModule = await import('../src/app.js');

    const app = appModule.default || appModule.app;

    assert.equal(typeof app?.listen, 'function');

    server = await new Promise((resolve, reject) => {

        const listener = app.listen(
            5051,
            '127.0.0.1',
            (error) => {
                if (error) {
                    reject(error);
                    return;
                }

                resolve(listener);
            }
        );

        listener.once('error', reject);
    });

    assert.equal(
        server.address()?.address,
        '127.0.0.1'
    );

    console.log('Server PID:', process.pid);
    console.log('Database pool maximum:', pool.options.max);

    if (process.env.DB_POOL_MAX) {
        assert.equal(
            pool.options.max,
            Number(process.env.DB_POOL_MAX)
        );
    }

    console.log('PASS: Loopback-only HTTP listener');

    for (const endpoint of [
        '/api/health',
        '/api/ready'
    ]) {

        const response = await fetch(
            `http://127.0.0.1:5051${endpoint}`,
            {
                signal: AbortSignal.timeout(10000)
            }
        );

        assert.equal(response.status, 200);

        const body = await response.json();

        console.log(endpoint, JSON.stringify(body));
    }

    console.log('PASS: HTTP health and readiness');

    eventLoop = monitorEventLoopDelay({
        resolution: 20
    });

    eventLoop.enable();

    let previousCpu = process.cpuUsage();

    let previousTime = process.hrtime.bigint();

    let peakWaiting = 0;

    monitor = setInterval(() => {

        const memory = process.memoryUsage();

        const cpu = process.cpuUsage(previousCpu);

        const now = process.hrtime.bigint();

        const elapsedUs =
            Number(now - previousTime) / 1000;

        peakWaiting = Math.max(
            peakWaiting,
            pool.waitingCount
        );

        console.log(JSON.stringify({

            type: 'resource-monitor',

            timestamp: new Date().toISOString(),

            cpuPercent: Number((
                100 * (cpu.user + cpu.system) /
                elapsedUs
            ).toFixed(2)),

            rssMB: Number((
                memory.rss / 1048576
            ).toFixed(2)),

            heapUsedMB: Number((
                memory.heapUsed / 1048576
            ).toFixed(2)),

            eventLoopP95Ms: Number((
                eventLoop.percentile(95) / 1000000
            ).toFixed(2)),

            poolConnections: pool.totalCount,

            idleConnections: pool.idleCount,

            waitingConnections: pool.waitingCount,

            sampledPeakWaiting: peakWaiting

        }));

        previousCpu = process.cpuUsage();

        previousTime = now;

        eventLoop.reset();

    }, 5000);

    monitor.unref();

    process.once('SIGINT', () => {

        shutdown().catch(error => {

            console.error(error.message);

            process.exitCode = 1;
        });
    });

    process.once('SIGTERM', () => {

        shutdown().catch(error => {

            console.error(error.message);

            process.exitCode = 1;
        });
    });

    console.log('\n====================================');

    console.log('LOAD TEST SERVER: READY');

    console.log('URL: http://127.0.0.1:5051');

    console.log('Database: niteops_loadtest_v2');

    console.log('Normal server startup not invoked');

    console.log('====================================');

} catch (error) {

    console.error(
        'LOAD TEST SERVER FAILED:',
        error.code || error.name,
        error.message
    );

    process.exitCode = 1;

    await shutdown();
}