// Database-free checks for the scale hardening work: the password worker
// pool and the validation of the new configuration settings.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { hashPassword, verifyPassword } from '../src/utils/password.js';
import { PASSWORD_POOL_SIZE } from '../src/utils/bcrypt-pool.js';

let passed = 0;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

assert.ok(PASSWORD_POOL_SIZE >= 0 && PASSWORD_POOL_SIZE <= 16);
pass('Worker pool size is within bounds');

const hash = await hashPassword('correct horse battery');
assert.match(hash, /^\$2[aby]\$12\$/);
pass('Worker hashing keeps the bcrypt cost-12 format');

assert.equal(await verifyPassword('correct horse battery', hash), true);
assert.equal(await verifyPassword('wrong horse battery!', hash), false);
pass('Worker verification accepts the right and rejects the wrong password');

const results = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
        verifyPassword(
            index % 3 === 0 ? 'nope nope nope nope' : 'correct horse battery',
            hash
        ))
);

assert.deepEqual(
    results,
    Array.from({ length: 12 }, (_, index) => index % 3 !== 0)
);
pass('Concurrent verifications return their own results in order');

// The event loop must keep running while hashing is in progress.
let ticks = 0;
const timer = setInterval(() => { ticks++; }, 5);
await Promise.all(Array.from({ length: 4 }, () =>
    verifyPassword('correct horse battery', hash)));
clearInterval(timer);

if (PASSWORD_POOL_SIZE > 0) {
    assert.ok(ticks >= 5, `event loop was blocked (${ticks} ticks)`);
    pass('The event loop stays responsive during hashing');
}

// Configuration is validated at import time, in a fresh process.
const probe = (module, env) => spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(module)})`],
    {
        env: {
            ...process.env,
            JWT_SECRET: randomBytes(64).toString('hex'),
            ...env
        },
        encoding: 'utf8'
    }
);

const url = path => new URL(path, import.meta.url).href;

for (const [module, env, label] of [
    ['../src/utils/bcrypt-pool.js', { PASSWORD_WORKERS: '99' }, 'PASSWORD_WORKERS'],
    ['../src/utils/token.js', { SESSION_IDLE_SECONDS: '5' }, 'SESSION_IDLE_SECONDS'],
    ['../src/utils/token.js', { SESSION_ABSOLUTE_SECONDS: '100' }, 'SESSION_ABSOLUTE_SECONDS']
]) {
    const result = probe(url(module), env);

    assert.notEqual(result.status, 0, `${label} accepted a bad value`);
    assert.match(result.stderr, new RegExp(`Invalid ${label}`));
    pass(`${label} rejects an out-of-range value`);
}

const defaults = probe(url('../src/utils/token.js'), {
    SESSION_IDLE_SECONDS: '',
    SESSION_ABSOLUTE_SECONDS: ''
});
assert.equal(defaults.status, 0, defaults.stderr);
pass('Session settings fall back to safe defaults');

console.log('====================================');
console.log(`SCALE HARDENING TESTS: ${passed} PASSED`);
console.log('====================================');
