
import pool from '../config/database.js';

export function requireLicense(access = 'read') {
    if (!['read', 'write'].includes(access)) {
        throw new Error('Invalid license access configuration');
    }

    return async function (req, res, next) {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required'
            });
        }

        // Platform owner retains administrative access.
        if (req.user.role === 'super_admin') {
            return next();
        }

        const organizationId = req.user.organizationId;

        if (!organizationId) {
            return res.status(403).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'Organization access required'
            });
        }

        try {
            const result = await pool.query(`
                SELECT
                    organization_id,
                    license_status AS status,
                    starts_at,
                    expires_at,
                    remaining_days,
                    max_users
                FROM organization_license_status
                WHERE organization_id = $1
            `, [organizationId]);

            if (result.rowCount !== 1) {
                return res.status(403).json({
                    success: false,
                    code: 'LICENSE_NOT_FOUND',
                    message: 'Organization license not found'
                });
            }

            const license = result.rows[0];

            req.license = {
                organizationId: license.organization_id,
                status: license.status,
                startsAt: license.starts_at,
                expiresAt: license.expires_at,
                remainingDays: license.remaining_days,
                maxUsers: license.max_users,
                readOnly: license.status === 'expired'
            };

            if (license.status === 'suspended') {
                return res.status(403).json({
                    success: false,
                    code: 'LICENSE_SUSPENDED',
                    message: 'Organization license is suspended'
                });
            }

            if (license.status === 'scheduled') {
                return res.status(403).json({
                    success: false,
                    code: 'LICENSE_NOT_ACTIVE',
                    message: 'Organization license is not yet active'
                });
            }

            if (license.status === 'expired') {
                if (access === 'write') {
                    return res.status(403).json({
                        success: false,
                        code: 'LICENSE_EXPIRED',
                        message: 'License expired. Read-only access is enabled.'
                    });
                }

                return next();
            }

            if (!['active', 'expiring_soon'].includes(license.status)) {
                return res.status(403).json({
                    success: false,
                    code: 'LICENSE_ACCESS_DENIED',
                    message: 'License access denied'
                });
            }

            next();

        } catch (error) {
            next(error);
        }
    };
}

