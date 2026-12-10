import { ZodError } from 'zod';
import {
    createSupportTeam,
    listSupportTeams,
    getSupportTeamDetails,
    updateSupportTeam,
    updateSupportTeamStatus,
    listSupportTeamMembers,
    getTeamAssignmentCandidates,
    getSupportTeamWorkload,
    getTeamOrganizationId
} from '../services/team.service.js';
import { createClient } from '../services/user.service.js';
import {
    teamIdParamSchema,
    createTeamSchema,
    listTeamsSchema,
    updateTeamSchema,
    updateTeamStatusSchema,
    teamMembersQuerySchema,
    createTeamAccountSchema
} from '../validators/team.validator.js';

function assertEmptyQuery(query) {
    if (
        query !== undefined &&
        (
            query === null ||
            typeof query !== 'object' ||
            Array.isArray(query) ||
            Object.keys(query).length > 0
        )
    ) {
        const error = new Error('Unexpected request parameters');
        error.code = 'INVALID_REQUEST';
        throw error;
    }
}

const ERROR_STATUS = Object.freeze({
    INVALID_REQUEST: 400,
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
    ORGANIZATION_NOT_FOUND: 404,
    TEAM_NOT_FOUND: 404,
    TEAM_ALREADY_EXISTS: 409,
    USER_ALREADY_EXISTS: 409,
    USER_LIMIT_REACHED: 409,
    TEAM_LEAD_REQUIRED: 409,
    TEAM_HAS_ACTIVE_TICKETS: 409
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
        return res.status(ERROR_STATUS[error.code]).json({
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
        ...(message ? { message } : {}),
        data
    });
}

export async function postSupportTeam(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const input = createTeamSchema.parse(req.body);
        const result = await createSupportTeam(req.user.id, input);

        return respond(res, 201, result, 'Support team created successfully');
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getSupportTeams(req, res, next) {
    try {
        const filters = listTeamsSchema.parse(req.query);
        const result = await listSupportTeams(req.user.id, filters);

        return respond(res, 200, result);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getSupportTeam(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const { id } = teamIdParamSchema.parse(req.params);
        const team = await getSupportTeamDetails(req.user.id, id);

        return respond(res, 200, team);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function patchSupportTeam(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const { id } = teamIdParamSchema.parse(req.params);
        const input = updateTeamSchema.parse(req.body);
        const result = await updateSupportTeam(req.user.id, id, input);

        return respond(
            res,
            200,
            result,
            result.changed
                ? 'Support team updated successfully'
                : 'No support team changes required'
        );
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function patchSupportTeamStatus(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const { id } = teamIdParamSchema.parse(req.params);
        const input = updateTeamStatusSchema.parse(req.body);
        const result = await updateSupportTeamStatus(req.user.id, id, input);

        return respond(
            res,
            200,
            result,
            result.changed
                ? 'Support team status updated successfully'
                : 'Support team status is unchanged'
        );
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getSupportTeamMembers(req, res, next) {
    try {
        const { id } = teamIdParamSchema.parse(req.params);
        const filters = teamMembersQuerySchema.parse(req.query);
        const result = await listSupportTeamMembers(req.user.id, id, filters);

        return respond(res, 200, result);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getSupportTeamCandidates(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const { id } = teamIdParamSchema.parse(req.params);
        const result = await getTeamAssignmentCandidates(req.user.id, id);

        return respond(res, 200, result);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export async function getTeamWorkload(req, res, next) {
    try {
        assertEmptyQuery(req.query);
        const { id } = teamIdParamSchema.parse(req.params);
        const result = await getSupportTeamWorkload(req.user.id, id);

        return respond(res, 200, result);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

async function registerTeamScopedUser(req, res, next, role, successMessage) {
    try {
        assertEmptyQuery(req.query);
        const { id: teamId } = teamIdParamSchema.parse(req.params);
        const input = createTeamAccountSchema.parse(req.body);

        if (req.user.role === 'administrator' && req.user.teamId !== teamId) {
            return res.status(404).json({
                success: false,
                code: 'TEAM_NOT_FOUND',
                message: 'Support team not found'
            });
        }

        const organizationId = await getTeamOrganizationId(teamId);

        if (!organizationId) {
            return res.status(404).json({
                success: false,
                code: 'TEAM_NOT_FOUND',
                message: 'Support team not found'
            });
        }

        const result = await createClient(
            req.user.id,
            organizationId,
            input,
            role,
            teamId
        );

        return respond(res, 201, result, successMessage);
    } catch (error) {
        return handleError(error, req, res, next);
    }
}

export function postTeamMember(req, res, next) {
    return registerTeamScopedUser(
        req,
        res,
        next,
        'team_member',
        'Team member account created successfully'
    );
}

export function postTeamClient(req, res, next) {
    return registerTeamScopedUser(
        req,
        res,
        next,
        'client',
        'Client account created successfully'
    );
}

