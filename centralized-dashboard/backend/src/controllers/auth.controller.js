
import {
    loginUser,
    logoutUser,
    changePassword,
    completeMfaLogin
} from '../services/auth.service.js';
import {
    beginEnrollment,
    confirmEnrollment,
    disableMfa,
    getMfaStatus,
    mfaRequiredForRole,
    regenerateRecoveryCodes,
    resetMfaForUser
} from '../services/mfa.service.js';
import {
    loginSchema,
    changePasswordSchema,
    mfaVerifySchema,
    mfaEnableSchema,
    mfaProofSchema
} from '../validators/auth.validator.js';
import { z } from 'zod';

function requestContext(req) {
    return {
        ip: req.ip,
        userAgent: req.get('User-Agent'),
        requestId: req.requestId
    };
}

function sendSession(res, result, mfaEnabled) {
    res.cookie('niteops_session', result.token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        expires: result.expiresAt
    });

    res.setHeader('Cache-Control', 'no-store');

    return res.status(200).json({
        success: true,
        message: 'Login successful',
        user: {
            ...result.user,
            mfaEnabled,
            mfaEnrollmentRequired:
                !mfaEnabled && mfaRequiredForRole(result.user.role)
        }
    });
}

export async function login(req, res, next) {
    try {
        const parsed = loginSchema.safeParse(req.body);

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Invalid login details'
            });
        }

        const { identifier, password } = parsed.data;

        const result = await loginUser(
            identifier,
            password,
            {
                ...requestContext(req),
                account: req.loginAccount
            }
        );

        if (!result) {
            return res.status(401).json({
                success: false,
                message: 'Invalid credentials or inactive account'
            });
        }

        if (result.mfaRequired) {
            res.setHeader('Cache-Control', 'no-store');

            return res.status(200).json({
                success: true,
                mfaRequired: true,
                challengeToken: result.challengeToken,
                message: 'Enter your verification code'
            });
        }

        return sendSession(res, result, false);

    } catch (error) {
        next(error);
    }
}

export async function verifyMfaLogin(req, res, next) {
    try {
        const parsed = mfaVerifySchema.safeParse(req.body);

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Invalid verification details'
            });
        }

        const { challengeToken, code, recoveryCode } = parsed.data;

        const result = await completeMfaLogin(
            challengeToken,
            { code, recoveryCode },
            requestContext(req)
        );

        if (!result) {
            return res.status(401).json({
                success: false,
                code: 'INVALID_MFA_CODE',
                message: 'The code is not valid or has expired. Sign in again if the problem continues.'
            });
        }

        return sendSession(res, result, true);

    } catch (error) {
        next(error);
    }
}

function mfaFailure(res, error, next) {
    if (error?.code && error.status) {
        return res.status(error.status).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    return next(error);
}

export async function mfaStatus(req, res, next) {
    try {
        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            mfa: {
                ...(await getMfaStatus(req.user.id)),
                requiredForRole: mfaRequiredForRole(req.user.role)
            }
        });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export async function mfaSetup(req, res, next) {
    try {
        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            ...(await beginEnrollment(req.user, requestContext(req)))
        });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export async function mfaEnable(req, res, next) {
    try {
        const parsed = mfaEnableSchema.safeParse(req.body);

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Enter the 6-digit code from your authenticator'
            });
        }

        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            ...(await confirmEnrollment(
                req.user, parsed.data.code, requestContext(req)
            ))
        });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export async function mfaDisable(req, res, next) {
    try {
        const parsed = mfaProofSchema.safeParse(req.body);

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Enter your password and a verification code'
            });
        }

        const { password, code, recoveryCode } = parsed.data;

        await disableMfa(
            req.user.id, password, { code, recoveryCode }, requestContext(req)
        );

        return res.status(200).json({ success: true });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export async function mfaRecoveryCodes(req, res, next) {
    try {
        const parsed = mfaProofSchema.safeParse(req.body);

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Enter your password and a verification code'
            });
        }

        const { password, code, recoveryCode } = parsed.data;

        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            ...(await regenerateRecoveryCodes(
                req.user.id, password, { code, recoveryCode },
                requestContext(req)
            ))
        });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export async function mfaReset(req, res, next) {
    try {
        const userId = z.uuid().safeParse(req.params.userId);

        if (!userId.success) {
            return res.status(400).json({
                success: false,
                message: 'Invalid user id'
            });
        }

        await resetMfaForUser(req.user, userId.data, requestContext(req));

        return res.status(200).json({ success: true });
    } catch (error) {
        return mfaFailure(res, error, next);
    }
}

export function getMe(req, res) {
    return res.status(200).json({
        success: true,
        user: req.user
    });
}

export async function logout(req, res, next) {
    try {
        await logoutUser(
            req.user.id,
            req.sessionId
        );

        res.clearCookie('niteops_session', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            path: '/'
        });

        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            message: 'Logout successful'
        });

    } catch (error) {
        next(error);
    }
}



export async function updatePassword(req, res, next) {
    try {
        const parsed = changePasswordSchema.safeParse(
            req.body
        );

        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: 'Invalid password change details',
                errors: parsed.error.issues.map(issue => ({
                    field: issue.path.join('.'),
                    message: issue.message
                }))
            });
        }

        const { currentPassword, newPassword } = parsed.data;

        const changed = await changePassword(
            req.user.id,
            currentPassword,
            newPassword,
            req.sessionId
        );

        if (!changed) {
            return res.status(400).json({
                success: false,
                message: 'Unable to change password. Verify your current password and choose a different new password.'
            });
        }

        res.clearCookie('niteops_session', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict',
            path: '/'
        });

        res.setHeader('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            message: 'Password changed successfully. Please login again.',
            requiresLogin: true
        });

    } catch (error) {
        next(error);
    }
}
