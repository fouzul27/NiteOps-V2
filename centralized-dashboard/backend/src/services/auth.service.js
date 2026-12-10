
import pool from '../config/database.js';
import {
    hashPassword,
    verifyPassword
} from '../utils/password.js';
import { generateToken } from '../utils/token.js';
import { randomBytes } from 'node:crypto';
import {
    challengeMatchesPassword,
    createChallenge,
    readChallenge,
    recordFailedSecondFactor,
    recordSecondFactorLogin,
    userHasMfa,
    verifySecondFactor
} from './mfa.service.js';

const dummyHash = await hashPassword(
    randomBytes(24).toString('hex')
);

function auditContext(context = {}) {
    return [
        context.ip || null,
        context.userAgent
            ? String(context.userAgent).slice(0, 500)
            : null,
        context.requestId || null
    ];
}

export async function loginUser(identifier, password, context = {}) {
    // The rate limiter has usually looked the account up already for this
    // request (context.account: a row, or null when there is no match).
    // Without it, look it up here.
    const result = context.account !== undefined
        ? {
            rowCount: context.account ? 1 : 0,
            rows: context.account ? [context.account] : []
        }
        : await pool.query(`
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
    `, [identifier.trim().toLowerCase()]);

    const user = result.rowCount === 1
        ? result.rows[0]
        : null;

    const validPassword = await verifyPassword(
        password,
        user?.password_hash || dummyHash
    );

    if (
        !user ||
        !validPassword ||
        user.status !== 'active' ||
        (
            user.role !== 'super_admin' &&
            (
                user.organization_status !== 'active' ||
                !user.team_id ||
                user.team_status !== 'active'
            )
        )
    ) {
        // Failed attempts on a real account leave an audit record, so
        // credential guessing is visible. The reason is kept out of the
        // response so it cannot be used to probe accounts.
        if (user) {
            await pool.query(`
                INSERT INTO audit_logs (
                    organization_id, actor_id, action, resource_type,
                    resource_id, outcome, metadata,
                    ip_address, user_agent, request_id
                )
                VALUES (
                    $1, $2, 'user_login_failed', 'user', $2, 'failure',
                    jsonb_build_object('reason', $3::text),
                    $4, $5, $6
                )
            `, [
                user.organization_id,
                user.id,
                validPassword ? 'inactive_account' : 'invalid_password',
                ...auditContext(context)
            ]).catch(error => {
                console.error(
                    'Login audit failed:',
                    error.code || error.name
                );
            });
        }

        return null;
    }

    // Administrators with a second factor get a challenge, not a session.
    // The session is only created in completeMfaLogin, after the code.
    if (await userHasMfa(user.id)) {
        return {
            mfaRequired: true,
            challengeToken: createChallenge(user)
        };
    }

    return createSession(user, context);
}

