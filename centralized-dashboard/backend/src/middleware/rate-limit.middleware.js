import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import pool from '../config/database.js';
import {
    PostgresRateLimitStore
} from '../services/rate-limit-store.service.js';
import { readChallenge } from '../services/mfa.service.js';

export function createLimiter(
    namespace,
    limit,
    windowMs,
    keyGenerator,
    { failOpen = false } = {}
) {
    return rateLimit({
        windowMs,
        limit,
        store: new PostgresRateLimitStore(namespace),
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        // Throttles that protect credentials fail closed. Broad traffic
        // limits fail open, so a slow database cannot turn every request
        // into an error.
        passOnStoreError: failOpen,
        // RATE_LIMIT_NAMESPACE_KEYS_V2
        keyGenerator: async req => {
            const key = keyGenerator
                ? await keyGenerator(req)
                : ipKeyGenerator(req.ip);

            return namespace + ':' + key;
        },
        handler: (req, res) => {
            res.status(429).json({
                success: false,
                code: 'RATE_LIMIT_EXCEEDED',
                message: 'Too many requests. Try again later.',
                requestId: req.requestId
            });
        }
    });
}

const userKey = req => {
    if (!req.user?.id) {
        throw new Error('Authenticated rate limiter requires user');
    }

    return req.user.id;
};

// GLOBAL_IP_LIMIT: requests per minute per client IP, before login.
// Behind a proxy this is only meaningful when TRUST_PROXY_HOPS is correct;
// otherwise every user shares the proxy's address (see the deployment guide).
const globalIpLimit = Number(process.env.GLOBAL_IP_LIMIT || 6000);

if (
    !Number.isSafeInteger(globalIpLimit) ||
    globalIpLimit < 600 ||
    globalIpLimit > 1000000
) {
    throw new Error('Invalid GLOBAL_IP_LIMIT configuration');
}

export const globalLimiter = createLimiter(
    'global_ip', globalIpLimit, 60000, undefined, { failOpen: true }
);

export const authenticatedLimiter = createLimiter(
    'authenticated_user', 600, 60000, userKey, { failOpen: true }
);

// SHARED_NETWORK_LOGIN_LIMIT
const loginIpLimit = Number(
    process.env.LOGIN_IP_LIMIT || 300
);

if (
    !Number.isSafeInteger(loginIpLimit) ||
    loginIpLimit < 150 ||
    loginIpLimit > 1000
) {
    throw new Error('Invalid LOGIN_IP_LIMIT configuration');
}

export const loginIpLimiter = createLimiter(
    'login_ip', loginIpLimit, 900000
);

// Resolves the login identifier to an account once per request.
async function loginSubject(req) {
    if (req.loginSubject) return req.loginSubject;

    const identifier = req.body?.identifier;

    if (
        typeof identifier !== 'string' ||
        identifier.length > 254 ||
        !identifier.trim()
    ) {
        req.loginSubject = 'invalid:' + ipKeyGenerator(req.ip);
        return req.loginSubject;
    }

    const normalized = identifier.trim().toLowerCase();

    // The full account row is fetched once here and handed to the login
    // handler (req.loginAccount), so a login does one lookup, not two.
    const result = await pool.query(`
        SELECT
            u.id,
            u.organization_id,
            u.team_id,
            u.name,
            u.username,
            u.email,
            u.password_hash,
            u.role,
            u.status,
            u.must_change_password,
            o.status AS organization_status,
            st.status AS team_status,
            st.name AS team_name
        FROM users u
        LEFT JOIN organizations o
            ON o.id = u.organization_id
        LEFT JOIN support_teams st
            ON st.id = u.team_id
           AND st.organization_id = u.organization_id
        WHERE LOWER(u.username) = $1
           OR LOWER(u.email) = $1
        LIMIT 2
    `, [normalized]);

    req.loginAccount = result.rowCount === 1
        ? result.rows[0]
        : null;

    req.loginSubject = result.rowCount === 1
        ? 'account:' + result.rows[0].id
        : 'identifier:' + normalized;

    return req.loginSubject;
}

// Guessing limit per account AND source address: someone else cannot lock a
// user out by failing logins from their own address.
export const loginIdentifierLimiter = createLimiter(
    'login_identifier',
    10,
    900000,
    async req => {
        const subject = await loginSubject(req);

        return subject.startsWith('invalid:')
            ? subject
            : subject + ':' + ipKeyGenerator(req.ip);
    }
);

// Account-wide ceiling across all addresses. Much higher than the per-source
// limit, so it only trips on distributed guessing, not on a single prankster.
export const loginAccountLimiter = createLimiter(
    'login_account',
    100,
    900000,
    loginSubject
);

// Second-factor attempts. A six-digit code is guessable in bulk, so these
// are tight and fail closed. Keyed on the account the challenge belongs to.
function mfaSubject(req) {
    const challenge = readChallenge(req.body?.challengeToken);

    return challenge
        ? 'account:' + challenge.userId
        : 'invalid:' + ipKeyGenerator(req.ip);
}

export const mfaIpLimiter = createLimiter(
    'mfa_ip', loginIpLimit, 900000
);

export const mfaAttemptLimiter = createLimiter(
    'mfa_attempt',
    8,
    900000,
    req => {
        const subject = mfaSubject(req);

        return subject.startsWith('invalid:')
            ? subject
            : subject + ':' + ipKeyGenerator(req.ip);
    }
);

export const mfaAccountLimiter = createLimiter(
    'mfa_account', 30, 900000, mfaSubject
);

export const mfaManageLimiter = createLimiter(
    'mfa_manage', 15, 900000, userKey
);

export const passwordChangeLimiter = createLimiter(
    'password_change', 5, 900000, userKey
);

export const passwordResetLimiter = createLimiter(
    'password_reset', 10, 900000, userKey
);

export const accountCreationLimiter = createLimiter(
    'account_creation', 60, 900000, userKey
);

export const attachmentLimiter = createLimiter(
    'attachment_upload', 10, 60000, userKey
);
