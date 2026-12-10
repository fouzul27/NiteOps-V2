import {
    listNotifications,
    getUnreadCount
} from '../services/notification.service.js';

function handleError(error, res, next) {
    if (error.name === 'ZodError') {
        return res.status(400).json({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid notification request',
            errors: error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }))
        });
    }

    return next(error);
}

export async function getNotifications(req, res, next) {
    try {
        const data = await listNotifications(
            req.user,
            req.query
        );

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

export async function getNotificationUnreadCount(
    req,
    res,
    next
) {
    try {
        if (Object.keys(req.query).length > 0) {
            return res.status(400).json({
                success: false,
                code: 'VALIDATION_ERROR',
                message: 'Query parameters are not supported'
            });
        }

        const data = await getUnreadCount(req.user);

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            data
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

import {
    markNotificationAsRead,
    markAllNotificationsAsRead
} from '../services/notification.service.js';

import {
    notificationIdSchema,
    notificationReadSchema
} from '../validators/notification.validator.js';

export async function markAsRead(req, res, next) {
    try {
        const { id } = notificationIdSchema.parse(
            req.params
        );

        notificationReadSchema.parse(req.body ?? {});
        notificationReadSchema.parse(req.query);

        const data = await markNotificationAsRead(
            req.user,
            id
        );

        res.set('Cache-Control', 'no-store');

        if (!data) {
            return res.status(404).json({
                success: false,
                code: 'NOTIFICATION_NOT_FOUND',
                message: 'Notification not found'
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Notification marked as read',
            data
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}

export async function markAllAsRead(req, res, next) {
    try {
        notificationReadSchema.parse(req.body ?? {});
        notificationReadSchema.parse(req.query);

        const data = await markAllNotificationsAsRead(
            req.user
        );

        res.set('Cache-Control', 'no-store');

        return res.status(200).json({
            success: true,
            message: 'All notifications marked as read',
            data
        });

    } catch (error) {
        return handleError(error, res, next);
    }
}
