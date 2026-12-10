
import { Router } from 'express';
import {
    loginIpLimiter,
    loginIdentifierLimiter,
    loginAccountLimiter,
    passwordChangeLimiter,
    mfaIpLimiter,
    mfaAttemptLimiter,
    mfaAccountLimiter,
    mfaManageLimiter
} from '../middleware/rate-limit.middleware.js';
import {
    login,
    getMe,
    logout,
    updatePassword,
    verifyMfaLogin,
    mfaStatus,
    mfaSetup,
    mfaEnable,
    mfaDisable,
    mfaRecoveryCodes,
    mfaReset
} from '../controllers/auth.controller.js';
import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';
import { PASSWORD_POOL_SIZE } from '../utils/bcrypt-pool.js';

const router = Router();

// AUTH_LOGIN_CONCURRENCY_V3
// Hashing runs in worker threads (utils/bcrypt-pool.js), so the cap follows
// the pool size instead of protecting the event loop. A request over the cap
// is turned away BEFORE the login rate limiters run, so a busy response never
// uses up the caller's login quota.
const MAX_ACTIVE_LOGINS = Number(
    process.env.MAX_ACTIVE_LOGINS || Math.max(8, PASSWORD_POOL_SIZE * 4)
);

if (
    !Number.isInteger(MAX_ACTIVE_LOGINS) ||
    MAX_ACTIVE_LOGINS < 1 ||
    MAX_ACTIVE_LOGINS > 1000
) {
    throw new Error('Invalid MAX_ACTIVE_LOGINS configuration');
}

let activeLogins = 0;

function loginSlot(req, res, next) {
    if (activeLogins >= MAX_ACTIVE_LOGINS) {
        // Jitter spreads the retries of a login wave.
        res.setHeader('Retry-After', String(2 + Math.floor(Math.random() * 4)));

        return res.status(503).json({
            success: false,
            code: 'AUTH_BUSY',
            message: 'Authentication is busy. Please retry shortly.'
        });
    }

    activeLogins++;

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        activeLogins--;
    };

    res.once('finish', release);
    res.once('close', release);

    return next();
}



function validateOrigin(req, res, next) {
    const origin = req.get('Origin');

    const allowedOrigin =
        process.env.FRONTEND_ORIGIN ||
        'http://localhost:3030';

    if (origin && origin !== allowedOrigin) {
        return res.status(403).json({
            success: false,
            message: 'Origin not allowed'
        });
    }

    if (!req.is('application/json')) {
        return res.status(415).json({
            success: false,
            message: 'JSON request required'
        });
    }

    next();
}

router.post(
    '/login',
    validateOrigin,
    loginSlot,
    loginIpLimiter,
    loginIdentifierLimiter,
    loginAccountLimiter,
    login
);
router.post(
    '/mfa/verify',
    validateOrigin,
    mfaIpLimiter,
    mfaAttemptLimiter,
    mfaAccountLimiter,
    verifyMfaLogin
);

router.get('/mfa', authenticate, requirePasswordChanged, mfaStatus);
router.post('/mfa/setup', authenticate, requirePasswordChanged, mfaManageLimiter, mfaSetup);
router.post('/mfa/enable', authenticate, requirePasswordChanged, mfaManageLimiter, mfaEnable);
router.post('/mfa/disable', authenticate, requirePasswordChanged, mfaManageLimiter, mfaDisable);
router.post(
    '/mfa/recovery-codes',
    authenticate,
    requirePasswordChanged,
    mfaManageLimiter,
    mfaRecoveryCodes
);
router.post(
    '/mfa/reset/:userId',
    authenticate,
    requirePasswordChanged,
    mfaManageLimiter,
    mfaReset
);

router.get('/me', authenticate, getMe);
router.post('/logout', authenticate, logout);



router.post(
    '/change-password',
    authenticate,
    passwordChangeLimiter,
    updatePassword
);

export default router;



