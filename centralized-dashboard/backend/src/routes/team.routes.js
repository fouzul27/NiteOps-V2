import { Router } from 'express';
import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';
import { authorizeRoles } from '../middleware/role.middleware.js';
import { requireLicense } from '../middleware/license.middleware.js';
import { accountCreationLimiter } from '../middleware/rate-limit.middleware.js';
import {
    postSupportTeam,
    getSupportTeams,
    getSupportTeam,
    patchSupportTeam,
    patchSupportTeamStatus,
    getSupportTeamMembers,
    getSupportTeamCandidates,
    getTeamWorkload,
    postTeamMember,
    postTeamClient
} from '../controllers/team.controller.js';

const router = Router();
const managementRoles = authorizeRoles('super_admin', 'administrator');

router.use(authenticate, requirePasswordChanged);

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

router.get('/', managementRoles, requireLicense('read'), getSupportTeams);
router.post('/', authorizeRoles('super_admin'), postSupportTeam);

router.get('/:id', managementRoles, requireLicense('read'), getSupportTeam);
router.patch('/:id', managementRoles, requireLicense('write'), patchSupportTeam);
router.patch('/:id/status', authorizeRoles('super_admin'), patchSupportTeamStatus);

router.get('/:id/members', managementRoles, requireLicense('read'), getSupportTeamMembers);
router.get('/:id/assignment-candidates', managementRoles, requireLicense('read'), getSupportTeamCandidates);
router.get('/:id/workload', managementRoles, requireLicense('read'), getTeamWorkload);

router.post(
    '/:id/members',
    managementRoles,
    requireLicense('write'),
    accountCreationLimiter,
    postTeamMember
);

router.post(
    '/:id/clients',
    authorizeRoles('administrator'),
    requireLicense('write'),
    accountCreationLimiter,
    postTeamClient
);

export default router;

