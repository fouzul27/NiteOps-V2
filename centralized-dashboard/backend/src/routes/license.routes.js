import { Router } from 'express';

import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';

import {
    authorizeRoles
} from '../middleware/role.middleware.js';

import {
    requireOrganizationAccess
} from '../middleware/organization.middleware.js';

import {
    getDetails,
    getHistory,
    renew,
    suspend,
    reactivate,
    updateUserLimit
} from '../controllers/license.controller.js';

const router = Router();

router.use(authenticate);
router.use(requirePasswordChanged);

// View license details
router.get(
    '/:organizationId',
    authorizeRoles('super_admin', 'administrator'),
    requireOrganizationAccess,
    getDetails
);

// View license history
router.get(
    '/:organizationId/history',
    authorizeRoles('super_admin'),
    getHistory
);

// Renew license
router.patch(
    '/:organizationId/renew',
    authorizeRoles('super_admin'),
    renew
);

// Suspend license
router.patch(
    '/:organizationId/suspend',
    authorizeRoles('super_admin'),
    suspend
);

// Reactivate license
router.patch(
    '/:organizationId/reactivate',
    authorizeRoles('super_admin'),
    reactivate
);

// Modify maximum user limit
router.patch(
    '/:organizationId/user-limit',
    authorizeRoles('super_admin'),
    updateUserLimit
);

export default router;
