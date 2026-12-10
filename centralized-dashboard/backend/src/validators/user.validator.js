import { z } from 'zod';

const nameSchema = z.string()
    .trim()
    .min(2)
    .max(150);

const usernameSchema = z.string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(100)
    .regex(/^[a-z0-9._-]+$/);

const emailSchema = z.string()
    .trim()
    .toLowerCase()
    .email()
    .max(254);

const passwordSchema = z.string()
    .min(12)
    .refine(
        value => Buffer.byteLength(value, 'utf8') <= 72,
        'Password must not exceed 72 UTF-8 bytes'
    );

const reasonSchema = z.string()
    .trim()
    .min(3)
    .max(1000);

export const userIdSchema = z.object({
    id: z.string().uuid()
}).strict();

export const userOrganizationSchema = z.object({
    organizationId: z.string().uuid()
}).strict();

export const createClientSchema = z.object({
    name: nameSchema,
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema
}).strict();

// Team Members are created with the same details as clients; the
// role is fixed by the endpoint, never taken from the request.
// Super Admin may pass teamId when creating via organization endpoint.
export const createTeamMemberSchema = createClientSchema.extend({
    teamId: z.string().uuid().optional()
}).strict();

export const createTeamLeadSchema = z.object({
    organizationId: z.string().uuid(),
    teamId: z.string().uuid().optional(),
    teamName: nameSchema.optional(),
    teamDescription: z.string().trim().max(1000).nullable().optional(),
    name: nameSchema,
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema
}).strict().refine(
    data => Boolean(data.teamId) !== Boolean(data.teamName),
    'Provide either teamId or teamName'
);

export const userListSchema = z.object({
    teamId: z.string().uuid().optional(),
    search: z.string()
        .trim()
        .max(150)
        .optional(),

    role: z.enum([
        'all',
        'super_admin',
        'administrator',
        'team_member',
        'client'
    ]).default('all'),

    status: z.enum([
        'all',
        'active',
        'inactive',
        'suspended'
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
        'username',
        'email',
        'role',
        'status',
        'createdAt',
        'lastLoginAt'
    ]).default('createdAt'),

    sortOrder: z.enum([
        'asc',
        'desc'
    ]).default('desc')

}).strict();

export const updateUserSchema = z.object({
    name: nameSchema.optional(),
    username: usernameSchema.optional(),
    email: emailSchema.optional()
}).strict().refine(
    value => Object.keys(value).length > 0,
    'At least one field must be provided'
);

export const updateUserStatusSchema = z.object({
    status: z.enum([
        'active',
        'inactive',
        'suspended'
    ]),
    reason: reasonSchema
}).strict();

export const resetUserPasswordSchema = z.object({
    password: passwordSchema,
    reason: reasonSchema
}).strict();
