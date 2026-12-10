import { z } from 'zod';

export const TICKET_PRIORITIES = [
    'low',
    'medium',
    'high',
    'critical'
];

export const TICKET_IMPACTS = [
    'low',
    'medium',
    'high'
];

export const TICKET_STATUSES = [
    'new',
    'assigned',
    'in_progress',
    'resolving',
    'waiting_client',
    'waiting_internal',
    'resolved',
    'reopened',
    'closed'
];

export const TICKET_VISIBILITIES = [
    'public',
    'internal'
];

const uuid = z.string().uuid();

const subject = z.string()
    .trim()
    .min(3)
    .max(250);

const description = z.string()
    .trim()
    .min(10)
    .max(20000);

const category = z.string()
    .trim()
    .min(1)
    .max(100);

const priority = z.enum(TICKET_PRIORITIES);

const impact = z.enum(TICKET_IMPACTS);

const version = z.number()
    .int()
    .positive()
    .max(2147483647);

const reason = z.string()
    .trim()
    .min(3)
    .max(1000);


// Ticket identifier

export const ticketIdSchema = z.object({
    id: uuid
}).strict();


// Organization identifier

export const ticketOrganizationSchema = z.object({
    organizationId: uuid
}).strict();


// Team identifier

export const ticketTeamSchema = z.object({
    teamId: uuid
}).strict();


// Create ticket

export const createTicketSchema = z.object({
    subject,
    description,
    category: category.optional(),
    priority: priority.default('medium'),
    impact: impact.default('medium')
}).strict();


// Ticket listing and filtering

export const ticketListSchema = z.object({
    search: z.string()
        .trim()
        .max(250)
        .optional(),

    status: z.enum([
        'all',
        ...TICKET_STATUSES
    ]).default('all'),

    priority: z.enum([
        'all',
        ...TICKET_PRIORITIES
    ]).default('all'),

    impact: z.enum([
        'all',
        ...TICKET_IMPACTS
    ]).default('all'),

    category: category.optional(),

    assignedTo: uuid.optional(),

    createdBy: uuid.optional(),

    teamId: uuid.optional(),

    queue: z.enum([
        'all',
        'unassigned',
        'assigned',
        'my_team',
        'other_teams',
        'my_tickets',
        'pending_review',
        'in_progress',
        'resolving',
        'waiting_client',
        'waiting_internal',
        'resolved',
        'reopened',
        'closed',
        'sla_at_risk',
        'sla_breached'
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
        'ticketNumber',
        'subject',
        'priority',
        'impact',
        'status',
        'createdAt',
        'updatedAt'
    ]).default('createdAt'),

    sortOrder: z.enum([
        'asc',
        'desc'
    ]).default('desc')

}).strict();


// Update ticket information

export const updateTicketSchema = z.object({
    subject: subject.optional(),
    description: description.optional(),
    category: category.nullable().optional(),
    priority: priority.optional(),
    impact: impact.optional(),
    version

}).strict().refine(
    data => [
        'subject',
        'description',
        'category',
        'priority',
        'impact'
    ].some(field => data[field] !== undefined),
    {
        message: 'At least one ticket field must be provided'
    }
);


// Ticket assignment

// 'assigneeId' is the preferred field: the assignee may be the Team
// Lead or any Team Member of the ticket's organization.
// 'administratorId' is accepted for backward compatibility.
export const assignTicketSchema = z.object({
    assigneeId: uuid.optional(),
    administratorId: uuid.optional(),
    version
}).strict().refine(
    data => (data.assigneeId === undefined) !==
        (data.administratorId === undefined),
    {
        message: 'Provide exactly one of assigneeId or administratorId'
    }
);


// Ticket status update

export const updateTicketStatusSchema = z.object({
    status: z.enum([
        'in_progress',
        'resolving',
        'waiting_client',
        'waiting_internal'
    ]),
    reason: reason.optional(),
    publicRemark: reason.optional(),
    internalNote: z.string()
        .trim()
        .min(3)
        .max(10000)
        .optional(),
    version
}).strict();


// Resolve ticket

export const resolveTicketSchema = z.object({
    resolution: z.string()
        .trim()
        .min(3)
        .max(10000),

    publicRemark: reason.optional(),

    internalNote: z.string()
        .trim()
        .min(3)
        .max(10000)
        .optional(),

    version
}).strict();


// Reopen ticket

export const reopenTicketSchema = z.object({
    reason,
    version
}).strict();


// Close ticket

export const closeTicketSchema = z.object({
    reason: reason.optional(),
    version
}).strict();


// Review completed ticket resolution (Team Lead)

export const reviewTicketSchema = z.object({
    decision: z.enum(['approve', 'rework']),
    close: z.boolean().optional().default(false),
    reason: reason.optional(),
    version
}).strict().superRefine((data, ctx) => {
    if (data.decision === 'rework' && !data.reason) {
        ctx.addIssue({
            code: 'custom',
            path: ['reason'],
            message: 'A reason is required when returning work for rework'
        });
    }

    if (data.decision === 'rework' && data.close) {
        ctx.addIssue({
            code: 'custom',
            path: ['close'],
            message: 'Cannot close a ticket when returning it for rework'
        });
    }
});


// Public reply or internal note

export const createTicketMessageSchema = z.object({
    message: z.string()
        .trim()
        .min(1)
        .max(10000),

    visibility: z.enum(
        TICKET_VISIBILITIES
    ).default('public')

}).strict();


// Conversation and history pagination

export const ticketActivityListSchema = z.object({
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

    sortOrder: z.enum([
        'asc',
        'desc'
    ]).default('asc')

}).strict();
