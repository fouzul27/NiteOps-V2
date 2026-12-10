import { Router } from 'express';

import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';

import {
    authorizeRoles
} from '../middleware/role.middleware.js';

import {
    requireLicense
} from '../middleware/license.middleware.js';

import {
    getNotifications,
    getNotificationUnreadCount
} from '../controllers/notification.controller.js';

const router = Router();

router.use(
    authenticate,
    requirePasswordChanged,
    authorizeRoles(
        'super_admin',
        'administrator',
        'team_member',
        'client'
    ),
    requireLicense('read')
);

router.get('/', getNotifications);

router.get(
    '/unread-count',
    getNotificationUnreadCount
);

import {
    markAsRead,
    markAllAsRead
} from '../controllers/notification.controller.js';

router.patch(
    '/read-all',
    requireLicense('write'),
    markAllAsRead
);

router.patch(
    '/:id/read',
    requireLicense('write'),
    markAsRead
);

export default router;
