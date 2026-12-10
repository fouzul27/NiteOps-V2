// Multi-factor login (TOTP) for administrators.
//
// Flow: a correct password for an enrolled user does not create a session.
// It returns a short-lived signed challenge instead; the session is created
// only after a valid authenticator code (or a one-time recovery code) is
// presented with that challenge. See auth.service.js and docs.

import {
    createCipheriv,
    createDecipheriv,
    createHash,
    createHmac,
    randomBytes,
    timingSafeEqual
} from 'node:crypto';

import pool from '../config/database.js';
import { verifyPassword } from '../utils/password.js';
import {
    base32Encode,
    generateSecret,
    matchStep,
    otpauthUri
} from '../utils/totp.js';

const ISSUER = process.env.MFA_ISSUER || 'NiteOps';
const CHALLENGE_SECONDS = 300;
const RECOVERY_CODE_COUNT = 10;
const ROLES = new Set(['super_admin', 'administrator', 'team_member', 'client']);

function mfaError(code, message, status = 400) {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    return error;
}

// ---------------------------------------------------------------- settings

// Roles that must use a second factor, for example
// MFA_REQUIRED_ROLES=super_admin,administrator. Empty means MFA is
// available to everyone but enforced for nobody.
export function requiredRoles() {
    const raw = (process.env.MFA_REQUIRED_ROLES || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);

    for (const role of raw) {
        if (!ROLES.has(role)) {
            throw new Error('Invalid MFA_REQUIRED_ROLES configuration');
        }
    }

    return new Set(raw);
}

export function mfaRequiredForRole(role) {
    return requiredRoles().has(role);
}

function encryptionKey() {
    const hex = process.env.MFA_ENCRYPTION_KEY;

    if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
        throw mfaError(
            'MFA_NOT_CONFIGURED',
            'Multi-factor login is not configured on this server',
            503
        );
    }

    return Buffer.from(hex, 'hex');
}

export function mfaConfigured() {
    try {
        encryptionKey();
        return true;
    } catch {
        return false;
    }
}

// Fails fast at startup when enforcement is on but the key is missing, so
// a misconfigured server cannot lock administrators out later.
export function assertMfaConfiguration() {
    const roles = requiredRoles();

    if (roles.size > 0) {
        encryptionKey();
    }
}

// ------------------------------------------------------------- encryption

export function encryptSecret(secret) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const body = Buffer.concat([cipher.update(secret), cipher.final()]);

    return [
        'v1',
        iv.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        body.toString('base64url')
    ].join('.');
}

export function decryptSecret(stored) {
    const [version, iv, tag, body] = String(stored).split('.');

    if (version !== 'v1' || !iv || !tag || !body) {
        throw new Error('Unreadable MFA secret');
    }

    const decipher = createDecipheriv(
        'aes-256-gcm',
        encryptionKey(),
        Buffer.from(iv, 'base64url')
    );

    decipher.setAuthTag(Buffer.from(tag, 'base64url'));

    return Buffer.concat([
        decipher.update(Buffer.from(body, 'base64url')),
        decipher.final()
    ]);
}

// -------------------------------------------------------------- challenge

function signingKey() {
    return createHash('sha256')
        .update('niteops-mfa-challenge:' + process.env.JWT_SECRET)
        .digest();
}

function fingerprint(passwordHash) {
    return createHash('sha256')
        .update(String(passwordHash))
        .digest('hex')
        .slice(0, 16);
}

// A signed, short-lived proof that the password step succeeded. It carries
// a fingerprint of the password hash, so changing the password invalidates
// any challenge issued before it.
export function createChallenge(user) {
    const payload = Buffer.from(JSON.stringify({
        u: user.id,
        e: Math.floor(Date.now() / 1000) + CHALLENGE_SECONDS,
        p: fingerprint(user.password_hash)
    })).toString('base64url');

    const signature = createHmac('sha256', signingKey())
        .update(payload)
        .digest('base64url');

    return `${payload}.${signature}`;
}

export function readChallenge(token) {
    if (typeof token !== 'string' || token.length > 1000) return null;

    const [payload, signature, extra] = token.split('.');

    if (!payload || !signature || extra !== undefined) return null;

    const expected = createHmac('sha256', signingKey())
        .update(payload)
        .digest();

    const supplied = Buffer.from(signature, 'base64url');

    if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
    ) {
        return null;
    }

    try {
        const data = JSON.parse(
            Buffer.from(payload, 'base64url').toString('utf8')
        );

        if (
            typeof data.u !== 'string' ||
            typeof data.p !== 'string' ||
            !Number.isInteger(data.e) ||
            data.e < Math.floor(Date.now() / 1000)
        ) {
            return null;
        }

        return { userId: data.u, passwordFingerprint: data.p };
    } catch {
        return null;
    }
}

