import { ALL_ROLES } from '../utils/roles.js';

const VALID_ROLES = new Set(ALL_ROLES);

export function authorizeRoles(...allowedRoles) {
    if (
        allowedRoles.length === 0 ||
        allowedRoles.some(role => !VALID_ROLES.has(role))
    ) {
        throw new Error('Invalid role configuration');
    }

    return function (req, res, next) {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required'
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                code: 'ACCESS_DENIED',
                message: 'Insufficient permissions'
            });
        }

        next();
    };
}
