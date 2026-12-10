import { z } from 'zod';

import {
    SLA_PRIORITIES,
    SLA_POLICY_LIMITS
} from '../config/sla.config.js';

const durationSchema = z.number()
    .int()
    .min(SLA_POLICY_LIMITS.minDurationMinutes)
    .max(SLA_POLICY_LIMITS.maxDurationMinutes);

export const slaPrioritySchema = z.enum(SLA_PRIORITIES);

export const slaOrganizationSchema = z.object({
    organizationId: z.uuid()
}).strict();

export const slaPolicySchema = z.object({
    priority: slaPrioritySchema,
    firstResponseMinutes: durationSchema,
    resolutionMinutes: durationSchema,
    warningPercentage: z.number()
        .int()
        .min(SLA_POLICY_LIMITS.minWarningPercentage)
        .max(SLA_POLICY_LIMITS.maxWarningPercentage),
    pauseOnWaitingClient: z.boolean(),
    isActive: z.boolean()
}).strict().refine(
    data =>
        data.resolutionMinutes >=
        data.firstResponseMinutes,
    {
        message: 'Resolution duration must not be shorter than first response duration',
        path: ['resolutionMinutes']
    }
);

export const slaPolicyUpdateSchema = z.object({
    firstResponseMinutes: durationSchema,
    resolutionMinutes: durationSchema,
    warningPercentage: z.number()
        .int()
        .min(SLA_POLICY_LIMITS.minWarningPercentage)
        .max(SLA_POLICY_LIMITS.maxWarningPercentage),
    pauseOnWaitingClient: z.boolean(),
    isActive: z.boolean()
}).strict().refine(
    data =>
        data.resolutionMinutes >=
        data.firstResponseMinutes,
    {
        message: 'Invalid resolution duration',
        path: ['resolutionMinutes']
    }
);
