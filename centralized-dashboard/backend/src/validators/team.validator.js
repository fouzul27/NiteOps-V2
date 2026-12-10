import { z } from 'zod';
import { isWeakPassword } from '../utils/password.js';

const uuidSchema = z.string().uuid();

const teamNameSchema = z.string()
    .trim()
    .min(2)
    .max(150);

const teamDescriptionSchema = z.string()
    .trim()
    .max(1000);

const personNameSchema = z.string()
    .trim()
    .min(2)
    .max(150);

const usernameSchema = z.string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(100)
    .regex(/^[a-z0-9._-]+$/, 'Username contains invalid characters');

const emailSchema = z.string()
    .trim()
    .toLowerCase()
    .email()
    .max(254);

const passwordSchema = z.string()
    .min(12, 'Password must contain at least 12 characters')
    .refine(
        value => Buffer.byteLength(value, 'utf8') <= 72,
        'Password must not exceed 72 UTF-8 bytes'
    )
    .refine(
        value => !isWeakPassword(value),
        'Password is too common or too predictable'
    );

const reasonSchema = z.string()
    .trim()
    .min(3)
    .max(1000);

export const teamIdParamSchema = z.object({
    id: uuidSchema
}).strict();

export const createTeamSchema = z.object({
    organizationId: uuidSchema,
    name: teamNameSchema,
    description: teamDescriptionSchema.nullable().optional(),
    lead: z.object({
        name: personNameSchema,
        username: usernameSchema,
        email: emailSchema,
        password: passwordSchema
    }).strict()
}).strict();

export const listTeamsSchema = z.object({
    organizationId: uuidSchema.optional(),
    search: z.string().trim().max(150).optional(),
    status: z.enum([
        'all',
        'active',
        'inactive',
        'suspended'
    ]).default('all'),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum([
        'name',
        'status',
        'createdAt',
        'updatedAt'
    ]).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc')
}).strict();

export const updateTeamSchema = z.object({
    name: teamNameSchema.optional(),
    description: teamDescriptionSchema.nullable().optional()
}).strict().refine(
    value => Object.keys(value).length > 0,
    'At least one team field must be provided'
);

export const updateTeamStatusSchema = z.object({
    status: z.enum(['active', 'inactive', 'suspended']),
    reason: reasonSchema
}).strict();

export const teamMembersQuerySchema = z.object({
    search: z.string().trim().max(150).optional(),
    role: z.enum([
        'all',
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
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum([
        'name',
        'username',
        'email',
        'role',
        'status',
        'createdAt',
        'lastLoginAt'
    ]).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc')
}).strict();

export const createTeamAccountSchema = z.object({
    name: personNameSchema,
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema
}).strict();

