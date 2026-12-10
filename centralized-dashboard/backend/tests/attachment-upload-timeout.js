import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { performance } from 'node:perf_hooks';
import {
    uploadAttachments
} from '../src/middleware/attachment-upload.middleware.js';

let passed = 0;
let failed = 0;
let processed = 0;
let server;
let port;

const requests = new Set();
const sockets = new Set();
const intervals = new Set();

const boundary = 'NiteOpsTimeoutBoundary';

const prefix = Buffer.from(
    `--${boundary}\r\n` +
    'Content-Disposition: form-data; ' +
    'name="files"; filename="test.txt"\r\n' +
    'Content-Type: text/plain\r\n\r\n'
);

const suffix = Buffer.from(
    `\r\n--${boundary}--\r\n`
);

const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

function multipart(content) {
    return Buffer.concat([
        prefix,
        content,
        suffix
    ]);
}

function request(path, body, incomplete = false) {
    let req;

    const result = new Promise(resolve => {

        const headers = {
            'Content-Type':
                `multipart/form-data; boundary=${boundary}`,
            'Connection': 'close'
        };

        if (!incomplete) {
            headers['Content-Length'] = body.length;
        }

        req = http.request({
            hostname: '127.0.0.1',
            port,
            path,
            method: 'POST',
            headers,
            agent: false
        }, res => {

            const chunks = [];

            res.on('data', chunk => chunks.push(chunk));

            res.on('end', () => {

                let data;

                try {
                    data = JSON.parse(
                        Buffer.concat(chunks).toString()
                    );
                } catch {
                    data = null;
                }

                resolve({
                    status: res.statusCode,
                    data,
                    headers: res.headers
                });
            });

            res.on('error', error => {
                resolve({ error: error.code });
            });

            res.on('aborted', () => {
                resolve({ error: 'RESPONSE_ABORTED' });
            });
        });

        requests.add(req);

        req.once('close', () => requests.delete(req));

        req.on('error', error => {
            resolve({
                error: error.code || error.name
            });
        });

        req.setTimeout(140000, () => {
            req.destroy(Object.assign(
                new Error('Test watchdog expired'),
                { code: 'TEST_WATCHDOG' }
            ));
        });

        if (incomplete) {
            req.write(body);
        } else {
            req.end(body);
        }
    });

    return { req, result };
}

async function normalUpload(path = '/upload') {
    return request(
        path,
        multipart(Buffer.from('NiteOps attachment'))
    ).result;
}

async function waitFor(predicate, timeout = 5000) {
    const started = performance.now();

    while (!predicate()) {
        if (performance.now() - started > timeout) {
            throw new Error('Condition wait expired');
        }

        await sleep(25);
    }
}

let entered = 0;
let held = 0;
let releaseProcessing;

const processingGate = new Promise(resolve => {
    releaseProcessing = resolve;
});

const app = express();

app.post(
    ['/upload', '/held'],
    (req, res, next) => {
        entered++;
        next();
    },
    uploadAttachments,
    async (req, res) => {

        processed++;

        try {

            if (req.path === '/held') {
                held++;
                await processingGate;
            }

            if (!res.destroyed) {
                res.status(201).json({
                    success: true,
                    files: req.files.length,
                    bytes: req.files.reduce(
                        (sum, file) => sum + file.size,
                        0
                    )
                });
            }

        } finally {
            req.completeAttachmentUpload?.();
        }
    }
);

app.get('/health', (req, res) => {
    res.json({ success: true });
});