export function challengeMatchesPassword(challenge, passwordHash) {
    return challenge.passwordFingerprint === fingerprint(passwordHash);
}

// ------------------------------------------------------------ recovery codes

function newRecoveryCode() {
    const raw = base32Encode(randomBytes(7)).slice(0, 10);

    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

function hashRecoveryCode(code) {
    return createHash('sha256')
        .update(String(code).toUpperCase().replace(/[^A-Z2-7]/g, ''))
        .digest('hex');
}

async function replaceRecoveryCodes(db, userId) {
    const codes = Array.from(
        { length: RECOVERY_CODE_COUNT },
        newRecoveryCode
    );

    await db.query(
        'DELETE FROM user_mfa_recovery_codes WHERE user_id = $1',
        [userId]
    );

    for (const code of codes) {
        await db.query(`
            INSERT INTO user_mfa_recovery_codes (user_id, code_hash)
            VALUES ($1, $2)
        `, [userId, hashRecoveryCode(code)]);
    }

    return codes;
}

// ------------------------------------------------------------------ audit

async function audit(db, user, action, outcome, context = {}, metadata = {}) {
    await db.query(`
        INSERT INTO audit_logs (
            organization_id, actor_id, action, resource_type,
            resource_id, outcome, metadata,
            ip_address, user_agent, request_id
        )
        VALUES ($1, $2, $3, 'user', $4, $5, $6::jsonb, $7, $8, $9)
    `, [
        user.organization_id ?? null,
        context.actorId ?? user.id,
        action,
        user.id,
        outcome,
        JSON.stringify(metadata),
        context.ip || null,
        context.userAgent ? String(context.userAgent).slice(0, 500) : null,
        context.requestId || null
    ]).catch(error => {
        console.error('MFA audit failed:', error.code || error.name);
    });
}

// ----------------------------------------------------------------- status

export async function getMfaStatus(userId) {
    const result = await pool.query(`
        SELECT
            m.enabled_at,
            (
                SELECT COUNT(*)::int
                FROM user_mfa_recovery_codes c
                WHERE c.user_id = m.user_id AND c.used_at IS NULL
            ) AS recovery_codes_remaining
        FROM user_mfa m
        WHERE m.user_id = $1
    `, [userId]);

    const row = result.rows[0];

    return {
        enabled: Boolean(row?.enabled_at),
        pendingEnrollment: Boolean(row) && !row.enabled_at,
        recoveryCodesRemaining: row?.enabled_at
            ? row.recovery_codes_remaining
            : 0,
        configured: mfaConfigured()
    };
}

export async function userHasMfa(userId) {
    const result = await pool.query(
        'SELECT 1 FROM user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL',
        [userId]
    );

    return result.rowCount === 1;
}

// ------------------------------------------------------------- enrollment

export async function beginEnrollment(user, context = {}) {
    const secret = generateSecret();
    const encrypted = encryptSecret(secret);

    // A confirmed enrolment is never replaced from here. Disable it first.
    const result = await pool.query(`
        INSERT INTO user_mfa (user_id, secret_encrypted)
        VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE
            SET secret_encrypted = EXCLUDED.secret_encrypted,
                updated_at = NOW()
            WHERE user_mfa.enabled_at IS NULL
        RETURNING user_id
    `, [user.id, encrypted]);

    if (result.rowCount !== 1) {
        throw mfaError(
            'MFA_ALREADY_ENABLED',
            'Multi-factor login is already enabled for this account',
            409
        );
    }

    await audit(pool, user, 'mfa_enrollment_started', 'success', context);

    return {
        secret: base32Encode(secret),
        otpauthUri: otpauthUri({
            secret,
            account: user.username,
            issuer: ISSUER
        })
    };
}

export async function confirmEnrollment(user, code, context = {}) {
    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        const row = await db.query(`
            SELECT secret_encrypted, enabled_at
            FROM user_mfa
            WHERE user_id = $1
            FOR UPDATE
        `, [user.id]);

        if (row.rowCount !== 1 || row.rows[0].enabled_at) {
            await db.query('ROLLBACK');
            throw mfaError(
                'MFA_NOT_PENDING',
                'Start the setup before confirming a code',
                409
            );
        }

        const step = matchStep(decryptSecret(row.rows[0].secret_encrypted), code);

        if (step === null) {
            await db.query('ROLLBACK');
            await audit(pool, user, 'mfa_enable_failed', 'failure', context);
            throw mfaError('INVALID_MFA_CODE', 'That code is not valid');
        }

        await db.query(`
            UPDATE user_mfa
            SET enabled_at = NOW(), last_used_step = $2, updated_at = NOW()
            WHERE user_id = $1
        `, [user.id, step]);

        const recoveryCodes = await replaceRecoveryCodes(db, user.id);

        await db.query('COMMIT');
        await audit(pool, user, 'mfa_enabled', 'success', context);

        return { recoveryCodes };

    } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        db.release();
    }
}