// Creates the session for a user whose credentials (and second factor, if
// any) have already been verified. Rechecks organization and licence state.
async function createSession(user, context = {}) {
    const session = generateToken(user.id);
    const db = await pool.connect();
    let releaseError;

    try {
        await db.query('BEGIN');

        // AUTH_TRANSACTION_HARDENING
        // Organization lock must precede user lock.

        if (user.role !== 'super_admin') {
            const organization = await db.query(`
                SELECT id, status
                FROM organizations
                WHERE id = $1
                FOR SHARE
            `, [user.organization_id]);

            if (
                organization.rowCount !== 1 ||
                organization.rows[0].status !== 'active'
            ) {
                await db.query('ROLLBACK');
                return null;
            }

            const team = await db.query(`
                SELECT id, name, status
                FROM support_teams
                WHERE id = $1
                  AND organization_id = $2
                FOR SHARE
            `, [user.team_id, user.organization_id]);

            if (
                team.rowCount !== 1 ||
                team.rows[0].status !== 'active'
            ) {
                await db.query('ROLLBACK');
                return null;
            }
        }

        // AUTH_LICENSE_LOCK_V2
        if (user.role !== 'super_admin') {
            const license = await db.query(`
                SELECT id, is_suspended,
                       starts_at <= clock_timestamp() AS started
                FROM organization_licenses
                WHERE organization_id = $1
                FOR SHARE
            `, [user.organization_id]);

            if (
                license.rowCount !== 1 ||
                license.rows[0].is_suspended ||
                !license.rows[0].started
            ) {
                await db.query('ROLLBACK');
                return null;
            }
        }

        const updated = await db.query(`
            UPDATE users
            SET last_login_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE id = $1
              AND status = 'active'
              AND password_hash = $2
              AND role = $3
              AND organization_id IS NOT DISTINCT FROM $4::uuid
              AND team_id IS NOT DISTINCT FROM $5::uuid
            RETURNING
                id,
                name,
                username,
                email,
                role,
                organization_id,
                team_id,
                must_change_password
        `, [
            user.id,
            user.password_hash,
            user.role,
            user.organization_id,
            user.team_id ?? null
        ]);

        if (updated.rowCount !== 1) {
            await db.query('ROLLBACK');
            return null;
        }

        await db.query(`
            INSERT INTO sessions (
                id,
                user_id,
                token_hash,
                expires_at
            )
            VALUES ($1, $2, $3, $4)
        `, [
            session.sessionId,
            user.id,
            session.tokenHash,
            session.expiresAt
        ]);

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome,
                ip_address,
                user_agent,
                request_id
            )
            VALUES (
                $1, $2, 'user_login',
                'user', $2, 'success',
                $3, $4, $5
            )
        `, [
            user.organization_id,
            user.id,
            ...auditContext(context)
        ]);

        await db.query('COMMIT');

        const currentUser = updated.rows[0];

        return {
            token: session.token,
            expiresAt: session.expiresAt,
            user: {
                id: currentUser.id,
                name: currentUser.name,
                username: currentUser.username,
                email: currentUser.email,
                role: currentUser.role,
                organizationId: currentUser.organization_id,
                teamId: currentUser.team_id ?? null,
                teamName: user.team_name ?? null,
                mustChangePassword: currentUser.must_change_password
            }
        };

    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Authentication transaction failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}

export async function completeMfaLogin(challengeToken, factor, context = {}) {
    const challenge = readChallenge(challengeToken);

    if (!challenge) return null;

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
        WHERE u.id = $1
    `, [challenge.userId]);

    const user = result.rows[0];

    if (
        !user ||
        user.status !== 'active' ||
        !challengeMatchesPassword(challenge, user.password_hash) ||
        (
            user.role !== 'super_admin' &&
            (
                user.organization_status !== 'active' ||
                !user.team_id ||
                user.team_status !== 'active'
            )
        )
    ) {
        return null;
    }

    const kind = await verifySecondFactor(user.id, factor);

    if (!kind) {
        await recordFailedSecondFactor(user, context);
        return null;
    }

    await recordSecondFactorLogin(user, kind, context);

    return createSession(user, context);
}

