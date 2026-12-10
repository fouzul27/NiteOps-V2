// Multi-factor login against a real database (migration 021).
//
//   - enrolment: wrong code refused, right code turns it on, recovery codes
//   - login: password alone yields a challenge, never a session
//   - second step: wrong code audited, right code opens a session, replays
//     and reused recovery codes are refused, a password change kills the
//     challenge
//   - enforcement: a required role without MFA can only reach enrolment
//   - disable / reset: need proof, are blocked or audited as designed

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import app from '../src/app.js';
import { loginUser, completeMfaLogin } from '../src/services/auth.service.js';
import {
    beginEnrollment,
    confirmEnrollment,
    disableMfa,
    getMfaStatus,
    resetMfaForUser
} from '../src/services/mfa.service.js';
import { hashPassword } from '../src/utils/password.js';
import { base32Decode, totp } from '../src/utils/totp.js';

process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex');
delete process.env.MFA_REQUIRED_ROLES;

const suffix = randomUUID();
const organizationId = randomUUID();
const teamId = randomUUID();
const licenseId = randomUUID();
const password = randomBytes(18).toString('base64url');
const fixtures = {
    admin: { id: randomUUID(), role: 'administrator' },
    // One administrator per organization is allowed, so the second
    // account is a Team Member (also a role that can be required to use MFA).
    other: { id: randomUUID(), role: 'team_member' }
};
const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:3030';

let passed = 0;
let server;

const pass = name => console.log(`PASS ${++passed}: ${name}`);

const usernameOf = key => `mfa-${key}-${fixtures[key].id}`;
const context = { ip: '127.0.0.1', userAgent: 'mfa-test', requestId: randomUUID() };

async function sessionCount(userId) {
    return (await pool.query(
        'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1', [userId]
    )).rows[0].n;
}

async function auditCount(userId, action) {
    return (await pool.query(
        'SELECT COUNT(*)::int AS n FROM audit_logs WHERE resource_id = $1 AND action = $2',
        [userId, action]
    )).rows[0].n;
}

// Each accepted code must be for a later 30-second step than the last one,
// so the test rewinds the stored step when it wants a fresh login.
const rewindStep = userId => pool.query(
    'UPDATE user_mfa SET last_used_step = 0 WHERE user_id = $1', [userId]
);