// --------------------------------------------------------- second factor

// Accepts an authenticator code or a one-time recovery code. Returns the
// kind that matched ('totp' | 'recovery') or null. Each accepted
// authenticator step and each recovery code works exactly once.
export async function verifySecondFactor(userId, { code, recoveryCode }) {
    if (typeof recoveryCode === 'string' && recoveryCode.trim()) {
        const used = await pool.query(`
            UPDATE user_mfa_recovery_codes
            SET used_at = NOW()
            WHERE user_id = $1
              AND code_hash = $2
              AND used_at IS NULL
              AND EXISTS (
                  SELECT 1 FROM user_mfa m
                  WHERE m.user_id = $1 AND m.enabled_at IS NOT NULL
              )
            RETURNING id
        `, [userId, hashRecoveryCode(recoveryCode)]);

        return used.rowCount === 1 ? 'recovery' : null;
    }

    const row = await pool.query(`
        SELECT secret_encrypted
        FROM user_mfa
        WHERE user_id = $1 AND enabled_at IS NOT NULL
    `, [userId]);

    if (row.rowCount !== 1) return null;

    const step = matchStep(decryptSecret(row.rows[0].secret_encrypted), code);

    if (step === null) return null;

    // The step must be newer than the last one accepted. Doing it in the
    // UPDATE makes a replayed or raced code fail even with two requests.
    const accepted = await pool.query(`
        UPDATE user_mfa
        SET last_used_step = $2, updated_at = NOW()
        WHERE user_id = $1 AND last_used_step < $2
        RETURNING user_id
    `, [userId, step]);

    return accepted.rowCount === 1 ? 'totp' : null;
}

export async function recordFailedSecondFactor(user, context) {
    await audit(pool, user, 'user_mfa_failed', 'failure', context);
}

export async function recordSecondFactorLogin(user, kind, context) {
    if (kind === 'recovery') {
        await audit(pool, user, 'mfa_recovery_code_used', 'success', context);
    }
}

// ----------------------------------------------------- manage enrolment

async function loadUser(userId) {
    const result = await pool.query(`
        SELECT id, organization_id, username, password_hash, role, status
        FROM users WHERE id = $1
    `, [userId]);

    return result.rows[0] ?? null;
}

async function requireFreshProof(userId, password, secondFactor) {
    const user = await loadUser(userId);

    if (!user || !(await verifyPassword(password, user.password_hash))) {
        throw mfaError('INVALID_CREDENTIALS', 'Password is incorrect', 403);
    }

    if (!(await verifySecondFactor(userId, secondFactor))) {
        throw mfaError('INVALID_MFA_CODE', 'That code is not valid', 403);
    }

    return user;
}

export async function regenerateRecoveryCodes(userId, password, secondFactor, context = {}) {
    const user = await requireFreshProof(userId, password, secondFactor);
    const db = await pool.connect();

    try {
        await db.query('BEGIN');
        const recoveryCodes = await replaceRecoveryCodes(db, userId);
        await db.query('COMMIT');
        await audit(pool, user, 'mfa_recovery_codes_regenerated', 'success', context);

        return { recoveryCodes };
    } catch (error) {
        await db.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        db.release();
    }
}

export async function disableMfa(userId, password, secondFactor, context = {}) {
    if (mfaRequiredForRole((await loadUser(userId))?.role)) {
        throw mfaError(
            'MFA_REQUIRED_FOR_ROLE',
            'Your role must keep multi-factor login enabled',
            403
        );
    }

    const user = await requireFreshProof(userId, password, secondFactor);

    await removeEnrolment(userId);
    await audit(pool, user, 'mfa_disabled', 'success', context);
}

// The recovery codes belong to the user, not to the enrolment row, so they
// are removed explicitly. Otherwise they would outlive the secret.
async function removeEnrolment(userId) {
    await pool.query(
        'DELETE FROM user_mfa_recovery_codes WHERE user_id = $1', [userId]
    );
    await pool.query('DELETE FROM user_mfa WHERE user_id = $1', [userId]);
}

// For a lost device. Only a super admin can do this for another user, it
// signs the user out everywhere, and it is audited.
export async function resetMfaForUser(actor, targetId, context = {}) {
    if (actor.role !== 'super_admin') {
        throw mfaError('ACCESS_DENIED', 'Only a super admin can reset MFA', 403);
    }

    const target = await loadUser(targetId);

    if (!target) {
        throw mfaError('USER_NOT_FOUND', 'User not found', 404);
    }

    await removeEnrolment(targetId);
    await pool.query(`
        UPDATE sessions SET revoked_at = NOW()
        WHERE user_id = $1 AND revoked_at IS NULL
    `, [targetId]);

    await audit(pool, target, 'mfa_reset', 'success', {
        ...context,
        actorId: actor.id
    });
}
