import {
    registerOrganization,
    listOrganizations,
    getOrganizationById,
    getOrganizationSummary,
    updateOrganization
} from '../services/organization.service.js';

import {
    registerOrganizationSchema,
    listOrganizationsSchema,
    organizationIdSchema,
    updateOrganizationSchema
} from '../validators/organization.validator.js';
export async function createOrganization(req, res, next) {
    const validation = registerOrganizationSchema.safeParse(
        req.body
    );

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid organization registration details',
            errors: validation.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    try {
        const result = await registerOrganization(
            validation.data,
            req.user.id
        );

        res.set('Cache-Control', 'no-store');

        return res.status(201).json({
            success: true,
            message: 'Organization registered successfully',
            data: result
        });

    } catch (error) {
        if (error.status === 409) {
            return res.status(409).json({
                success: false,
                code: 'REGISTRATION_CONFLICT',
                message: error.message
            });
        }

        if (error.status === 403) {
            return res.status(403).json({
                success: false,
                code: 'ACCESS_DENIED',
                message: 'Organization registration access denied'
            });
        }

        next(error);
    }
}
// Retrieve registered organizations
export async function getOrganizations(req, res, next) {
    const validation = listOrganizationsSchema.safeParse(
        req.query
    );

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid organization listing parameters',
            errors: validation.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    try {
        const result = await listOrganizations(
            validation.data
        );

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data: result
        });

    } catch (error) {
        next(error);
    }
}
// Retrieve individual organization details
export async function getOrganizationDetails(req, res, next) {
    const validation = organizationIdSchema.safeParse(
        req.params
    );

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid organization ID'
        });
    }

    try {
        const organization = await getOrganizationById(
            validation.data.id
        );

        if (!organization) {
            return res.status(404).json({
                success: false,
                code: 'ORGANIZATION_NOT_FOUND',
                message: 'Organization not found'
            });
        }

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data: organization
        });

    } catch (error) {
        next(error);
    }
}
// Retrieve platform-wide organization statistics
export async function getOrganizationsSummary(req, res, next) {
    try {
        const summary = await getOrganizationSummary();

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data: summary
        });

    } catch (error) {
        next(error);
    }
}
// Update registered organization
export async function patchOrganization(req, res, next) {

    const params = organizationIdSchema.safeParse(
        req.params
    );

    if (!params.success) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid organization ID'
        });
    }

    const validation = updateOrganizationSchema.safeParse(
        req.body
    );

    if (!validation.success) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid organization update',
            errors: validation.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    try {
        const result = await updateOrganization(
            params.data.id,
            validation.data,
            req.user.id
        );

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            message: result.changed
                ? 'Organization updated successfully'
                : 'No changes required',
            data: result
        });

    } catch (error) {

        if (error.code === 'ORGANIZATION_NOT_FOUND') {
            return res.status(404).json({
                success: false,
                code: error.code,
                message: 'Organization not found'
            });
        }

        if (error.code === 'ACCESS_DENIED') {
            return res.status(403).json({
                success: false,
                code: error.code,
                message: 'Insufficient permissions'
            });
        }

        next(error);
    }
}