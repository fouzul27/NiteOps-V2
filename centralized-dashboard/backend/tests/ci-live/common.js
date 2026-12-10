// Shared helpers for the live security and load checks (tests/ci-live/*).
//
// These scripts start the real server (src/server.js) as a child process and
// talk to it over HTTP, so they exercise the full middleware stack. They need a
// migrated PostgreSQL database; see .github/workflows/security-load.yml for the
// exact setup, which is also the recipe for running them locally.
//
// HTTP is done with node:http rather than fetch so that headers such as Origin,
// Sec-Fetch-Site and X-Forwarded-For can be set freely and malformed bodies can
// be sent as-is.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import {
    appendFileSync,
    closeSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readFileSync,
    readSync,
    fstatSync,
    writeFileSync
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

export const backendRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..'
);

export const resultsDir = path.join(backendRoot, 'ci-live-results');

export const PORT = Number(process.env.CI_LIVE_PORT || 5071);

// Must equal FRONTEND_ORIGIN on the server: the CSRF check compares them.
export const ORIGIN = 'http://localhost:3030';

// Credential for every fixture account in the throwaway CI database. There is
// deliberately no default: the workflow generates a fresh value for each run
// (and for a local run, export any 12+ character value before seeding).
export const PASSWORD = process.env.CI_LIVE_PASSWORD;

if (!PASSWORD || PASSWORD.length < 12) {
    throw new Error(
        'CI_LIVE_PASSWORD must be set to at least 12 characters. ' +
        'The security-load workflow generates one for each run.'
    );
}

mkdirSync(resultsDir, { recursive: true });

// ---------------------------------------------------------------- HTTP

const agent = new http.Agent({ keepAlive: true, maxSockets: 512 });

export const randomIp = () =>
    `10.${randomInt(256)}.${randomInt(256)}.${1 + randomInt(254)}`;

// Options: method, path, json | body, headers, cookie, ip (X-Forwarded-For),
// origin (sent as Origin; pass null to omit), timeoutMs.
export function request(options) {
    const {
        method = 'GET',
        path: urlPath,
        headers = {},
        json,
        body,
        cookie,
        ip,
        origin = ORIGIN,
        timeoutMs = 30000
    } = options;

    return new Promise((resolve, reject) => {
        let payload = body;
        const sent = { ...headers };

        if (json !== undefined) {
            payload = Buffer.from(JSON.stringify(json));
            sent['content-type'] ??= 'application/json';
        }

        if (payload !== undefined) {
            sent['content-length'] ??= Buffer.byteLength(payload);
        }

        if (origin) sent.origin = origin;
        if (cookie) sent.cookie = cookie;
        if (ip) sent['x-forwarded-for'] = ip;

        const started = performance.now();

        const req = http.request({
            host: '127.0.0.1',
            port: PORT,
            method,
            path: urlPath,
            headers: sent,
            agent,
            timeout: timeoutMs
        }, res => {
            const chunks = [];

            res.on('data', chunk => chunks.push(chunk));

            res.on('end', () => {
                const raw = Buffer.concat(chunks);
                const text = raw.toString('utf8');
                let parsed;

                try {
                    parsed = JSON.parse(text);
                } catch {
                    parsed = undefined;
                }

                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    raw,
                    text,
                    json: parsed,
                    ms: performance.now() - started
                });
            });
        });

        req.on('timeout', () => req.destroy(new Error('request timed out')));
        req.on('error', reject);

        if (payload !== undefined) req.write(payload);

        req.end();
    });
}

export function sessionCookie(response) {
    const cookies = response.headers['set-cookie'] || [];

    return cookies
        .map(value => value.split(';')[0])
        .find(value => value.startsWith('niteops_session=')) || null;
}

export async function login(identifier, password = PASSWORD, ip = randomIp()) {
    const response = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier, password },
        ip
    });

    if (response.status !== 200) {
        throw new Error(
            `login ${identifier} returned ${response.status}: ` +
            response.text.slice(0, 200)
        );
    }

    const cookie = sessionCookie(response);

    if (!cookie) throw new Error(`login ${identifier} set no session cookie`);

    return { cookie, user: response.json.user, ip };
}

