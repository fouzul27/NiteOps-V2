import { ZodError } from 'zod';

import {
    createClient,
    listUsers,
    getUserDetails,
    updateUserProfile,
    updateUserStatus,
    resetUserPassword
} from '../services/user.service.js';
import {
    createSupportTeam,
    getTeamOrganizationId
} from '../services/team.service.js';

import {
    userIdSchema,
    userOrganizationSchema,
    createClientSchema,
    createTeamMemberSchema,
    createTeamLeadSchema,
    userListSchema,
    updateUserSchema,
    updateUserStatusSchema,
    resetUserPasswordSchema
} from '../validators/user.validator.js';

const emptyObject = object => {
    if (
        object !== undefined &&
        (
            object === null ||
            typeof object !== 'object' ||
            Array.isArray(object) ||
            Object.keys(object).length > 0
        )
    ) {
        const error = new Error(
            'Unexpected request parameters'
        );

        error.code = 'INVALID_REQUEST';
        throw error;
    }
};

const ERROR_STATUS = Object.freeze({
    INVALID_REQUEST: 400,
    PASSWORD_UNCHANGED: 400,
    TEAM_REQUIRED: 400,

    ACCESS_DENIED: 403,
    ORGANIZATION_ACCESS_DENIED: 403,
    ORGANIZATION_INACTIVE: 403,
    TEAM_ACCESS_DENIED: 403,
    TEAM_INACTIVE: 403,
    LICENSE_NOT_FOUND: 403,
    LICENSE_SUSPENDED: 403,
    LICENSE_NOT_ACTIVE: 403,
    LICENSE_EXPIRED: 403,
    LICENSE_ACCESS_DENIED: 403,

    USER_NOT_FOUND: 404,
    ORGANIZATION_NOT_FOUND: 404,
    TEAM_NOT_FOUND: 404,

    USER_ALREADY_EXISTS: 409,
    USER_LIMIT_REACHED: 409,
    TEAM_ALREADY_EXISTS: 409,
    TEAM_LEAD_REQUIRED: 409,
    TEAM_LEAD_ALREADY_EXISTS: 409,
    VERSION_CONFLICT: 409
});

function handleError(error, req, res, next) {
    if (error instanceof ZodError) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid request data',
            errors: error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    if (Object.hasOwn(ERROR_STATUS, error.code)) {
        return res.status(
            ERROR_STATUS[error.code]
        ).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    return next(error);
}

function respond(res, status, data, message) {
    res.set('Cache-Control', 'no-store');

    return res.status(status).json({
        success: true,
        ...(message ? {message} : {}),
        data
    });
}

export async function getUsers(req, res, next) {
    try {
        const filters = userListSchema.parse(req.query);

        const result = await listUsers(
            req.user.id,
            filters
        );

        return respond(res, 200, result);

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getOrganizationUsers(
    req, res, next
) {
    try {
        const {organizationId} =
            userOrganizationSchema.parse(req.params);

        const filters =
            userListSchema.parse(req.query);

        const result = await listUsers(
            req.user.id,
            filters,
            organizationId
        );

        return respond(res, 200, result);

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getMyProfile(req, res, next) {
    try {
        emptyObject(req.query);

        const result = await getUserDetails(
            req.user.id,
            req.user.id
        );

        return respond(res, 200, result);

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getUser(req, res, next) {
    try {
        emptyObject(req.query);

        const {id} =
            userIdSchema.parse(req.params);

        const result = await getUserDetails(
            req.user.id,
            id
        );

        return respond(res, 200, result);

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function createClientAccount(
    req, res, next
) {
    try {
        emptyObject(req.query);

        const {organizationId} =
            userOrganizationSchema.parse(req.params);

        const input =
            createClientSchema.parse(req.body);

        const result = await createClient(
            req.user.id,
            organizationId,
            input
        );

        return respond(
            res,
            201,
            result,
            'Client account created successfully'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function createTeamMemberAccount(
    req, res, next
) {
    try {
        emptyObject(req.query);

        const {organizationId} =
            userOrganizationSchema.parse(req.params);

        const input =
            createTeamMemberSchema.parse(req.body);

        const result = await createClient(
            req.user.id,
            organizationId,
            input,
            'team_member'
        );

        return respond(
            res,
            201,
            result,
            'Team member account created successfully'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function createTeamLeadAccount(
    req, res, next
) {
    try {
        emptyObject(req.query);

        const input = createTeamLeadSchema.parse(req.body);

        if (input.teamId) {
            const teamOrgId = await getTeamOrganizationId(input.teamId);

            if (!teamOrgId || teamOrgId !== input.organizationId) {
                return res.status(404).json({
                    success: false,
                    code: 'TEAM_NOT_FOUND',
                    message: 'Support team not found'
                });
            }

            return res.status(409).json({
                success: false,
                code: 'TEAM_LEAD_ALREADY_EXISTS',
                message: 'This support team already has a designated Team Lead'
            });
        }

        const result = await createSupportTeam(req.user.id, {
            organizationId: input.organizationId,
            name: input.teamName,
            description: input.teamDescription ?? null,
            lead: {
                name: input.name,
                username: input.username,
                email: input.email,
                password: input.password
            }
        });

        return respond(
            res,
            201,
            {
                user: result.lead,
                team: result.team,
                capacity: result.capacity
            },
            'Team Lead and support team registered successfully'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function updateProfile(req, res, next) {
    try {
        emptyObject(req.query);

        const {id} =
            userIdSchema.parse(req.params);

        const input =
            updateUserSchema.parse(req.body);

        const result = await updateUserProfile(
            req.user.id,
            id,
            input
        );

        return respond(
            res,
            200,
            result,
            result.changed
                ? 'User profile updated successfully'
                : 'No profile changes required'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function changeUserStatus(
    req, res, next
) {
    try {
        emptyObject(req.query);

        const {id} =
            userIdSchema.parse(req.params);

        const input =
            updateUserStatusSchema.parse(req.body);

        const result = await updateUserStatus(
            req.user.id,
            id,
            input
        );

        return respond(
            res,
            200,
            result,
            result.changed
                ? 'Account status updated successfully'
                : 'Account status is unchanged'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function resetPassword(
    req, res, next
) {
    try {
        emptyObject(req.query);

        const {id} =
            userIdSchema.parse(req.params);

        const input =
            resetUserPasswordSchema.parse(req.body);

        const result = await resetUserPassword(
            req.user.id,
            id,
            input
        );

        return respond(
            res,
            200,
            result,
            'Password reset successfully. Password change required at next login.'
        );

    } catch (error) {
        return handleError(error, req, res, next);
    }
}
