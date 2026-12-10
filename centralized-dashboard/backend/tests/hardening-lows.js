// Database-free checks for the Low findings fixed after the assessment:
// log scrubbing (L5), and image framing tolerance (L4).

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { scrubLogText } from '../src/utils/log-scrub.js';
import { neutraliseCsv } from '../src/utils/csv-safe.js';
import { validateAttachmentFile } from '../src/validators/attachment.validator.js';

let passed = 0;
const pass = name => console.log(`PASS ${++passed}: ${name}`);

// Every secret-shaped value is generated per run, so nothing in this file
// resembles a real credential to a secret scanner.
const b64 = value => Buffer.from(value).toString('base64url');
const rand = bytes => randomBytes(bytes).toString('hex');
const jwt = [
    b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    b64(JSON.stringify({ sub: rand(6) })),
    rand(16)
].join('.');
const secretValue = `${rand(5)}${rand(5)}`;
const dbSecret = rand(8);
const keyId = `AKIA${rand(8).toUpperCase()}`;

for (const [input, leak] of [
    [`failed for Authorization: Bearer ${jwt}`, jwt],
    [`token=${jwt}`, jwt],
    [`{"password":"${secretValue}"}`, secretValue],
    [`password: ${secretValue}`, secretValue],
    [`connect postgres://app:${dbSecret}@db:5432/x`, dbSecret],
    [`key ${keyId}`, keyId]
]) {
    assert.ok(!scrubLogText(input).includes(leak), `leaked from: ${input}`);
}
pass('Credential-shaped text is masked in logs');

assert.equal(
    scrubLogText('relation "tickets" does not exist'),
    'relation "tickets" does not exist'
);
assert.equal(scrubLogText(undefined), undefined);
assert.ok(scrubLogText('x'.repeat(10000)).length < 4100);
pass('Ordinary messages are kept and long ones truncated');

const file = (name, bytes) => ({
    originalname: name,
    mimetype: name.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
    size: bytes.length,
    buffer: bytes
});

const accepts = candidate => {
    try { validateAttachmentFile(candidate); return true; }
    catch { return false; }
};

const jpeg = Buffer.concat([
    Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]),
    Buffer.alloc(64, 1),
    Buffer.from([0xFF, 0xD9])
]);

assert.equal(accepts(file('a.jpg', jpeg)), true);
assert.equal(accepts(file('a.jpg', Buffer.concat([jpeg, Buffer.alloc(8)]))), true);
pass('A JPEG with a few trailing bytes is accepted');

assert.equal(
    accepts(file('a.jpg', Buffer.concat([
        Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64, 1)
    ]))),
    false
);
assert.equal(accepts(file('a.jpg', Buffer.concat([jpeg, Buffer.alloc(4096)]))), false);
pass('A JPEG with no end marker, or a long tail, is still refused');

const webp = size => {
    const body = Buffer.alloc(size, 0);
    body.write('RIFF', 0);
    body.writeUInt32LE(size - 8, 4);
    body.write('WEBP', 8);
    body.write('VP8 ', 12);
    return body;
};

assert.equal(accepts(file('a.webp', webp(64))), true);
assert.equal(accepts(file('a.webp', Buffer.concat([webp(64), Buffer.alloc(2)]))), true);
assert.equal(accepts(file('a.webp', Buffer.concat([webp(64), Buffer.alloc(4096)]))), false);
const truncated = webp(64).subarray(0, 40);
assert.equal(accepts(file('a.webp', truncated)), false);
pass('WebP padding is tolerated; truncation and large tails are refused');

const csv = (input, expected, label) =>
    assert.equal(neutraliseCsv(input), expected, label ?? input);

csv('a,b,c\n1,2,3', 'a,b,c\n1,2,3');
csv('=1+1,x', "'=1+1,x");
csv('x,+cmd|calc,@SUM(A1)', "x,'+cmd|calc,'@SUM(A1)");
csv('"=HYPERLINK(1)",x', `'"=HYPERLINK(1)",x`);
csv('name;=1', "name;'=1");
csv('-cmd,ok', "'-cmd,ok");
pass('CSV cells that start like formulas are neutralised');

csv('-5,-1,250.75,-2.5', '-5,-1,250.75,-2.5');
csv('"a,=b",c', '"a,=b",c');
csv('"line1\n=bad",c', '"line1\n=bad",c');
csv('a,b,\r\n1,2,\r\n', 'a,b,\r\n1,2,\r\n');
csv('"say ""=hi""",x', '"say ""=hi""",x');
csv('', '');
pass('Negative numbers, quoted text and CRLF line endings are left alone');

console.log(`HARDENING LOWS: ${passed} PASSED`);