// Authenticated call as a session returned by login().
export function api(session, method, urlPath, json, extra = {}) {
    return request({
        method,
        path: urlPath,
        json,
        cookie: session.cookie,
        ip: session.ip,
        ...extra
    });
}

// First value stored under `key` anywhere in a parsed JSON document.
export function deepFind(value, key) {
    const queue = [value];

    while (queue.length) {
        const current = queue.shift();

        if (current && typeof current === 'object') {
            if (Object.hasOwn(current, key)) return current[key];
            queue.push(...Object.values(current));
        }
    }

    return undefined;
}

export function multipart(files, fields = {}) {
    const boundary = `----cilive${randomBytes(12).toString('hex')}`;
    const parts = [];

    for (const [name, value] of Object.entries(fields)) {
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; ` +
            `name="${name}"\r\n\r\n${value}\r\n`
        ));
    }

    for (const file of files) {
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; ` +
            `name="${file.field ?? 'files'}"; filename="${file.filename}"\r\n` +
            `Content-Type: ${file.type}\r\n\r\n`
        ));
        parts.push(file.data);
        parts.push(Buffer.from('\r\n'));
    }

    parts.push(Buffer.from(`--${boundary}--\r\n`));

    return {
        body: Buffer.concat(parts),
        headers: {
            'content-type': `multipart/form-data; boundary=${boundary}`
        }
    };
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;

    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;

    return c >>> 0;
});

function crc32(buffer) {
    let crc = 0xFFFFFFFF;

    for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xFF] ^ (crc >>> 8);

    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);

    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));

    return Buffer.concat([length, body, checksum]);
}

// A complete, valid 1x1 RGB PNG with correct chunk checksums, so strict
// image validation accepts it.
export function tinyPng() {
    const header = Buffer.alloc(13);

    header.writeUInt32BE(1, 0);   // width
    header.writeUInt32BE(1, 4);   // height
    header[8] = 8;                // bit depth
    header[9] = 2;                // colour type: RGB

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function percentile(sorted, p) {
    if (!sorted.length) return null;

    const index = Math.min(
        sorted.length - 1,
        Math.ceil((p / 100) * sorted.length) - 1
    );

    return sorted[Math.max(0, index)];
}

// -------------------------------------------------------------- server

function tail(file, bytes = 4000) {
    try {
        const fd = openSync(file, 'r');
        const { size } = fstatSync(fd);
        const length = Math.min(size, bytes);
        const buffer = Buffer.alloc(length);

        readSync(fd, buffer, 0, length, size - length);
        closeSync(fd);

        return buffer.toString('utf8');
    } catch {
        return '(no log)';
    }
}

// Starts src/server.js on loopback and waits until /api/ready answers 200.
// TRUST_PROXY_HOPS=1 mirrors a deployment behind one load balancer; callers
// give each simulated client its own X-Forwarded-For address.
export async function startServer(label, extraEnv = {}) {
    const logFile = path.join(resultsDir, `server-${label}.log`);
    const logFd = openSync(logFile, 'w');

    const secret =
        process.env.JWT_SECRET &&
        Buffer.byteLength(process.env.JWT_SECRET) >= 64
            ? process.env.JWT_SECRET
            : randomBytes(64).toString('hex');

    const storageRoot = mkdtempSync(
        path.join(os.tmpdir(), 'niteops-ci-live-')
    );

    const env = {
        ...process.env,
        NODE_ENV: 'development',
        HOST: '127.0.0.1',
        PORT: String(PORT),
        FRONTEND_ORIGIN: ORIGIN,
        TRUST_PROXY_HOPS: '1',
        JWT_SECRET: secret,
        ATTACHMENT_STORAGE_DRIVER: 'local',
        ATTACHMENT_LOCAL_ROOT: storageRoot,
        ATTACHMENT_SCAN_DRIVER: 'disabled',
        ATTACHMENT_RECOVERY_ENABLED: 'false',
        ...extraEnv
    };

    const child = spawn(process.execPath, ['src/server.js'], {
        cwd: backendRoot,
        env,
        stdio: ['ignore', logFd, logFd]
    });

    let exited = false;

    child.once('exit', () => {
        exited = true;
    });

    const deadline = Date.now() + 60000;

    for (;;) {
        if (exited) {
            throw new Error(
                `Server exited during startup. Log tail:\n${tail(logFile)}`
            );
        }

        try {
            const ready = await request({
                path: '/api/ready',
                timeoutMs: 3000
            });

            if (ready.status === 200) break;
        } catch {
            // not listening yet
        }

        if (Date.now() > deadline) {
            child.kill('SIGKILL');
            throw new Error(
                `Server not ready after 60 s. Log tail:\n${tail(logFile)}`
            );
        }

        await sleep(500);
    }

    async function stop() {
        if (exited) return;

        child.kill('SIGTERM');

        const killer = setTimeout(() => child.kill('SIGKILL'), 20000);

        await new Promise(resolve => child.once('exit', resolve));

        clearTimeout(killer);
    }

    return { pid: child.pid, secret, logFile, stop };
}

// ------------------------------------------------------------ reporting

export function appendSummary(markdown) {
    if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
    }
}

