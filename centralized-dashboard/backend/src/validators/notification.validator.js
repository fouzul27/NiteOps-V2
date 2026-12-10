import { z } from 'zod';

export const notificationIdSchema = z.object({
    id: z.string().uuid()
}).strict();

export const notificationListSchema = z.object({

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

    status: z.enum([
        'all',
        'read',
        'unread'
    ]).default('all'),

    type: z.enum([
        'all',
        'ticket_created',
        'ticket_assigned',
        'ticket_updated',
        'ticket_reply',
        'ticket_internal_note',
        'ticket_resolved',
        'ticket_reopened',
        'ticket_closed',
        'sla_warning',
        'sla_breached',
        'license_expiring',
        'license_expired',
        'license_renewed',
        'license_suspended',
        'license_reactivated',
        'system'
    ]).default('all'),

    sortOrder: z.enum([
        'asc',
        'desc'
    ]).default('desc')

}).strict();

export const notificationReadSchema =
    z.object({}).strict();