export async function logoutUser(userId, sessionId) {
    const db = await pool.connect();
    let releaseError;

    try {
        await db.query('BEGIN');

        const result = await db.query(`
            UPDATE sessions
            SET revoked_at = NOW()
            WHERE id = $1
              AND user_id = $2
              AND revoked_at IS NULL
            RETURNING id
        `, [sessionId, userId]);

        if (result.rowCount === 1) {
            await db.query(`
                INSERT INTO audit_logs (
                    organization_id,
                    actor_id,
                    action,
                    resource_type,
                    resource_id,
                    outcome
                )
                SELECT
                    organization_id,
                    id,
                    'user_logout',
                    'session',
                    $2,
                    'success'
                FROM users
                WHERE id = $1
            `, [userId, sessionId]);
        }

        await db.query('COMMIT');

    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Authentication transaction failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}

export async function changePassword(
    userId,
    currentPassword,
    newPassword,
    sessionId
) {
    if (!sessionId) {
        return false;
    }
    const db = await pool.connect();
    let releaseError;

    try {
        await db.query('BEGIN');

        const identity = await db.query(`
            SELECT id, organization_id, team_id, role
            FROM users
            WHERE id = $1
              AND status = 'active'
        `, [userId]);

        if (identity.rowCount !== 1) {
            await db.query('ROLLBACK');
            return false;
        }

        const account = identity.rows[0];

        if (account.role !== 'super_admin') {
            const organization = await db.query(`
                SELECT id, status
                FROM organizations
                WHERE id = $1
                FOR SHARE
            `, [account.organization_id]);

            if (
                organization.rowCount !== 1 ||
                organization.rows[0].status !== 'active'
            ) {
                await db.query('ROLLBACK');
                return false;
            }

            const team = await db.query(`
                SELECT id, status
                FROM support_teams
                WHERE id = $1
                  AND organization_id = $2
                FOR SHARE
            `, [account.team_id, account.organization_id]);

            if (
                team.rowCount !== 1 ||
                team.rows[0].status !== 'active'
            ) {
                await db.query('ROLLBACK');
                return false;
            }
        }

        if (account.role !== 'super_admin') {
            const license = await db.query(`
                SELECT id, is_suspended,
                       starts_at <= clock_timestamp() AS started
                FROM organization_licenses
                WHERE organization_id = $1
                FOR SHARE
            `, [account.organization_id]);

            if (
                license.rowCount !== 1 ||
                license.rows[0].is_suspended ||
                !license.rows[0].started
            ) {
                await db.query('ROLLBACK');
                return false;
            }
        }

        const result = await db.query(`
            SELECT id, organization_id, password_hash
            FROM users
            WHERE id = $1
              AND status = 'active'
              AND role = $2
              AND organization_id IS NOT DISTINCT FROM $3::uuid
            FOR UPDATE
        `, [
            userId,
            account.role,
            account.organization_id
        ]);

        if (result.rowCount !== 1) {
            await db.query('ROLLBACK');
            return false;
        }

        const user = result.rows[0];

        // AUTH_SESSION_REVALIDATION_V2
        const session = await db.query(`
            SELECT id
            FROM sessions
            WHERE id = $1
              AND user_id = $2
              AND revoked_at IS NULL
              AND expires_at > clock_timestamp()
            FOR UPDATE
        `, [sessionId, userId]);

        if (session.rowCount !== 1) {
            await db.query('ROLLBACK');
            return false;
        }

        const validPassword = await verifyPassword(
            currentPassword,
            user.password_hash
        );

        if (!validPassword) {
            await db.query('ROLLBACK');
            return false;
        }

        const samePassword = await verifyPassword(
            newPassword,
            user.password_hash
        );

        if (samePassword) {
            await db.query('ROLLBACK');
            return false;
        }

        const newPasswordHash = await hashPassword(
            newPassword
        );

        const stillValid = await db.query(`
            SELECT id
            FROM sessions
            WHERE id = $1
              AND user_id = $2
              AND revoked_at IS NULL
              AND expires_at > clock_timestamp()
        `, [sessionId, userId]);

        if (stillValid.rowCount !== 1) {
            await db.query('ROLLBACK');
            return false;
        }

        await db.query(`
            UPDATE users
            SET password_hash = $1,
                must_change_password = FALSE,
                updated_at = NOW()
            WHERE id = $2
        `, [newPasswordHash, userId]);

        await db.query(`
            UPDATE sessions
            SET revoked_at = NOW()
            WHERE user_id = $1
              AND revoked_at IS NULL
        `, [userId]);

        await db.query(`
            INSERT INTO audit_logs (
                organization_id,
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome
            )
            VALUES (
                $1,
                $2,
                'password_changed',
                'user',
                $2,
                'success'
            )
        `, [user.organization_id, userId]);

        await db.query('COMMIT');

        return true;

    } catch (error) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;

            throw new AggregateError(
                [error, rollbackError],
                'Authentication transaction failed'
            );
        }

        throw error;
    } finally {
        db.release(releaseError);
    }
}
