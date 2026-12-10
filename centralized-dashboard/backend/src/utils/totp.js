// RFC 6238 time-based one-time passwords (HMAC-SHA1, 6 digits, 30 s), the
// profile every authenticator app supports. Uses only node:crypto.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
    let bits = 0;
    let value = 0;
    let output = '';

    for (const byte of buffer) {
        value = (value << 8) | byte;
        bits += 8;

        while (bits >= 5) {
            output += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }

    if (bits > 0) {
        output += ALPHABET[(value << (5 - bits)) & 31];
    }

    return output;
}

export function base32Decode(text) {
    const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
    let bits = 0;
    let value = 0;
    const bytes = [];

    for (const character of clean) {
        const index = ALPHABET.indexOf(character);

        if (index === -1) {
            throw new Error('Invalid base32 text');
        }

        value = (value << 5) | index;
        bits += 5;

        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }

    return Buffer.from(bytes);
}

export function generateSecret() {
    return randomBytes(20);
}

export function stepFor(timeMs = Date.now()) {
    return Math.floor(timeMs / 1000 / TOTP_PERIOD_SECONDS);
}

export function hotp(secret, counter) {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));

    const digest = createHmac('sha1', secret).update(message).digest();
    const offset = digest[digest.length - 1] & 15;
    const binary =
        ((digest[offset] & 0x7f) << 24) |
        (digest[offset + 1] << 16) |
        (digest[offset + 2] << 8) |
        digest[offset + 3];

    return String(binary % 10 ** TOTP_DIGITS)
        .padStart(TOTP_DIGITS, '0');
}

export function totp(secret, timeMs = Date.now()) {
    return hotp(secret, stepFor(timeMs));
}

// Returns the matching step (so the caller can refuse replays), or null.
// `window` allows for clock drift: one step either side by default.
export function matchStep(secret, code, { timeMs = Date.now(), window = 1 } = {}) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
        return null;
    }

    const supplied = Buffer.from(code);
    const current = stepFor(timeMs);
    let matched = null;

    // Every step is compared, so timing does not reveal which one matched.
    for (let offset = -window; offset <= window; offset++) {
        const step = current + offset;
        const expected = Buffer.from(hotp(secret, step));

        if (timingSafeEqual(expected, supplied) && matched === null) {
            matched = step;
        }
    }

    return matched;
}

export function otpauthUri({ secret, account, issuer }) {
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
    const params = new URLSearchParams({
        secret: base32Encode(secret),
        issuer,
        algorithm: 'SHA1',
        digits: String(TOTP_DIGITS),
        period: String(TOTP_PERIOD_SECONDS)
    });

    return `otpauth://totp/${label}?${params}`;
}
