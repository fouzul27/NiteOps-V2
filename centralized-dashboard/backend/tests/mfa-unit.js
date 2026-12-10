// Database-free checks for multi-factor login: the TOTP maths (against the
// RFC 6238 test vectors), secret encryption, the signed challenge and the
// enforcement settings.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

// The service imports the pool, which only connects on first query.
process.env.NODE_ENV ??= 'test';
process.env.DB_HOST ??= 'localhost';
process.env.DB_NAME ??= 'unused';
process.env.DB_USER ??= 'unused';
process.env.DB_PASSWORD ??= 'unused';
process.env.JWT_SECRET ??= randomBytes(48).toString('hex');
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex');

const totp = await import('../src/utils/totp.js');
const mfa = await import('../src/services/mfa.service.js');

let passed = 0;
const pass = name => console.log(`PASS ${++passed}: ${name}`);

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890" (last 6 digits).
const rfcSecret = Buffer.from('12345678901234567890');
assert.equal(totp.totp(rfcSecret, 59_000), '287082');
assert.equal(totp.totp(rfcSecret, 1_111_111_109_000), '081804');
assert.equal(totp.totp(rfcSecret, 1_234_567_890_000), '005924');
pass('TOTP matches the RFC 6238 test vectors');

assert.equal(totp.base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
assert.equal(totp.base32Decode('mzxw 6ytb-oi').toString(), 'foobar');
assert.throws(() => totp.base32Decode('not base32!'));
const random = randomBytes(20);
assert.ok(totp.base32Decode(totp.base32Encode(random)).equals(random));
pass('Base32 round-trips and rejects bad text');

const now = 1_700_000_000_000;
const code = totp.totp(rfcSecret, now);
const step = totp.stepFor(now);
assert.equal(totp.matchStep(rfcSecret, code, { timeMs: now }), step);
assert.equal(totp.matchStep(rfcSecret, code, { timeMs: now + 30_000 }), step);
assert.equal(totp.matchStep(rfcSecret, code, { timeMs: now - 30_000 }), step);
assert.equal(totp.matchStep(rfcSecret, code, { timeMs: now + 120_000 }), null);
pass('A code is accepted one step either side, not further');

for (const bad of ['', '12345', '1234567', 'abcdef', '12 345', undefined, 123456]) {
    assert.equal(totp.matchStep(rfcSecret, bad, { timeMs: now }), null);
}
pass('Malformed codes are refused');

const uri = totp.otpauthUri({
    secret: rfcSecret, account: 'a b@x', issuer: 'NiteOps'
});
assert.match(uri, /^otpauth:\/\/totp\/NiteOps:a%20b%40x\?/);
assert.ok(uri.includes(`secret=${totp.base32Encode(rfcSecret)}`));
assert.ok(uri.includes('period=30') && uri.includes('digits=6'));
pass('The authenticator URI is well formed');

const secret = totp.generateSecret();
const sealed = mfa.encryptSecret(secret);
assert.ok(!sealed.includes(totp.base32Encode(secret)));
assert.ok(mfa.decryptSecret(sealed).equals(secret));
assert.notEqual(mfa.encryptSecret(secret), sealed);
const parts = sealed.split('.');
parts[3] = Buffer.from('tampered').toString('base64url');
assert.throws(() => mfa.decryptSecret(parts.join('.')));
pass('Secrets are encrypted, randomised and tamper-evident');

const user = { id: '3f1c7c58-8f3a-4c43-9d5c-2f2f7a3c9a10', password_hash: 'hash-one' };
const challenge = mfa.createChallenge(user);
const read = mfa.readChallenge(challenge);
assert.equal(read.userId, user.id);
assert.equal(mfa.challengeMatchesPassword(read, 'hash-one'), true);
assert.equal(mfa.challengeMatchesPassword(read, 'hash-two'), false);
pass('A challenge names its user and dies when the password changes');

const [payload, signature] = challenge.split('.');
const forged = Buffer.from(JSON.stringify({
    u: 'other', e: 4_000_000_000, p: 'x'
})).toString('base64url');
for (const bad of [
    `${forged}.${signature}`, `${payload}.AAAA`, payload, '', `${challenge}.x`,
    null, 'a.b', 'x'.repeat(2000)
]) {
    assert.equal(mfa.readChallenge(bad), null);
}
pass('Forged, malformed and oversized challenges are refused');

const realNow = Date.now;
Date.now = () => realNow() + 6 * 60 * 1000;
assert.equal(mfa.readChallenge(challenge), null);
Date.now = realNow;
pass('A challenge expires after five minutes');

delete process.env.MFA_REQUIRED_ROLES;
assert.equal(mfa.mfaRequiredForRole('administrator'), false);
process.env.MFA_REQUIRED_ROLES = 'super_admin, administrator';
assert.equal(mfa.mfaRequiredForRole('administrator'), true);
assert.equal(mfa.mfaRequiredForRole('client'), false);
process.env.MFA_REQUIRED_ROLES = 'root';
assert.throws(() => mfa.requiredRoles(), /MFA_REQUIRED_ROLES/);
pass('Enforcement is off by default and validates role names');

process.env.MFA_REQUIRED_ROLES = 'administrator';
process.env.MFA_ENCRYPTION_KEY = 'short';
assert.throws(() => mfa.assertMfaConfiguration());
assert.equal(mfa.mfaConfigured(), false);
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex');
assert.doesNotThrow(() => mfa.assertMfaConfiguration());
pass('The server refuses to run enforced MFA without a valid key');

console.log(`MFA UNIT CHECKS: ${passed} PASSED`);
process.exit(0);
