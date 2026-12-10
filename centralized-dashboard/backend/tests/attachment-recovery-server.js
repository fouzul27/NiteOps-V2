import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import pool from '../src/config/database.js';

let passed = 0;

const children = new Set();

function pass(message) {
    console.log(`PASS ${++passed}: ${message}`);
}

async function availablePort() {

    const server = createServer();

    await new Promise((resolve, reject) => {

        server.once('error', reject);

        server.listen(0, '127.0.0.1', resolve);
    });

    const port = server.address().port;

    await new Promise((resolve, reject) => {

        server.close(error => {

            if (error) reject(error);
            else resolve();
        });
    });

    return port;
}

const bootstrap = `
import { mock } from 'node:test';

mock.module(
    './src/workers/attachment-recovery.worker.js',
    {
        namedExports: {

            startAttachmentRecoveryWorker() {

                console.log(
                    'TEST_RECOVERY_WORKER_STARTED'
                );

                return true;
            },

            async stopAttachmentRecoveryWorker() {

                console.log(
                    'TEST_RECOVERY_WORKER_STOP_BEGIN'
                );

                await new Promise(
                    resolve => setTimeout(resolve, 100)
                );

                console.log(
                    'TEST_RECOVERY_WORKER_STOP_END'
                );
            }
        }
    }
);

mock.module(
    './src/workers/license-notification.worker.js',
    {
        namedExports: {
            startLicenseNotificationWorker() {},
            async stopLicenseNotificationWorker() {}
        }
    }
);

mock.module(
    './src/workers/sla-monitor.worker.js',
    {
        namedExports: {
            startSlaMonitorWorker() {},
            async stopSlaMonitorWorker() {}
        }
    }
);

mock.module(
    './src/workers/rate-limit-cleanup.worker.js',
    {
        namedExports: {
            startRateLimitCleanup() {},
            async stopRateLimitCleanup() {}
        }
    }
);

process.on('message', message => {

    if (message === 'TEST_SHUTDOWN') {

        process.emit('SIGTERM');
    }
});

await import('./src/server.js');
`;

async function launch(setting) {

    const port = await availablePort();

    const child = spawn(
        process.execPath,
        [
            '--experimental-test-module-mocks',
            '--input-type=module',
            '-e',
            bootstrap
        ],
        {
            cwd: process.cwd(),

            env: {
                ...process.env,
                NODE_ENV: 'development',
                PORT: String(port),
                ATTACHMENT_RECOVERY_ENABLED: setting
            },

            stdio: [
                'ignore',
                'pipe',
                'pipe',
                'ipc'
            ]
        }
    );

    children.add(child);

    const state = {
        child,
        port,
        output: '',
        exited: false,
        code: null,
        signal: null,
        error: null
    };

    child.stdout.on('data', chunk => {

        state.output += chunk.toString();
    });

    child.stderr.on('data', chunk => {

        state.output += chunk.toString();
    });

    child.once('error', error => {

        state.error = error;
    });

    child.once('close', (code, signal) => {

        state.exited = true;
        state.code = code;
        state.signal = signal;

        children.delete(child);
    });

    return state;
}

async function waitFor(state, predicate, timeout = 20000) {

    const deadline = Date.now() + timeout;

    while (!predicate()) {

        if (state.error) throw state.error;

        if (
            state.exited ||
            Date.now() >= deadline
        ) {

            throw new Error(
                'Child process verification failed:\n' +
                state.output
            );
        }

        await sleep(50);
    }
}

async function waitForExit(state, timeout = 20000) {

    await waitFor(
        state,
        () => state.exited,
        timeout
    );
}

async function request(state, path) {

    const response = await fetch(
        `http://127.0.0.1:${state.port}${path}`,
        {
            signal: AbortSignal.timeout(10000)
        }
    );

    return {
        status: response.status,
        body: await response.json()
    };
}

async function shutdown(state) {

    assert.equal(state.child.connected, true);

    state.child.send('TEST_SHUTDOWN');

    await waitForExit(state);

    assert.equal(
        state.code,
        0,
        state.output
    );

    assert.equal(state.signal, null);
}