export function writeJson(name, value) {
    writeFileSync(
        path.join(resultsDir, name),
        JSON.stringify(value, null, 2)
    );
}

export function readFixtures() {
    return JSON.parse(
        readFileSync(path.join(resultsDir, 'fixtures.json'), 'utf8')
    );
}

// PASS / FAIL (an assertion failed) / ERROR (something unexpected, usually a
// contract mismatch) / INFO (an observation that never fails the run) / SKIP.
export function createReporter(suite) {
    const results = [];

    async function run(kind, id, title, fn) {
        const started = performance.now();
        let status = kind === 'observe' ? 'INFO' : 'PASS';
        let detail;

        try {
            detail = (await fn()) ?? '';
        } catch (error) {
            status = error instanceof assert.AssertionError
                ? 'FAIL'
                : 'ERROR';
            detail = String(error.message).split('\n')[0].slice(0, 400);
        }

        results.push({
            id,
            title,
            status,
            detail,
            ms: Math.round(performance.now() - started)
        });

        console.log(
            `${status.padEnd(5)} ${id.padEnd(4)} ${title}` +
            (detail ? `\n        ${detail}` : '')
        );
    }

    return {
        check: (id, title, fn) => run('check', id, title, fn),
        observe: (id, title, fn) => run('observe', id, title, fn),

        skip(id, title, reason) {
            results.push({ id, title, status: 'SKIP', detail: reason, ms: 0 });
            console.log(`SKIP  ${id.padEnd(4)} ${title}\n        ${reason}`);
        },

        finish() {
            const count = status =>
                results.filter(result => result.status === status).length;

            const failed = count('FAIL') + count('ERROR');

            console.log(
                `\n${suite}: ${count('PASS')} passed, ${count('FAIL')} failed, ` +
                `${count('ERROR')} errors, ${count('INFO')} observations, ` +
                `${count('SKIP')} skipped`
            );

            writeJson(`${suite}.json`, results);

            const rows = results.map(result =>
                `| ${result.status} | ${result.id} | ${result.title} | ` +
                `${String(result.detail).replaceAll('|', '\\|')} |`
            );

            appendSummary([
                `### ${suite}`,
                '',
                `${count('PASS')} passed, ${count('FAIL')} failed, ` +
                `${count('ERROR')} errors, ${count('INFO')} observations, ` +
                `${count('SKIP')} skipped`,
                '',
                '| Result | ID | Check | Detail |',
                '| --- | --- | --- | --- |',
                ...rows
            ].join('\n'));

            return failed === 0 ? 0 : 1;
        }
    };
}
