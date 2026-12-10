import { z } from 'zod';

const administratorSchema = z.object({
    name: z.string().trim().min(2).max(150),

    username: z.string()
        .trim()
        .toLowerCase()
        .min(3)
        .max(100)
        .regex(
            /^[a-z0-9._-]+$/,
            'Username contains invalid characters'
        ),

    email: z.string()
        .trim()
        .toLowerCase()
        .max(254)
        .email(),

    password: z.string()
        .min(12, 'Password must contain at least 12 characters')
        .max(72)
        .refine(
            value => Buffer.byteLength(value, 'utf8') <= 72,
            'Password exceeds maximum allowed length'
        )
}).strict();

const licenseSchema = z.object({
    startsAt: z.iso.datetime({ offset: true }),

    expiresAt: z.iso.datetime({ offset: true }),

    maxUsers: z.number()
        .int()
        .min(1)
        .max(2147483647)
        .nullable()
        .optional()
}).strict().superRefine((data, ctx) => {
    const start = Date.parse(data.startsAt);
    const expiry = Date.parse(data.expiresAt);

    if (expiry <= start) {
        ctx.addIssue({
            code: 'custom',
            path: ['expiresAt'],
            message: 'License expiry must be after the start date'
        });
    }

    if (expiry <= Date.now()) {
        ctx.addIssue({
            code: 'custom',
            path: ['expiresAt'],
            message: 'New license cannot already be expired'
        });
    }
});

export const registerOrganizationSchema = z.object({
    name: z.string()
        .trim()
        .min(2)
        .max(200),

    email: z.string()
        .trim()
        .toLowerCase()
        .max(254)
        .email(),

    phone: z.string()
        .trim()
        .min(7)
        .max(30)
        .regex(
            /^[0-9+().\s-]+$/,
            'Invalid phone number'
        )
        .optional(),

    teamName: z.string()
        .trim()
        .min(2)
        .max(150)
        .optional(),

    administrator: administratorSchema,

    license: licenseSchema
}).strict();
// Organization listing query validation
export const listOrganizationsSchema = z.object({
    search: z.string()
        .trim()
        .max(200)
        .optional()
        .default(''),

    status: z.enum([
        'all',
        'active',
        'inactive',
        'suspended'
    ]).default('all'),

    licenseStatus: z.enum([
        'all',
        'active',
        'expiring_soon',
        'expired',
        'suspended',
        'scheduled'
    ]).default('all'),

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

    sortBy: z.enum([
        'name',
        'code',
        'created_at',
        'expires_at',
        'remaining_days'
    ]).default('created_at'),

    sortOrder: z.enum([
        'asc',
        'desc'
    ]).default('desc')

}).strict();


// Organization ID validation
export const organizationIdSchema = z.object({
    id: z.string().uuid()
}).strict();
// Organization update validation
export const updateOrganizationSchema = z.object({

    name: z.string()
        .trim()
        .min(2)
        .max(200)
        .optional(),

    email: z.string()
        .trim()
        .toLowerCase()
        .max(254)
        .email()
        .optional(),

    phone: z.string()
        .trim()
        .min(7)
        .max(30)
        .regex(/^[0-9+().\s-]+$/)
        .nullable()
        .optional(),

    status: z.enum([
        'active',
        'inactive',
        'suspended'
    ]).optional()

}).strict().refine(
    data => Object.keys(data).length > 0,
    {
        message: 'At least one update field is required'
    }
);