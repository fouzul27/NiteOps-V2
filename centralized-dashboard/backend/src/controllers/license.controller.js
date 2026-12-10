import { ZodError } from 'zod';

import {
    getLicenseDetails,
    getLicenseHistory,
    renewLicense,
    suspendLicense,
    reactivateLicense,
    updateLicenseLimit
} from '../services/license.service.js';

function handleError(error, req, res, next) {
    if (error instanceof ZodError) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid license request',
            errors: error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            })),
            requestId: req.requestId
        });
    }

    const allowedErrors = {
        ACCESS_DENIED: 403,
        LICENSE_NOT_FOUND: 404,
        INVALID_LICENSE_EXPIRY: 400,
        USER_LIMIT_TOO_LOW: 409
    };

    if (
        Object.hasOwn(
            allowedErrors,
            error.code
        )
    ) {
        return res.status(
            allowedErrors[error.code]
        ).json({
            success: false,
            code: error.code,
            message: error.message,
            requestId: req.requestId
        });
    }

    return next(error);
}

export async function getDetails(req, res, next) {
    try {
        const data = await getLicenseDetails(
            req.params.organizationId
        );

        if (!data) {
            return res.status(404).json({
                success: false,
                code: 'LICENSE_NOT_FOUND',
                message: 'Organization license not found',
                requestId: req.requestId
            });
        }

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data
        });

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getHistory(req, res, next) {
    try {
        const data = await getLicenseHistory(
            req.params.organizationId,
            req.query
        );

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data
        });

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

function createMutationHandler(service, message) {
    return async function (req, res, next) {
        try {
            const data = await service(
                req.params.organizationId,
                req.body,
                req.user.id
            );

            res.set('Cache-Control', 'no-store');

            return res.status(200).json({
                success: true,
                message: data.changed === false
                    ? 'No changes required'
                    : message,
                data
            });

        } catch (error) {
            return handleError(error, req, res, next);
        }
    };
}

export const renew = createMutationHandler(
    renewLicense,
    'License renewed successfully'
);

export const suspend = createMutationHandler(
    suspendLicense,
    'License suspended successfully'
);

export const reactivate = createMutationHandler(
    reactivateLicense,
    'License reactivated successfully'
);

export const updateUserLimit = createMutationHandler(
    updateLicenseLimit,
    'License user limit updated successfully'
);
