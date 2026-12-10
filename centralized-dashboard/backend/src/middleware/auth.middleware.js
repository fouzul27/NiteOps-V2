import { authenticatedLimiter } from './rate-limit.middleware.js';
import { mfaRequiredForRole } from '../services/mfa.service.js';

import pool from '../config/database.js';
import {
    verifyToken,
    hashToken,
    SESSION_IDLE_SECONDS
} from '../utils/token.js';

const MFA_ENROLLMENT_PATHS = new Set([
    '/api/auth/me',
    '/api/auth/logout',
    '/api/auth/change-password'
]);

export async function authenticate(req, res, next) {
    res.setHeader('Cache-Control', 'no-store');

    const token = req.cookies?.niteops_session;

    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Authentication required'
        });
    }

    let payload;

    try {
        payload = verifyToken(token);
    } catch {
        return res.status(401).json({
            success: false,
            message: 'Invalid or expired session'
        });
    }

    try {
        const result = await pool.query(`
            SELECT
                u.id,
                u.name,
                u.username,
                u.email,
                u.role,
                u.organization_id,
                u.team_id,
                u.status,
                u.must_change_password,
                o.status AS organization_status,
                st.status AS team_status,
                st.name AS team_name,
                s.id AS session_id,
                (m.user_id IS NOT NULL) AS mfa_enabled
            FROM sessions s
            JOIN users u
                ON u.id = s.user_id
            LEFT JOIN user_mfa m
                ON m.user_id = u.id
               AND m.enabled_at IS NOT NULL
            LEFT JOIN organizations o
                ON o.id = u.organization_id
            LEFT JOIN support_teams st
                ON st.id = u.team_id
               AND st.organization_id = u.organization_id
            WHERE s.id = $1
              AND s.user_id = $2
              AND s.token_hash = $3
              AND s.revoked_at IS NULL
              AND s.expires_at > NOW()
              AND s.last_seen_at >
                  NOW() - ($4::integer * INTERVAL '1 second')
        `, [
            payload.sid,
            payload.sub,
            hashToken(token),
            SESSION_IDLE_SECONDS
        ]);

        if (result.rowCount !== 1) {
            return res.status(401).json({
                success: false,
                message: 'Session expired or revoked'
            });
        }

        const user = result.rows[0];

        if (user.status !== 'active') {
            return res.status(403).json({
                success: false,
                message: 'Account is inactive'
            });
        }

        if (
            user.role !== 'super_admin' &&
            user.organization_status !== 'active'
        ) {
            return res.status(403).json({
                success: false,
                message: 'Organization is inactive'
            });
        }

        if (
            user.role !== 'super_admin' &&
            (!user.team_id || user.team_status !== 'active')
        ) {
            return res.status(403).json({
                success: false,
                message: 'Support team is inactive'
            });
        }

        req.user = {
            id: user.id,
            name: user.name,
            username: user.username,
            email: user.email,
            role: user.role,
            organizationId: user.organization_id,
            teamId: user.team_id ?? null,
            teamName: user.team_name ?? null,
            mustChangePassword: user.must_change_password,
            mfaEnabled: user.mfa_enabled,
            mfaEnrollmentRequired:
                !user.mfa_enabled && mfaRequiredForRole(user.role)
        };

        req.sessionId = user.session_id;

        // A role that must use MFA but has not enrolled can only reach the
        // pages needed to enrol (or sign out).
        if (
            req.user.mfaEnrollmentRequired &&
            !MFA_ENROLLMENT_PATHS.has(req.originalUrl.split('?')[0]) &&
            !req.originalUrl.startsWith('/api/auth/mfa/')
        ) {
            return res.status(403).json({
                success: false,
                code: 'MFA_ENROLLMENT_REQUIRED',
                message: 'Set up multi-factor login to continue'
            });
        }

        // Record activity at most once every five minutes per session so
        // the idle timeout does not add a write to every request.
        await pool.query(`
            UPDATE sessions
            SET last_seen_at = NOW()
            WHERE id = $1
              AND last_seen_at < NOW() - INTERVAL '5 minutes'
        `, [user.session_id]).catch(() => {});

        return authenticatedLimiter(req, res, next);

    } catch (error) {
        next(error);
    }
}

export function requirePasswordChanged(req, res, next) {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            message: 'Authentication required'
        });
    }

    if (req.user.mustChangePassword) {
        return res.status(403).json({
            success: false,
            code: 'PASSWORD_CHANGE_REQUIRED',
            message: 'Change your temporary password first'
        });
    }

    next();
}
