import { Router } from 'express';
import {
    passwordResetLimiter,
    accountCreationLimiter
} from '../middleware/rate-limit.middleware.js';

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
    requireLicense
} from '../middleware/license.middleware.js';

import {
    getUsers,
    getOrganizationUsers,
    getMyProfile,
    getUser,
    createClientAccount,
    createTeamMemberAccount,
    createTeamLeadAccount,
    updateProfile,
    changeUserStatus,
    resetPassword
} from '../controllers/user.controller.js';

const router = Router();

const managementRoles = authorizeRoles(
    'super_admin',
    'administrator'
);

const allRoles = authorizeRoles(
    'super_admin',
    'administrator',
    'team_member',
    'client'
);





// Apply authentication to every user endpoint.

router.use(
    authenticate,
    requirePasswordChanged
);

// Prevent caching of user management responses.

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// USER DIRECTORY

router.get(
    '/',
    managementRoles,
    requireLicense('read'),
    getUsers
);

// PERSONAL PROFILE

router.get(
    '/me',
    allRoles,
    requireLicense('read'),
    getMyProfile
);

// ORGANIZATION USER DIRECTORY

router.get(
    '/organization/:organizationId',
    managementRoles,
    requireOrganizationAccess,
    requireLicense('read'),
    getOrganizationUsers
);

// CREATE CLIENT ACCOUNT

router.post(
    '/organization/:organizationId',
    authorizeRoles('administrator'),
    requireOrganizationAccess,
    requireLicense('write'),
    accountCreationLimiter,
    createClientAccount
);

// CREATE TEAM LEAD ACCOUNT (Super Admin only; creates team + initial lead atomically)

router.post(
    '/team-leads',
    authorizeRoles('super_admin'),
    accountCreationLimiter,
    createTeamLeadAccount
);

// CREATE TEAM MEMBER ACCOUNT (Super Admin with teamId, or Team Lead for own team)

router.post(
    '/organization/:organizationId/team-members',
    managementRoles,
    requireOrganizationAccess,
    requireLicense('write'),
    accountCreationLimiter,
    createTeamMemberAccount
);

// INDIVIDUAL USER DETAILS

router.get(
    '/:id',
    allRoles,
    requireLicense('read'),
    getUser
);

// UPDATE CLIENT PROFILE

router.patch(
    '/:id',
    managementRoles,
    requireLicense('write'),
    updateProfile
);

// UPDATE ACCOUNT STATUS

router.patch(
    '/:id/status',
    managementRoles,
    requireLicense('write'),
    changeUserStatus
);

// RESET CLIENT PASSWORD

router.patch(
    '/:id/reset-password',
    managementRoles,
    requireLicense('write'),
    passwordResetLimiter,
    resetPassword
);

export default router;
