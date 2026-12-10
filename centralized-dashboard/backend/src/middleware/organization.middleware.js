
export function requireOrganizationAccess(req, res, next) {
    if (!req.user) {
        return res.status(401).json({
            success: false,
            message: 'Authentication required'
        });
    }

    const organizationId = req.params.organizationId;

    if (!organizationId) {
        return res.status(400).json({
            success: false,
            message: 'Organization ID required'
        });
    }

    if (req.user.role === 'super_admin') {
        return next();
    }

    if (req.user.organizationId !== organizationId) {
        return res.status(403).json({
            success: false,
            code: 'ORGANIZATION_ACCESS_DENIED',
            message: 'Access to this organization is denied'
        });
    }

    next();
}
