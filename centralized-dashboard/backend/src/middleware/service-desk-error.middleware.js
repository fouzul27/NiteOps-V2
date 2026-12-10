import { ZodError } from 'zod';

const groups = {
    400: [
        'INVALID_REQUEST',
        'VALIDATION_ERROR',
        'TEAM_REQUIRED',
        'INVALID_FILE',
        'INVALID_FILENAME',
        'INVALID_FILE_BATCH',
        'INVALID_FILE_CONTENT',
        'EMPTY_FILE',
        'TOO_MANY_FILES'
    ],
    403: [
        'ACCESS_DENIED',
        'ORGANIZATION_ACCESS_DENIED',
        'ORGANIZATION_INACTIVE',
        'ORGANIZATION_REQUIRED',
        'TEAM_ACCESS_DENIED',
        'TEAM_INACTIVE',
        'LICENSE_ACCESS_DENIED',
        'LICENSE_EXPIRED',
        'LICENSE_SUSPENDED',
        'LICENSE_NOT_ACTIVE',
        'PASSWORD_CHANGE_REQUIRED'
    ],
    404: [
        'TICKET_NOT_FOUND',
        'ATTACHMENT_NOT_FOUND',
        'MESSAGE_NOT_FOUND',
        'ORGANIZATION_NOT_FOUND',
        'TEAM_NOT_FOUND',
        'LICENSE_NOT_FOUND',
        'SLA_POLICY_NOT_FOUND'
    ],
    409: [
        'VERSION_CONFLICT',
        'TICKET_ALREADY_ASSIGNED',
        'INVALID_TICKET_STATUS',
        'INVALID_TICKET_STATE',
        'INVALID_TICKET_TRANSITION',
        'TICKET_NOT_ASSIGNED',
        'SLA_PAUSE_POLICY_CONFLICT',
        'ATTACHMENT_LIMIT_REACHED',
        'TEAM_LEAD_REQUIRED'
    ],
    413: [
        'FILE_TOO_LARGE',
        'BATCH_TOO_LARGE'
    ],
    415: [
        'FILE_TYPE_NOT_ALLOWED',
        'MIME_TYPE_MISMATCH'
    ],
    422: [
        'INVALID_ASSIGNEE',
        'ATTACHMENT_VISIBILITY_MISMATCH',
        'MALWARE_DETECTED'
    ],
    503: [
        'ATTACHMENT_UNAVAILABLE',
        'STORAGE_ERROR',
        'SCANNER_UNAVAILABLE',
        'SCANNER_BUSY',
        'UPLOAD_RESERVATION_INVALID'
    ]
};

const statuses = new Map(
    Object.entries(groups).flatMap(([status, codes]) =>
        codes.map(code => [code, Number(status)])
    )
);

export function serviceDeskErrorHandler(error, req, res, next) {
    if (res.headersSent) return next(error);

    if (error instanceof ZodError) {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid request',
            errors: error.issues.map(issue => ({
                path: issue.path,
                message: issue.message
            })),
            requestId: req.requestId
        });
    }

    const status = statuses.get(error.code);

    if (!status) return next(error);

    return res.status(status).json({
        success: false,
        code: error.code,
        message: error.code.replaceAll('_', ' ').toLowerCase(),
        requestId: req.requestId
    });
}