async function http(path, { method = 'GET', body, token } = {}) {
    const headers = { Origin: origin };

    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Cookie = `niteops_session=${token}`;

    const response = await fetch(`${server}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    return {
        status: response.status,
        cookie: response.headers.get('set-cookie'),
        json: await response.json().catch(() => null)
    };
}

async function cleanup() {
    const ids = Object.values(fixtures).map(user => user.id);

    const db = await pool.connect();
    try {
        await db.query('BEGIN');
        await db.query('DELETE FROM sessions WHERE user_id = ANY($1)', [ids]);
        await db.query(
            'DELETE FROM audit_logs WHERE actor_id = ANY($1) OR organization_id = $2',
            [ids, organizationId]
        );
        await db.query('DELETE FROM users WHERE id = ANY($1)', [ids]);
        await db.query('DELETE FROM support_teams WHERE id = $1', [teamId]);
        await db.query('DELETE FROM license_history WHERE license_id = $1', [licenseId]);
        await db.query('DELETE FROM organization_licenses WHERE id = $1', [licenseId]);
        await db.query('DELETE FROM organizations WHERE id = $1', [organizationId]);
        await db.query('COMMIT');
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

try {

    const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
    if (
        !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '') ||
        (
            !(process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2') &&
            !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || ''))
        )
    ) {
        throw new Error('Tests restricted to local isolated test or development database');
    }

    const superAdmin = await pool.query(`
        SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' LIMIT 1
    `);

    assert.equal(superAdmin.rowCount, 1);

    const passwordHash = await hashPassword(password);

    const setupDb = await pool.connect();
    try {
        await setupDb.query('BEGIN');
        await setupDb.query(`
            INSERT INTO organizations (id, code, name, email, status)
            VALUES ($1, $2, $3, $4, 'active')
        `, [organizationId, `MFA-${suffix.slice(0, 20)}`, `MFA Test ${suffix}`,
            `${organizationId}@example.invalid`]);

        await setupDb.query(`
            INSERT INTO support_teams (id, organization_id, name, status)
            VALUES ($1, $2, 'MFA Support Team', 'active')
        `, [teamId, organizationId]);

        await setupDb.query(`
            INSERT INTO organization_licenses (
                id, organization_id, starts_at, expires_at, max_users, created_by
            )
            VALUES ($1, $2, NOW() - INTERVAL '1 day', NOW() + INTERVAL '365 days', 10, $3)
        `, [licenseId, organizationId, superAdmin.rows[0].id]);

        for (const key of Object.keys(fixtures)) {
            await setupDb.query(`
                INSERT INTO users (
                    id, organization_id, team_id, name, username, email,
                    password_hash, role, status, must_change_password
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', FALSE)
            `, [
                fixtures[key].id, organizationId, teamId, `MFA ${key}`, usernameOf(key),
                `${fixtures[key].id}@example.invalid`, passwordHash,
                fixtures[key].role
            ]);
        }
        await setupDb.query('COMMIT');
    } catch (setupError) {
        await setupDb.query('ROLLBACK');
        throw setupError;
    } finally {
        setupDb.release();
    }

    const admin = {
        id: fixtures.admin.id,
        organization_id: organizationId,
        username: usernameOf('admin'),
        role: 'administrator'
    };

    const listener = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });

    globalThis.__listener = listener;
    server = `http://127.0.0.1:${listener.address().port}`;

    console.log('\n===== WITHOUT MFA =====');

    const plain = await loginUser(usernameOf('admin'), password, context);

    assert.ok(plain?.token, 'normal login still works');
    assert.equal(plain.mfaRequired, undefined);
    pass('An account without MFA signs in exactly as before');

    console.log('\n===== ENROLMENT =====');

    const setup = await beginEnrollment(admin, context);

    assert.match(setup.otpauthUri, /^otpauth:\/\/totp\//);

    const stored = await pool.query(
        'SELECT secret_encrypted, enabled_at FROM user_mfa WHERE user_id = $1',
        [admin.id]
    );

    assert.equal(stored.rows[0].enabled_at, null);
    assert.ok(!stored.rows[0].secret_encrypted.includes(setup.secret));
    pass('A started enrolment stores the secret encrypted and is not active');

    assert.ok((await loginUser(usernameOf('admin'), password, context)).token);
    pass('A pending enrolment does not change login');

    const secret = base32Decode(setup.secret);

    await assert.rejects(
        () => confirmEnrollment(admin, '000000', context),
        { code: 'INVALID_MFA_CODE' }
    );
    assert.equal((await getMfaStatus(admin.id)).enabled, false);
    pass('A wrong confirmation code does not turn MFA on');

    const { recoveryCodes } = await confirmEnrollment(admin, totp(secret), context);

    assert.equal(recoveryCodes.length, 10);
    assert.equal(new Set(recoveryCodes).size, 10);
    assert.match(recoveryCodes[0], /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);

    const status = await getMfaStatus(admin.id);

    assert.equal(status.enabled, true);
    assert.equal(status.recoveryCodesRemaining, 10);
    pass('The right code turns MFA on and issues ten recovery codes');

    const hashed = await pool.query(
        'SELECT code_hash FROM user_mfa_recovery_codes WHERE user_id = $1',
        [admin.id]
    );

    assert.ok(hashed.rows.every(row => !recoveryCodes.includes(row.code_hash)));
    pass('Recovery codes are stored hashed');

    await assert.rejects(
        () => beginEnrollment(admin, context),
        { code: 'MFA_ALREADY_ENABLED' }
    );
    pass('A confirmed enrolment cannot be silently replaced');

    console.log('\n===== SIGN-IN WITH A SECOND STEP =====');

    const before = await sessionCount(admin.id);
    const challenged = await loginUser(usernameOf('admin'), password, context);

    assert.equal(challenged.mfaRequired, true);
    assert.equal(challenged.token, undefined);
    assert.equal(await sessionCount(admin.id), before);
    pass('A correct password alone yields a challenge and no session');

    assert.equal(
        await completeMfaLogin(challenged.challengeToken, { code: '000000' }, context),
        null
    );
    assert.equal(await sessionCount(admin.id), before);
    assert.ok(await auditCount(admin.id, 'user_mfa_failed') >= 1);
    pass('A wrong code is refused and audited');

    await rewindStep(admin.id);

    const good = await completeMfaLogin(
        challenged.challengeToken, { code: totp(secret) }, context
    );

    assert.ok(good?.token);
    assert.equal(good.user.id, admin.id);
    assert.equal(await sessionCount(admin.id), before + 1);
    pass('The right code opens a session');

    assert.equal(
        await completeMfaLogin(challenged.challengeToken, { code: totp(secret) }, context),
        null
    );
    pass('The same code cannot be used twice');

    const withRecovery = await completeMfaLogin(
        challenged.challengeToken, { recoveryCode: recoveryCodes[0] }, context
    );

    assert.ok(withRecovery?.token);
    assert.equal(await auditCount(admin.id, 'mfa_recovery_code_used'), 1);
    assert.equal(
        await completeMfaLogin(
            challenged.challengeToken, { recoveryCode: recoveryCodes[0] }, context
        ),
        null
    );
    assert.equal((await getMfaStatus(admin.id)).recoveryCodesRemaining, 9);
    pass('A recovery code works once and is audited');

    assert.equal(
        await completeMfaLogin(
            challenged.challengeToken,
            { recoveryCode: recoveryCodes[1].toLowerCase().replace('-', ' ') },
            context
        ) !== null,
        true
    );
    pass('Recovery codes tolerate case and separators');

    assert.equal(await completeMfaLogin('garbage', { code: totp(secret) }, context), null);
    assert.equal(await completeMfaLogin(challenged.challengeToken, {}, context), null);
    pass('A bad challenge or an empty answer is refused');

    console.log('\n===== OVER HTTP =====');

    const login = await http('/api/auth/login', {
        method: 'POST',
        body: { identifier: usernameOf('admin'), password }
    });

    assert.equal(login.status, 200);
    assert.equal(login.json.mfaRequired, true);
    assert.equal(login.cookie, null);
    pass('The login endpoint sets no cookie while a second factor is pending');

    const wrong = await http('/api/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: login.json.challengeToken, code: '123456' }
    });

    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.code, 'INVALID_MFA_CODE');
    assert.equal(wrong.cookie, null);
    pass('A wrong code returns 401 and no cookie');

    await rewindStep(admin.id);

    const verified = await http('/api/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: login.json.challengeToken, code: totp(secret) }
    });

    assert.equal(verified.status, 200);
    assert.match(verified.cookie, /niteops_session=/);
    assert.match(verified.cookie, /HttpOnly/i);
    assert.equal(verified.json.user.mfaEnabled, true);
    pass('The right code sets the session cookie');

    const unknownShape = await http('/api/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: login.json.challengeToken, code: '123456', extra: 1 }
    });

    assert.equal(unknownShape.status, 400);
    pass('Unexpected fields are rejected');

    console.log('\n===== PASSWORD CHANGE KILLS THE CHALLENGE =====');

    const staleChallenge = (await loginUser(usernameOf('admin'), password, context))
        .challengeToken;

    await pool.query(
        'UPDATE users SET password_hash = $2 WHERE id = $1',
        [admin.id, await hashPassword(randomBytes(18).toString('base64url'))]
    );
    await rewindStep(admin.id);

    assert.equal(
        await completeMfaLogin(staleChallenge, { code: totp(secret) }, context),
        null
    );
    await pool.query(
        'UPDATE users SET password_hash = $2 WHERE id = $1', [admin.id, passwordHash]
    );
    pass('Changing the password invalidates a pending challenge');

    console.log('\n===== ENFORCEMENT =====');

    process.env.MFA_REQUIRED_ROLES = 'administrator,team_member';

    const unenrolled = await loginUser(usernameOf('other'), password, context);

    assert.ok(unenrolled.token, 'unenrolled admin still gets a session to enrol with');

    const meResponse = await http('/api/auth/me', { token: unenrolled.token });

    assert.equal(meResponse.status, 200);
    assert.equal(meResponse.json.user.mfaEnrollmentRequired, true);
    pass('An unenrolled required role is told it must enrol');

    const blocked = await http('/api/tickets', { token: unenrolled.token });

    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, 'MFA_ENROLLMENT_REQUIRED');
    pass('It cannot reach ordinary endpoints before enrolling');

    const reachSetup = await http('/api/auth/mfa/setup', {
        method: 'POST', body: {}, token: unenrolled.token
    });

    assert.equal(reachSetup.status, 200);
    assert.ok(reachSetup.json.secret);
    pass('It can still reach the enrolment endpoints');

    await rewindStep(admin.id);
    const enrolledLogin = await completeMfaLogin(
        (await loginUser(usernameOf('admin'), password, context)).challengeToken,
        { code: totp(secret) },
        context
    );
    const allowed = await http('/api/tickets', { token: enrolledLogin.token });

    assert.notEqual(allowed.json?.code, 'MFA_ENROLLMENT_REQUIRED');
    assert.equal(allowed.status, 200);
    pass('An enrolled account is not blocked');

    await rewindStep(admin.id);
    await assert.rejects(
        () => disableMfa(admin.id, password, { code: totp(secret) }, context),
        { code: 'MFA_REQUIRED_FOR_ROLE' }
    );
    pass('A required role cannot turn MFA off');

    delete process.env.MFA_REQUIRED_ROLES;

    console.log('\n===== DISABLE AND RESET =====');

    await rewindStep(admin.id);

    await assert.rejects(
        () => disableMfa(admin.id, 'wrong-password-value', { code: totp(secret) }, context),
        { code: 'INVALID_CREDENTIALS' }
    );
    await assert.rejects(
        () => disableMfa(admin.id, password, { code: '000000' }, context),
        { code: 'INVALID_MFA_CODE' }
    );
    assert.equal((await getMfaStatus(admin.id)).enabled, true);
    pass('Turning MFA off needs the password and a valid code');

    await rewindStep(admin.id);
    await disableMfa(admin.id, password, { code: totp(secret) }, context);

    assert.equal((await getMfaStatus(admin.id)).enabled, false);
    assert.equal((await pool.query(
        'SELECT COUNT(*)::int AS n FROM user_mfa_recovery_codes WHERE user_id = $1',
        [admin.id]
    )).rows[0].n, 0);
    assert.ok((await loginUser(usernameOf('admin'), password, context)).token);
    pass('Turning it off removes the secret and recovery codes');

    const again = await beginEnrollment(admin, context);

    await confirmEnrollment(admin, totp(base32Decode(again.secret)), context);

    await assert.rejects(
        () => resetMfaForUser({ id: fixtures.other.id, role: 'team_member' }, admin.id, context),
        { code: 'ACCESS_DENIED' }
    );
    assert.equal((await getMfaStatus(admin.id)).enabled, true);
    pass('Only a super admin can reset someone else');

    const openSession = await sessionCount(admin.id);

    assert.ok(openSession > 0);

    await resetMfaForUser({ id: superAdmin.rows[0].id, role: 'super_admin' }, admin.id, context);

    assert.equal((await getMfaStatus(admin.id)).enabled, false);
    assert.equal((await pool.query(
        'SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL',
        [admin.id]
    )).rows[0].n, 0);
    assert.equal(await auditCount(admin.id, 'mfa_reset'), 1);
    pass('A reset removes MFA, signs the user out everywhere and is audited');

    assert.equal(pool.waitingCount, 0);
    pass('No database connection is left waiting');

    console.log(`MFA INTEGRATION: ${passed} PASSED`);

} finally {

    globalThis.__listener?.close();

    try {
        await cleanup();
    } catch (error) {
        console.error('Cleanup failed:', error.message);
        process.exitCode = 1;
    }

    await pool.end();
}
