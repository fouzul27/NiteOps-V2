import { z } from 'zod';

// Organization identifier
export const licenseOrganizationIdSchema = z.object({
    organizationId: z.string().uuid()
}).strict();

// License renewal
export const renewLicenseSchema = z.object({

    expiresAt: z.iso.datetime({
        offset: true
    }).refine(
        value => Date.parse(value) > Date.now(),
        {
            message: 'Expiry date must be in the future'
        }
    ),

    reason: z.string()
        .trim()
        .min(3)
        .max(1000)

}).strict();

// License suspension
export const suspendLicenseSchema = z.object({

    reason: z.string()
        .trim()
        .min(3)
        .max(1000)

}).strict();

// License reactivation
export const reactivateLicenseSchema = z.object({

    reason: z.string()
        .trim()
        .min(3)
        .max(1000)

}).strict();

// License user limit modification
export const updateLicenseLimitSchema = z.object({

    maxUsers: z.number()
        .int()
        .min(1)
        .max(2147483647)
        .nullable(),

    reason: z.string()
        .trim()
        .min(3)
        .max(1000)

}).strict();

// License history pagination
export const licenseHistorySchema = z.object({

    page: z.coerce.number()
        .int()
        .min(1)
        .max(100000)
        .default(1),

    limit: z.coerce.number()
        .int()
        .min(1)
        .max(100)
        .default(20),

    action: z.enum([
        'all',
        'created',
        'renewed',
        'suspended',
        'reactivated',
        'modified'
    ]).default('all')

}).strict();