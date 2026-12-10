import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import {
    generateToken,
    verifyToken,
    hashToken,
    SESSION_DURATION_SECONDS
} from '../src/utils/token.js';

const userId = randomUUID();

const session = generateToken(userId);

assert.ok(session.token);
console.log('PASS: JWT generation');

const payload = verifyToken(session.token);

assert.equal(payload.sub, userId);
console.log('PASS: User identity verification');

assert.equal(payload.sid, session.sessionId);
console.log('PASS: Session identity verification');

assert.equal(
    payload.exp - payload.iat,
    SESSION_DURATION_SECONDS
);
console.log('PASS: Token expiry configuration');

assert.equal(
    session.tokenHash,
    hashToken(session.token)
);

assert.notEqual(
    session.tokenHash,
    session.token
);
console.log('PASS: Secure token hashing');

assert.throws(
    () => verifyToken('invalid-token')
);
console.log('PASS: Invalid token rejected');

const parts = session.token.split('.');
parts[1] = Buffer.from(
    JSON.stringify({
        ...payload,
        sub: randomUUID()
    })
).toString('base64url');

assert.throws(
    () => verifyToken(parts.join('.'))
);
console.log('PASS: Tampered token rejected');

const secondSession = generateToken(userId);

assert.notEqual(
    session.sessionId,
    secondSession.sessionId
);

assert.notEqual(
    session.token,
    secondSession.token
);
console.log('PASS: Unique session tokens');

console.log('\n8/8 token security tests passed.');