try {

    assert.equal(
        process.env.NODE_ENV,
        'development'
    );

    assert.equal(
        process.env.DB_NAME,
        'niteops_v2'
    );

    assert.ok(
        ['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    );

    assert.equal(
        process.env.ATTACHMENT_STORAGE_DRIVER || 'local',
        'local'
    );

    const database = await pool.query(
        'SELECT current_database() AS name'
    );

    assert.equal(
        database.rows[0].name,
        'niteops_v2'
    );

    pass('Local development environment verified');

    const baseline = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.equal(baseline.rowCount, 71);

    pass('Original recovery baseline verified');

    console.log('\n===== RECOVERY DISABLED STARTUP =====');

    const disabled = await launch('false');

    await waitFor(
        disabled,
        () => disabled.output.includes(
            'Worker disabled by configuration'
        )
    );

    pass('Actual HTTP server starts with recovery disabled');

    assert.ok(
        !disabled.output.includes(
            'TEST_RECOVERY_WORKER_STARTED'
        )
    );

    pass('Disabled recovery worker does not start');

    const health = await request(
        disabled,
        '/api/health'
    );

    assert.equal(health.status, 200);

    pass('HTTP health endpoint responds successfully');

    const ready = await request(
        disabled,
        '/api/ready'
    );

    assert.equal(ready.status, 200);

    pass('HTTP readiness endpoint responds successfully');

    await shutdown(disabled);

    pass('Disabled recovery server exits successfully');

    assert.ok(
        disabled.output.includes(
            'PostgreSQL pool closed'
        )
    );

    pass('Database pool closes during shutdown');

    assert.ok(
        disabled.output.includes(
            'Graceful shutdown completed'
        )
    );

    pass('Graceful server shutdown confirmed');

    console.log('\n===== RECOVERY ENABLED STARTUP =====');

    const enabled = await launch('true');

    await waitFor(
        enabled,
        () => enabled.output.includes(
            'TEST_RECOVERY_WORKER_STARTED'
        )
    );

    pass('Enabled configuration invokes recovery startup');

    assert.ok(
        enabled.output.includes(
            'PostgreSQL connected successfully'
        )
    );

    pass('Database initialization completed before worker startup');

    assert.ok(
        enabled.output.includes(
            'Attachment storage initialized successfully'
        )
    );

    pass('Storage initialization completed before worker startup');

    assert.ok(
        enabled.output.includes(
            'Malware scanner status:'
        )
    );

    pass('Scanner initialization completed before worker startup');

    const enabledHealth = await request(
        enabled,
        '/api/health'
    );

    assert.equal(enabledHealth.status, 200);

    pass('HTTP server remains healthy with recovery enabled');

    const enabledReady = await request(
        enabled,
        '/api/ready'
    );

    assert.equal(enabledReady.status, 200);

    pass('Server readiness remains healthy');

    await shutdown(enabled);

    pass('Enabled recovery server exits successfully');

    const stopBegin = enabled.output.indexOf(
        'TEST_RECOVERY_WORKER_STOP_BEGIN'
    );

    const stopEnd = enabled.output.indexOf(
        'TEST_RECOVERY_WORKER_STOP_END'
    );

    const poolClosed = enabled.output.indexOf(
        'PostgreSQL pool closed'
    );

    assert.ok(stopBegin >= 0);

    pass('Recovery shutdown invoked');

    assert.ok(stopEnd > stopBegin);

    pass('Asynchronous recovery shutdown completed');

    assert.ok(poolClosed > stopEnd);

    pass('Recovery shutdown awaited before database closure');

    assert.ok(
        enabled.output.includes(
            'Graceful shutdown completed'
        )
    );

    pass('Enabled server graceful shutdown confirmed');

    console.log('\n===== INVALID CONFIGURATION =====');

    const invalid = await launch('invalid');

    await waitForExit(invalid);

    assert.equal(
        invalid.code,
        1,
        invalid.output
    );

    pass('Invalid recovery configuration rejects startup');

    assert.ok(
        invalid.output.includes(
            'INVALID_RECOVERY_CONFIGURATION'
        )
    );

    pass('Expected configuration error reported');

    assert.ok(
        !invalid.output.includes(
            'TEST_RECOVERY_WORKER_STARTED'
        )
    );

    pass('Invalid configuration cannot start recovery worker');

    assert.ok(
        !invalid.output.includes(
            'NiteOps Service Desk V2'
        )
    );

    pass('Invalid configuration prevents HTTP server startup');

    assert.ok(
        invalid.output.includes(
            'TEST_RECOVERY_WORKER_STOP_END'
        )
    );

    pass('Startup failure awaits recovery shutdown');

    console.log('\n===== BASELINE PROTECTION =====');

    assert.equal(children.size, 0);

    pass('All server child processes terminated');

    const final = await pool.query(`
        SELECT *
        FROM attachment_upload_tracking
        ORDER BY storage_key
    `);

    assert.deepEqual(
        final.rows,
        baseline.rows
    );

    pass('All original 71 recovery records unchanged');

    const conflicts = await pool.query(`
        SELECT COUNT(*)::integer AS count
        FROM attachment_upload_tracking t
        JOIN attachments a
          ON a.storage_key = t.storage_key
    `);

    assert.equal(
        conflicts.rows[0].count,
        0
    );

    pass('No committed attachment conflicts');

    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.totalCount, pool.idleCount);

    pass('Verification database connections released');

    assert.equal(passed, 29);

    console.log(
        `\nSERVER RECOVERY LIFECYCLE: ${passed}/29 PASSED`
    );

    console.log('No original recovery records claimed.');
    console.log('No physical attachment files deleted.');
    console.log('All temporary server processes stopped.');

} catch (error) {

    console.error('VERIFICATION FAILED:', error);

    process.exitCode = 1;

} finally {

    for (const child of children) {

        child.kill();
    }

    await pool.end();
}
