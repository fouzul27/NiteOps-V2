import { attachmentLimiter } from '../middleware/rate-limit.middleware.js';
import { uploadAttachments } from '../middleware/attachment-upload.middleware.js';
import { Router } from 'express';
import { z } from 'zod';
import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';
import { authorizeRoles } from '../middleware/role.middleware.js';
import * as service from '../services/ticket.service.js';
import { neutraliseCsvBuffer } from '../utils/csv-safe.js';

const router = Router();
const empty = z.strictObject({});
const staff = authorizeRoles('super_admin', 'administrator');
// Who may raise a ticket: the Team Lead or a client. Team Members
// only work tickets that are assigned to them.
const members = authorizeRoles('administrator', 'client');

// Everyone who takes part in a ticket conversation. The service
// layer still limits each role to tickets it may access.
const participants = authorizeRoles(
    'administrator',
    'team_member',
    'client'
);

router.use(authenticate, requirePasswordChanged);

router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

function endpoint(handler, status = 200) {
    return async (req, res, next) => {
        try {
            const data = await handler(req);
            res.status(status).json({
                success: true,
                data
            });
        } catch (error) {
            next(error);
        }
    };
}

router.get('/', endpoint(req =>
    service.listTickets(req.user.id, req.query)
));

router.get('/organization/:organizationId', staff,
    endpoint(req => service.listTickets(
        req.user.id,
        req.query,
        req.params.organizationId
    ))
);

router.get('/team/:teamId', staff,
    endpoint(req => service.listTickets(
        req.user.id,
        req.query,
        null,
        req.params.teamId
    ))
);

router.post('/', members, endpoint(req => {
    empty.parse(req.query);
    return service.createTicket(req.user.id, req.body);
}, 201));

router.get('/:id', endpoint(req => {
    empty.parse(req.query);
    return service.getTicketDetails(req.user.id, req.params.id);
}));

function action(method, path, handler, allowedRoles, status = 200) {
    const middleware = [
        authorizeRoles(...allowedRoles)
    ];

    router[method](path, ...middleware, endpoint(req => {
        empty.parse(req.query);
        return handler(req.user.id, req.params.id, req.body);
    }, status));
}

action('patch', '/:id', service.updateTicket, ['administrator']);
action('patch', '/:id/assign', service.assignTicket, ['administrator']);
action('patch', '/:id/status', service.updateTicketStatus, ['administrator', 'team_member']);
action('post', '/:id/resolve', service.resolveTicket, ['administrator', 'team_member']);
action('post', '/:id/review', service.reviewTicket, ['administrator']);
action('post', '/:id/reopen', service.reopenTicket, ['administrator', 'client']);
action('post', '/:id/close', service.closeTicket, ['administrator']);

action('post', '/:id/messages',
    service.createPublicReply, ['administrator', 'team_member', 'client'], 201);

action('post', '/:id/internal-notes',
    service.createInternalNote, ['administrator', 'team_member'], 201);

router.get('/:id/messages', endpoint(req =>
    service.listTicketMessages(
        req.user.id, req.params.id, req.query
    )
));

router.get('/:id/history', endpoint(req =>
    service.listTicketHistory(
        req.user.id, req.params.id, req.query
    )
));

router.get('/:id/timeline', endpoint(req =>
    service.listTicketTimeline(
        req.user.id, req.params.id, req.query
    )
));

router.get('/:id/attachments', endpoint(req =>
    service.listTicketAttachments(
        req.user.id, req.params.id, req.query
    )
));

// Each download holds the whole file (up to 10 MiB) in memory while it is
// sent, so the number in flight per process is capped, as uploads are.
const MAX_CONCURRENT_DOWNLOADS = (() => {
    const value = Number(process.env.MAX_CONCURRENT_DOWNLOADS ?? 16);

    if (!Number.isInteger(value) || value < 1 || value > 500) {
        throw new Error('Invalid MAX_CONCURRENT_DOWNLOADS configuration');
    }

    return value;
})();

let activeDownloads = 0;

function downloadSlot(req, res, next) {
    if (activeDownloads >= MAX_CONCURRENT_DOWNLOADS) {
        res.setHeader('Retry-After', '3');

        return res.status(503).json({
            success: false,
            code: 'DOWNLOAD_BUSY',
            requestId: req.requestId
        });
    }

    activeDownloads++;

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        activeDownloads--;
    };

    res.once('finish', release);
    res.once('close', release);

    return next();
}

router.get('/:id/attachments/:attachmentId/download',
    downloadSlot,
    async (req, res, next) => {
        try {
            empty.parse(req.query);

            const result = await service.downloadTicketAttachment(
                req.user.id,
                req.params.id,
                req.params.attachmentId
            );

            res.attachment(result.attachment.original_filename);
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'private, no-store');
            // CSV cells that start like a formula are neutralised on the way
            // out (finding L3); the stored file is not changed.
            res.send(
                /\.csv$/i.test(result.attachment.original_filename)
                    ? neutraliseCsvBuffer(result.buffer)
                    : result.buffer
            );
        } catch (error) {
            next(error);
        }
    }
);


router.post('/:id/attachments',
    participants,
    (req, res, next) => {
        try {
            empty.parse(req.query);
            z.uuid().parse(req.params.id);
            next();
        } catch (error) {
            next(error);
        }
    },
    attachmentLimiter,
    uploadAttachments,
    async (req, res, next) => {
        try {
            if (req.aborted || res.destroyed) return;

            const data = await service.uploadTicketAttachments(
                req.user.id,
                req.params.id,
                req.files,
                req.body
            );

            if (!res.destroyed) {
                res.status(201).json({
                    success: true,
                    data
                });
            }
        } catch (error) {
            if (!res.destroyed) next(error);
        } finally {
            req.completeAttachmentUpload?.();
        }
    }
);

export default router;
