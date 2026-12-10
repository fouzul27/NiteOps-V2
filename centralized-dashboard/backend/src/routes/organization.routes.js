import { Router } from 'express';

import {
    createOrganization,
    getOrganizations,
    getOrganizationDetails,
    getOrganizationsSummary,
    patchOrganization
} from '../controllers/organization.controller.js';

import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';

import {
    authorizeRoles
} from '../middleware/role.middleware.js';

const router = Router();

// Organization management security
router.use(authenticate);
router.use(requirePasswordChanged);
router.use(authorizeRoles('super_admin'));

// Organization management endpoints
router.get('/', getOrganizations);
router.post('/', createOrganization);

// Dashboard summary
router.get('/summary', getOrganizationsSummary);

// Individual organization management
router.get('/:id', getOrganizationDetails);
router.patch('/:id', patchOrganization);

export default router;