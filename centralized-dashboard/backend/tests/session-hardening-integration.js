// Sessions, login auditing and cleanup (scale hardening, migration 020).
//
//   - api_rate_limits is UNLOGGED and sessions.last_seen_at exists
//   - login audit rows carry the request's address, agent and id
//   - failed logins on real accounts are audited, unknown ones are not
//   - idle sessions are refused, active ones are refreshed
//   - cleanup removes long-expired and long-revoked sessions only

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

import pool from '../src/config/database.js';
import app from '../src/app.js';
import { loginUser } from '../src/services/auth.service.js';
import { cleanupSessions } from '../src/services/rate-limit-store.service.js';
import { hashPassword } from '../src/utils/password.js';

const suffix = randomUUID();
// Generated for each run; nothing credential-shaped is stored in the repo.
const password = randomBytes(18).toString('base64url');
const organizationId = randomUUID();
const teamId = randomUUID();
const licenseId = randomUUID();
const leadId = randomUUID();
const userId = randomUUID();
const username = `session-${userId}`;

let passed = 0;
let server;

function pass(name) {
    passed++;
    console.log(`PASS ${passed}: ${name}`);
}

async function auditRows(action) {
    const result = await pool.query(`
        SELECT outcome, metadata, host(ip_address) AS ip,
               user_agent, request_id
        FROM audit_logs
        WHERE actor_id = $1 AND action = $2
        ORDER BY created_at
    `, [userId, action]);

    return result.rows;
}

async function me(token) {
    const response = await fetch(`${server}/api/auth/me`, {
        headers: { Cookie: `niteops_session=${token}` }
    });

    return response.status;
}

async function seedSession({ expired, revokedDaysAgo }) {
    const id = randomUUID();

    await pool.query(`
        INSERT INTO sessions (
            id, user_id, token_hash, expires_at, revoked_at, created_at
        )
        VALUES (
            $1, $2, $3,
            CASE WHEN $4::boolean
                THEN NOW() - INTERVAL '8 days'
                ELSE NOW() + INTERVAL '1 hour' END,
            CASE WHEN $5::integer IS NULL
                THEN NULL
                ELSE NOW() - ($5::integer * INTERVAL '1 day') END,
            NOW() - INTERVAL '9 days'
        )
    `, [id, userId, randomBytes(32).toString('hex'), expired, revokedDaysAgo]);

    return id;
}

