import {
    getDashboardPerformance,
    getDashboardOrganizations,
    getDashboardTeam,
    getDashboardTeams,
    getDashboardTrends,
    getDashboardSla,
    getDashboardSummary
} from '../services/dashboard.service.js';
import { Router } from 'express';

import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';

import { authorizeRoles } from '../middleware/role.middleware.js';

const router = Router();

router.use(authenticate, requirePasswordChanged);

router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

router.get('/summary', async (req, res, next) => {
    try {
        const data = await getDashboardSummary(
            req.user.id,
            req.query
        );

        res.json({
            success: true,
            data
        });
    } catch (error) {
        next(error);
    }
});


router.get('/trends', async (req, res, next) => {
    try {
        const data = await getDashboardTrends(
            req.user.id,
            req.query
        );

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});

router.get('/sla', async (req, res, next) => {
    try {
        const data = await getDashboardSla(
            req.user.id,
            req.query
        );

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});


router.get('/performance', async (req, res, next) => {
    try {
        const data = await getDashboardPerformance(
            req.user.id,
            req.query
        );

        res.json({ success: true, data });

    } catch (error) {
        next(error);
    }
});

// Team Lead view of every member's workload and progress.
router.get(
    '/team',
    authorizeRoles('super_admin', 'administrator'),
    async (req, res, next) => {
        try {
            const data = await getDashboardTeam(
                req.user.id,
                req.query
            );

            res.json({ success: true, data });

        } catch (error) {
            next(error);
        }
    }
);

router.get('/organizations', async (req, res, next) => {
    try {
        const data = await getDashboardOrganizations(
            req.user.id,
            req.query
        );

        res.json({ success: true, data });

    } catch (error) {
        next(error);
    }
});

router.get(
    '/teams',
    authorizeRoles('super_admin', 'administrator'),
    async (req, res, next) => {
        try {
            const data = await getDashboardTeams(
                req.user.id,
                req.query
            );

            res.json({ success: true, data });

        } catch (error) {
            next(error);
        }
    }
);

export default router;