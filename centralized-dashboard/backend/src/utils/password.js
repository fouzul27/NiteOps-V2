import { bcryptCompare, bcryptHash } from './bcrypt-pool.js';

const SALT_ROUNDS = 12;

// Passwords that satisfy the length rule but appear at the top of every
// breach list. Compared after lower-casing and dropping punctuation, so
// "Password-123456!" and "password123456" are treated alike. This is a
// floor, not a substitute for a breached-password service.
const COMMON_PASSWORDS = new Set([
    'password1234', 'password12345', 'password123456', 'password1234567',
    'passwordpassword', 'password123password', 'letmein123456',
    'iloveyou1234', 'iloveyou12345', 'iloveyou123456', 'welcome12345',
    'welcome123456', 'welcome1234567', 'administrator', 'administrator1',
    'administrator123', 'admin1234567', 'admin12345678', 'admin123456789',
    'qwertyuiop12', 'qwertyuiopas', 'qwertyuiopasd', 'qwertyuiopasdf',
    'qwertyuiop123', 'qwerty123456', 'qwerty1234567', 'asdfghjkl123',
    'asdfghjklqwe', 'zxcvbnm12345', '1q2w3e4r5t6y', '1qaz2wsx3edc',
    'changeme1234', 'changeme12345', 'changemenow', 'monkey123456',
    'dragon123456', 'football1234', 'baseball1234', 'superman1234',
    'trustno1trustno1', 'abcdefghijkl', 'abcdefghijklm', 'abc123abc123',
    'niteops12345', 'niteops123456', 'nitechspark1', 'nitechspark123'
]);

const SEQUENCES = [
    '01234567890123456789012345678901', '98765432109876543210987654321098',
    'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba',
    'qwertyuiopasdfghjklzxcvbnm'
];

export function isWeakPassword(password) {
    const normalized = password.toLowerCase().replace(/[^a-z0-9]/g, '');

    if (normalized.length === 0) return true;

    // One character repeated: "aaaaaaaaaaaa", "111111111111".
    if (new Set(normalized).size === 1) return true;

    // A short block repeated: "abcabcabcabc", "123123123123".
    for (let size = 1; size <= 4; size++) {
        const block = normalized.slice(0, size);

        if (
            normalized.length >= size * 3 &&
            block.repeat(Math.ceil(normalized.length / size))
                .slice(0, normalized.length) === normalized
        ) {
            return true;
        }
    }

    // A run taken straight from a keyboard or counting sequence.
    if (
        normalized.length >= 12 &&
        SEQUENCES.some(sequence => sequence.includes(normalized))
    ) {
        return true;
    }

    return COMMON_PASSWORDS.has(normalized);
}

export function validatePassword(password) {
    if (typeof password !== 'string') {
        throw new Error('Password must be a string');
    }

    if (password.length < 12) {
        throw new Error(
            'Password must contain at least 12 characters'
        );
    }

    if (Buffer.byteLength(password, 'utf8') > 72) {
        throw new Error(
            'Password must not exceed 72 bytes'
        );
    }

    if (isWeakPassword(password)) {
        throw new Error(
            'Password is too common or too predictable'
        );
    }
}

export async function hashPassword(password) {
    validatePassword(password);

    return bcryptHash(password, SALT_ROUNDS);
}

export async function verifyPassword(password, passwordHash) {
    if (
        typeof password !== 'string' ||
        typeof passwordHash !== 'string' ||
        Buffer.byteLength(password, 'utf8') > 72
    ) {
        return false;
    }

    return bcryptCompare(password, passwordHash);
}