async function exists(sessionId) {
    const result = await pool.query(
        'SELECT 1 FROM sessions WHERE id = $1', [sessionId]
    );

    return result.rowCount === 1;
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

    const admin = await pool.query(`
        SELECT id FROM users
        WHERE role = 'super_admin' AND status = 'active'
        LIMIT 1
    `);

    assert.equal(admin.rowCount, 1);

    const dummyHash = await hashPassword(password);

    const setupDb = await pool.connect();
    try {
        await setupDb.query('BEGIN');
        await setupDb.query(`
            INSERT INTO organizations (id, code, name, email, status)
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            organizationId,
            `SESS-${suffix.slice(0, 20)}`,
            `Session Hardening ${suffix}`,
            `${organizationId}@example.invalid`
        ]);

        await setupDb.query(`
            INSERT INTO support_teams (id, organization_id, name, status)
            VALUES ($1, $2, 'Session Support Team', 'active')
        `, [teamId, organizationId]);

        await setupDb.query(`
            INSERT INTO organization_licenses (
                id, organization_id, starts_at, expires_at,
                max_users, created_by
            )
            VALUES (
                $1, $2, NOW() - INTERVAL '1 day',
                NOW() + INTERVAL '365 days', 10, $3
            )
        `, [licenseId, organizationId, admin.rows[0].id]);

        await setupDb.query(`
            INSERT INTO users (
                id, organization_id, team_id, name, username, email,
                password_hash, role, status, must_change_password
            )
            VALUES ($1, $2, $3, 'Session Lead', $4, $5, $6,
                    'administrator', 'active', FALSE)
        `, [
            leadId,
            organizationId,
            teamId,
            `session-lead-${leadId}`,
            `${leadId}@example.invalid`,
            dummyHash
        ]);

        await setupDb.query(`
            INSERT INTO users (
                id, organization_id, team_id, name, username, email,
                password_hash, role, status, must_change_password
            )
            VALUES ($1, $2, $3, 'Session Test', $4, $5, $6,
                    'client', 'active', FALSE)
        `, [
            userId,
            organizationId,
            teamId,
            username,
            `${userId}@example.invalid`,
            dummyHash
        ]);
        await setupDb.query('COMMIT');
    } catch (setupErr) {
        await setupDb.query('ROLLBACK');
        throw setupErr;
    } finally {
        setupDb.release();
    }

    // ---------------------------------------------------- migration 020
    const persistence = await pool.query(`
        SELECT relpersistence
        FROM pg_class
        WHERE relname = 'api_rate_limits'
    `);

    assert.equal(persistence.rows[0].relpersistence, 'u');
    pass('Rate-limit counters are UNLOGGED');

    const column = await pool.query(`
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'sessions' AND column_name = 'last_seen_at'
    `);

    assert.equal(column.rowCount, 1);
    pass('sessions.last_seen_at exists');

    // ------------------------------------------------------ login audit
    const requestId = randomUUID();
    const context = {
        ip: '203.0.113.9',
        userAgent: 'session-hardening-test/1.0',
        requestId
    };

    const login = await loginUser(username, password, context);

    assert.ok(login?.token);

    let rows = await auditRows('user_login');

    assert.equal(rows.length, 1);
    assert.equal(rows[0].ip, '203.0.113.9');
    assert.equal(rows[0].user_agent, 'session-hardening-test/1.0');
    assert.equal(rows[0].request_id, requestId);
    pass('Successful login records address, agent and request id');

    assert.equal(
        await loginUser(username, `${password}-wrong`, context), null
    );

    rows = await auditRows('user_login_failed');

    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, 'failure');
    assert.equal(rows[0].metadata.reason, 'invalid_password');
    assert.equal(rows[0].ip, '203.0.113.9');
    pass('A wrong password is audited as a failure with its source');

    const before = await pool.query(
        'SELECT COUNT(*)::int AS total FROM audit_logs WHERE action = $1',
        ['user_login_failed']
    );

    assert.equal(
        await loginUser(`nobody-${suffix}`, password, context), null
    );

    const after = await pool.query(
        'SELECT COUNT(*)::int AS total FROM audit_logs WHERE action = $1',
        ['user_login_failed']
    );

    assert.equal(after.rows[0].total, before.rows[0].total);
    pass('An unknown identifier writes no audit row');

    await pool.query(
        `UPDATE users SET status = 'inactive' WHERE id = $1`, [userId]
    );

    assert.equal(await loginUser(username, password, context), null);

    rows = await auditRows('user_login_failed');

    assert.equal(rows.length, 2);
    assert.equal(rows[1].metadata.reason, 'inactive_account');

    await pool.query(
        `UPDATE users SET status = 'active' WHERE id = $1`, [userId]
    );

    pass('An inactive account is audited with its own reason');

    // ----------------------------------------------------- idle timeout
    server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () =>
            resolve(`http://127.0.0.1:${listener.address().port}`));

        listener.unref?.();
        app.locals.testListener = listener;
    });

    const fresh = await loginUser(username, password, {});

    assert.equal(await me(fresh.token), 200);
    pass('A fresh session is accepted');

    await pool.query(`
        UPDATE sessions
        SET last_seen_at = NOW() - INTERVAL '10 minutes'
        WHERE token_hash IS NOT NULL AND user_id = $1
    `, [userId]);

    assert.equal(await me(fresh.token), 200);

    const refreshed = await pool.query(`
        SELECT MAX(last_seen_at) > NOW() - INTERVAL '1 minute' AS recent
        FROM sessions
        WHERE user_id = $1
    `, [userId]);

    assert.equal(refreshed.rows[0].recent, true);
    pass('A session idle for 10 minutes is accepted and refreshed');

    await pool.query(`
        UPDATE sessions
        SET last_seen_at = NOW() - INTERVAL '2 hours'
        WHERE user_id = $1
    `, [userId]);

    assert.equal(await me(fresh.token), 401);
    pass('A session idle past the timeout is refused');

    // ------------------------------------------------------------ cleanup
    const longExpired = await seedSession({ expired: true, revokedDaysAgo: null });
    const longRevoked = await seedSession({ expired: false, revokedDaysAgo: 8 });
    const recentlyRevoked = await seedSession({ expired: false, revokedDaysAgo: 1 });
    const active = await seedSession({ expired: false, revokedDaysAgo: null });

    const removed = await cleanupSessions();

    assert.ok(removed >= 2);
    assert.equal(await exists(longExpired), false);
    assert.equal(await exists(longRevoked), false);
    assert.equal(await exists(recentlyRevoked), true);
    assert.equal(await exists(active), true);
    pass('Cleanup removes long-expired and long-revoked sessions only');

    console.log('====================================');
    console.log(`SESSION HARDENING TESTS: ${passed} PASSED`);
    console.log('====================================');

} finally {

    try {
        app.locals.testListener?.close();

        const db = await pool.connect();
        try {
            await db.query('BEGIN');
            await db.query(
                'DELETE FROM audit_logs WHERE organization_id = $1',
                [organizationId]
            );
            await db.query('DELETE FROM sessions WHERE user_id = ANY($1)', [[userId, leadId]]);
            await db.query('DELETE FROM users WHERE id = ANY($1)', [[userId, leadId]]);
            await db.query('DELETE FROM support_teams WHERE id = $1', [teamId]);
            await db.query(
                'DELETE FROM license_history WHERE license_id = $1', [licenseId]
            );
            await db.query(
                'DELETE FROM organization_licenses WHERE id = $1', [licenseId]
            );
            await db.query(
                'DELETE FROM organizations WHERE id = $1', [organizationId]
            );
            await db.query('COMMIT');
        } catch (cleanupErr) {
            await db.query('ROLLBACK');
            throw cleanupErr;
        } finally {
            db.release();
        }
    } catch (error) {
        console.error('Cleanup failed:', error.message);
        process.exitCode = 1;
    }

    await pool.end();
}
