
import { z } from 'zod';

export const loginSchema = z.object({
    identifier: z.string()
        .trim()
        .min(3)
        .max(254),

    password: z.string()
        .min(1)
        .max(72)
        .refine(
            value => Buffer.byteLength(value, 'utf8') <= 72,
            'Invalid password length'
        )
}).strict();

export const changePasswordSchema = z.object({
    currentPassword: z.string()
        .min(1)
        .max(72)
        .refine(
            value => Buffer.byteLength(value, 'utf8') <= 72,
            'Invalid current password length'
        ),

    newPassword: z.string()
        .min(12, 'Password must contain at least 12 characters')
        .max(72)
        .refine(
            value => Buffer.byteLength(value, 'utf8') <= 72,
            'Password exceeds maximum allowed length'
        )
}).strict().refine(
    data => data.currentPassword !== data.newPassword,
    {
        message: 'New password must differ from current password',
        path: ['newPassword']
    }
);

const authenticatorCode = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');
const recoveryCode = z.string().trim().min(8).max(16);

// Exactly one of an authenticator code or a recovery code.
function oneFactor(data) {
    return (data.code === undefined) !== (data.recoveryCode === undefined);
}

export const mfaVerifySchema = z.object({
    challengeToken: z.string().min(10).max(1000),
    code: authenticatorCode.optional(),
    recoveryCode: recoveryCode.optional()
}).strict().refine(oneFactor, { message: 'Provide one code' });

export const mfaEnableSchema = z.object({
    code: authenticatorCode
}).strict();

export const mfaProofSchema = z.object({
    password: z.string().min(1).max(72),
    code: authenticatorCode.optional(),
    recoveryCode: recoveryCode.optional()
}).strict().refine(oneFactor, { message: 'Provide one code' });