try {

    server = http.createServer(app);

    server.on('connection', socket => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    port = server.address().port;

    console.log('\n===== NORMAL UPLOAD =====');

    const normal = await normalUpload();

    assert.equal(normal.status, 201);
    pass('Normal multipart upload succeeds');

    assert.equal(normal.data.files, 1);
    assert.equal(normal.data.bytes, 18);
    pass('Normal upload preserves file count and size');

    console.log('\n===== CLIENT DISCONNECTION =====');

    const beforeDisconnect = processed;
    const disconnectEntered = entered;

    const disconnected = Array.from(
        { length: 4 },
        () => request(
            '/upload',
            Buffer.concat([prefix, Buffer.from('partial')]),
            true
        )
    );

    await waitFor(() =>
        entered >= disconnectEntered + 4
    );

    const disconnectBusy = await normalUpload();

    assert.equal(disconnectBusy.status, 503);
    assert.equal(disconnectBusy.data.code, 'UPLOAD_BUSY');
    pass('Four incomplete requests occupy four slots');

    for (const item of disconnected) {
        item.req.destroy();
    }

    await Promise.all(
        disconnected.map(item => item.result)
    );

    await sleep(300);

    assert.equal(processed, beforeDisconnect);
    pass('Disconnected uploads never reach processing');

    assert.equal((await normalUpload()).status, 201);
    pass('Upload capacity recovers after disconnection');

    console.log('\n===== ABSOLUTE UPLOAD DEADLINE =====');

    const beforeTimeout = processed;
    const timeoutEntered = entered;
    const started = performance.now();

    const stalled = Array.from(
        { length: 4 },
        () => request(
            '/upload',
            Buffer.concat([prefix, Buffer.from('partial')]),
            true
        )
    );

    await waitFor(() =>
        entered >= timeoutEntered + 4
    );

    pass('Four stalled requests admitted');

    const busy = await normalUpload();

    assert.equal(busy.status, 503);
    assert.equal(busy.data.code, 'UPLOAD_BUSY');
    pass('Fifth upload rejected while slots are occupied');

    assert.equal(busy.headers['retry-after'], '5');
    pass('Busy response provides retry guidance');

    const trickle = setInterval(() => {
        if (!stalled[3].req.destroyed) {
            stalled[3].req.write('x');
        }
    }, 5000);

    intervals.add(trickle);

    console.log(
        'Waiting for the actual 120-second deadline...'
    );

    await sleep(30000);

    const stillBusy = await normalUpload();

    assert.equal(stillBusy.status, 503);
    pass('Active parsing slots are not released prematurely');

    const health = await fetch(
        `http://127.0.0.1:${port}/health`
    );

    assert.equal(health.status, 200);
    assert.equal((await health.json()).success, true);
    pass('Normal health endpoint remains responsive');

    const outcomes = await Promise.all(
        stalled.map(async item => ({
            result: await item.result,
            elapsed: performance.now() - started
        }))
    );

    clearInterval(trickle);
    intervals.delete(trickle);

    for (let i = 0; i < outcomes.length; i++) {

        const { result, elapsed } = outcomes[i];

        assert.ok(result.error);
        assert.notEqual(result.error, 'TEST_WATCHDOG');
        assert.ok(elapsed >= 118000);
        assert.ok(elapsed < 130000);

        pass(
            `Stalled upload ${i + 1} terminated ` +
            `after ${elapsed.toFixed(2)} ms`
        );
    }

    assert.ok(outcomes[3].result.error);
    pass('Continuous trickle cannot extend absolute deadline');

    assert.equal(processed, beforeTimeout);
    pass('Timed-out requests never reach processing');

    await sleep(300);

    console.log('\n===== CAPACITY RECOVERY =====');

    const recovered = await Promise.all(
        Array.from({ length: 4 }, () => normalUpload())
    );

    assert.ok(
        recovered.every(item => item.status === 201)
    );

    pass('All four upload slots recover after timeout');

    console.log('\n===== PROCESSING SLOT PROTECTION =====');

    const heldRequests = Array.from(
        { length: 4 },
        () => request(
            '/held',
            multipart(Buffer.from('processing'))
        )
    );

    await waitFor(() => held === 4);

    pass('Four parsed uploads enter backend processing');

    const processingBusy = await normalUpload();

    assert.equal(processingBusy.status, 503);
    pass('Processing uploads retain concurrency slots');

    heldRequests[0].req.destroy();

    await heldRequests[0].result;
    await sleep(300);

    assert.equal((await normalUpload()).status, 503);
    pass('Disconnected processing request retains its slot');

    console.log(
        'Verifying parsing timer does not cancel processing...'
    );

    await sleep(121000);

    assert.equal((await normalUpload()).status, 503);
    pass('Processing slots survive the parsing deadline');

    releaseProcessing();

    const completed = await Promise.all(
        heldRequests.slice(1).map(item => item.result)
    );

    assert.ok(
        completed.every(item => item.status === 201)
    );

    pass('Held processing requests complete successfully');

    await sleep(300);

    const finalRecovery = await Promise.all(
        Array.from({ length: 4 }, () => normalUpload())
    );

    assert.ok(
        finalRecovery.every(item => item.status === 201)
    );

    pass('All processing slots released correctly');

    console.log('\n===== FILE SIZE COMPATIBILITY =====');

    const large = await request(
        '/upload',
        multipart(Buffer.alloc(10 * 1024 * 1024, 65))
    ).result;

    assert.equal(large.status, 201);
    assert.equal(large.data.bytes, 10 * 1024 * 1024);

    pass('Exact 10 MiB file remains supported');

    const oversized = await request(
        '/upload',
        multipart(Buffer.alloc(10 * 1024 * 1024 + 1, 65))
    ).result;

    assert.equal(oversized.status, 413);
    assert.equal(oversized.data.code, 'FILE_TOO_LARGE');

    pass('Oversized file remains rejected');

    assert.equal((await normalUpload()).status, 201);

    pass('Normal uploads succeed after size rejection');

} catch (error) {

    failed++;
    console.error('FAIL:', error);

} finally {

    releaseProcessing();

    for (const interval of intervals) {
        clearInterval(interval);
    }

    for (const req of requests) {
        req.destroy();
    }

    for (const socket of sockets) {
        socket.destroy();
    }

    if (server?.listening) {
        await new Promise(resolve => server.close(resolve));
    }

    console.log('\n========================================');
    console.log(`UPLOAD TIMEOUT: ${passed} PASSED`);
    console.log(`FAILED: ${failed}`);
    console.log('========================================');

    if (failed > 0) {
        process.exitCode = 1;
    }
}
