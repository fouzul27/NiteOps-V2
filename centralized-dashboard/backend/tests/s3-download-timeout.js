import assert from 'node:assert/strict';
import { Readable, PassThrough } from 'node:stream';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createS3Storage } from '../src/services/s3-storage.service.js';

let passed = 0;
let failed = 0;

const activeBodies = new Set();

function pass(message) {
    passed++;
    console.log(`PASS ${passed}: ${message}`);
}

const key = randomUUID();
const content = Buffer.from('NiteOps S3 timeout acceptance');

const digest = createHash('sha256')
    .update(content)
    .digest('hex');

function track(body) {
    activeBodies.add(body);
    body.once('close', () => activeBodies.delete(body));
    return body;
}

function storageFor(factory) {
    return createS3Storage({
        bucket: 'niteops-test-only',
        region: 'us-east-1',
        client: {
            async send(command, options) {
                assert.equal(
                    command.constructor.name,
                    'GetObjectCommand'
                );

                assert.ok(options.abortSignal);

                return factory(options.abortSignal);
            }
        }
    });
}

function normalStorage() {
    return storageFor(() => ({
        Body: track(Readable.from([content])),
        ContentLength: content.length
    }));
}

async function verifyTimeout(partial) {

    const body = track(new PassThrough());

    const storage = storageFor(() => ({
        Body: body,
        ContentLength: content.length
    }));

    if (partial) {
        body.write(content.subarray(0, 5));
    }

    const started = performance.now();

    let watchdog;

    try {

        const download = storage.read(key, {
            sizeBytes: content.length,
            checksum: digest
        });

        await assert.rejects(
            Promise.race([
                download,
                new Promise((_, reject) => {
                    watchdog = setTimeout(() => {
                        reject(Object.assign(
                            new Error('Download remained stalled'),
                            { code: 'TEST_WATCHDOG' }
                        ));
                    }, 25000);
                })
            ]),
            error =>
                error.code === 'ABORT_ERR' ||
                error.name === 'AbortError' ||
                error.name === 'TimeoutError'
        );

        const elapsed = performance.now() - started;

        assert.ok(elapsed >= 19000);
        assert.ok(elapsed < 25000);

        pass(
            `${partial ? 'Midstream' : 'Initial'} stall ` +
            `terminated after ${elapsed.toFixed(2)} ms`
        );

        assert.equal(body.destroyed, true);

        pass('Timed-out response stream destroyed');

    } finally {

        clearTimeout(watchdog);
        body.destroy();
    }
}

try {

    console.log('\n===== NORMAL DOWNLOAD =====');

    const result = await normalStorage().read(key, {
        sizeBytes: content.length,
        checksum: digest
    });

    assert.deepEqual(result.buffer, content);
    pass('Normal download returns exact content');

    assert.equal(result.sizeBytes, content.length);
    pass('Normal download preserves exact file size');

    assert.equal(result.checksum, digest);
    pass('Normal download preserves SHA-256 checksum');

    console.log('\n===== FILE INTEGRITY =====');

    await assert.rejects(
        () => normalStorage().read(key, {
            sizeBytes: content.length + 1
        }),
        { code: 'STORAGE_INTEGRITY_FAILED' }
    );

    pass('Incorrect expected size rejected');

    await assert.rejects(
        () => normalStorage().read(key, {
            checksum: '0'.repeat(64)
        }),
        { code: 'STORAGE_INTEGRITY_FAILED' }
    );

    pass('Incorrect checksum rejected');

    const shortStorage = storageFor(() => ({
        Body: track(Readable.from([
            content.subarray(0, 5)
        ])),
        ContentLength: content.length
    }));

    await assert.rejects(
        () => shortStorage.read(key),
        { code: 'STORAGE_INTEGRITY_FAILED' }
    );

    pass('Truncated response rejected');

    const oversizedStorage = storageFor(() => ({
        Body: track(Readable.from([
            Buffer.concat([content, content])
        ])),
        ContentLength: content.length
    }));

    await assert.rejects(
        () => oversizedStorage.read(key),
        { code: 'STORAGE_INTEGRITY_FAILED' }
    );

    pass('Response exceeding declared size rejected');

    console.log('\n===== DELAYED SUCCESSFUL DOWNLOAD =====');

    const delayedBody = track(new PassThrough());

    const delayedStorage = storageFor(() => ({
        Body: delayedBody,
        ContentLength: content.length
    }));

    const delayed = delayedStorage.read(key, {
        checksum: digest
    });

    const delivery = setTimeout(() => {
        delayedBody.end(content);
    }, 250);

    try {

        const delayedResult = await delayed;

        assert.deepEqual(delayedResult.buffer, content);

        pass('Delayed response completes within deadline');

    } finally {

        clearTimeout(delivery);
        delayedBody.destroy();
    }

    console.log('\n===== STALLED RESPONSE STREAMS =====');

    console.log(
        'Testing the actual 20-second deadline concurrently...'
    );

    const stalledResults = await Promise.allSettled([
        verifyTimeout(false),
        verifyTimeout(true)
    ]);

    for (const outcome of stalledResults) {
        if (outcome.status === 'rejected') {
            throw outcome.reason;
        }
    }

    pass('Concurrent stalled downloads terminate independently');

    console.log('\n===== POST-TIMEOUT RECOVERY =====');

    const recovered = await normalStorage().read(key, {
        sizeBytes: content.length,
        checksum: digest
    });

    assert.deepEqual(recovered.buffer, content);

    pass('Successful download after timeout failures');

    await new Promise(resolve => setImmediate(resolve));

    assert.equal(activeBodies.size, 0);

    pass('All simulated response streams released');

} catch (error) {

    failed++;

    console.error('FAIL:', error);

} finally {

    for (const body of activeBodies) {
        body.destroy();
    }

    console.log('\n========================================');
    console.log(`S3 DOWNLOAD TIMEOUT: ${passed} PASSED`);
    console.log(`FAILED: ${failed}`);
    console.log('========================================');

    if (failed > 0) {
        process.exitCode = 1;
    }
}
