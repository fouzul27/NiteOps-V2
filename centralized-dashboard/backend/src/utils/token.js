import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'node:crypto';

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 64) {
    throw new Error(
        'JWT_SECRET must contain at least 64 bytes'
    );
}

const ISSUER = 'niteops-service-desk';
const AUDIENCE = 'niteops-users';

function boundedSeconds(name, fallback, min, max) {
    const value = Number(process.env[name] || fallback);

    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`Invalid ${name} configuration`);
    }

    return value;
}

// A session ends after this long no matter what (absolute cap) ...
export const SESSION_DURATION_SECONDS = boundedSeconds(
    'SESSION_ABSOLUTE_SECONDS', 36000, 900, 86400
);

// ... and sooner when it sits unused for this long (idle timeout).
export const SESSION_IDLE_SECONDS = boundedSeconds(
    'SESSION_IDLE_SECONDS', 1800, 300, 86400
);

export function generateToken(userId, sessionId = randomUUID()) {
    const token = jwt.sign(
        {
            sid: sessionId
        },
        JWT_SECRET,
        {
            algorithm: 'HS256',
            subject: userId,
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: SESSION_DURATION_SECONDS
        }
    );

    return {
        token,
        sessionId,
        tokenHash: hashToken(token),
        expiresAt: new Date(
            jwt.decode(token).exp * 1000
        )
    };
}

export function verifyToken(token) {
    const payload = jwt.verify(token, JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE
    });

    if (
        typeof payload !== 'object' ||
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        typeof payload.exp !== 'number'
    ) {
        throw new Error('Invalid authentication token');
    }

    return payload;
}

export function hashToken(token) {
    return createHash('sha256')
        .update(token)
        .digest('hex');
}
