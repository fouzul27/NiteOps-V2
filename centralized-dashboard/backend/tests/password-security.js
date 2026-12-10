import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
    hashPassword,
    verifyPassword
} from '../src/utils/password.js';

const password = randomBytes(24).toString('hex');

const hash = await hashPassword(password);

assert.notEqual(hash, password);
console.log('PASS: Password hashing');

assert.equal(
    await verifyPassword(password, hash),
    true
);
console.log('PASS: Correct password verification');

assert.equal(
    await verifyPassword('IncorrectPassword123', hash),
    false
);
console.log('PASS: Incorrect password rejected');

await assert.rejects(
    () => hashPassword('short')
);
console.log('PASS: Short password rejected');

await assert.rejects(
    () => hashPassword('a'.repeat(73))
);
console.log('PASS: Oversized password rejected');

const secondHash = await hashPassword(password);

assert.notEqual(hash, secondHash);
console.log('PASS: Unique password salts');

console.log('\n6/6 password security tests passed.');

const { isWeakPassword } = await import('../src/utils/password.js');

for (const weak of [
    'password123456',
    'Password-123456!',
    'aaaaaaaaaaaa',
    '111111111111',
    'abcabcabcabc',
    '123123123123',
    '1234567890123456',
    'qwertyuiopasdfgh',
    'Administrator'
]) {
    assert.equal(isWeakPassword(weak), true, `${weak} should be weak`);
    await assert.rejects(() => hashPassword(weak), /too common/);
}
console.log('PASS: Common and predictable passwords rejected');

for (const fine of [
    'Temporary-Pass-2026!',
    'correct horse battery',
    randomBytes(12).toString('hex')
]) {
    assert.equal(isWeakPassword(fine), false, `${fine} should be accepted`);
}
console.log('PASS: Ordinary passphrases still accepted');
