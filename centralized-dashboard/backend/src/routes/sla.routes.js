import { Router } from 'express';
import { z } from 'zod';
import {
    authenticate,
    requirePasswordChanged
} from '../middleware/auth.middleware.js';
import { authorizeRoles } from '../middleware/role.middleware.js';
import {
    listSlaPolicies,
    updateSlaPolicy
} from '../services/sla-policy.service.js';

const router = Router();
const empty = z.strictObject({});

router.use(
    authenticate,
    requirePasswordChanged,
    authorizeRoles('super_admin', 'administrator')
);

router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

router.get('/:organizationId/policies', async (req, res, next) => {
    try {
        empty.parse(req.query);

        const data = await listSlaPolicies(
            req.user.id,
            req.params.organizationId
        );

        res.json({ success: true, data });
    } catch (error) {
        next(error);
    }
});

router.put('/:organizationId/policies/:priority',
    async (req, res, next) => {
        try {
            empty.parse(req.query);

            const data = await updateSlaPolicy(
                req.user.id,
                req.params.organizationId,
                req.params.priority,
                req.body
            );

            res.json({ success: true, data });
        } catch (error) {
            next(error);
        }
    }
);

export default router;
