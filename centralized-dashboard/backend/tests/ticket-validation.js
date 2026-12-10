import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import {
    ticketIdSchema,
    ticketOrganizationSchema,
    createTicketSchema,
    ticketListSchema,
    updateTicketSchema,
    assignTicketSchema,
    updateTicketStatusSchema,
    resolveTicketSchema,
    reopenTicketSchema,
    closeTicketSchema,
    createTicketMessageSchema,
    ticketActivityListSchema,
    TICKET_PRIORITIES,
    TICKET_IMPACTS,
    TICKET_STATUSES
} from '../src/validators/ticket.validator.js';

const id = randomUUID();

const validTicket = {
    subject: 'Unable to access application',
    description: 'The application is not loading correctly.'
};

let passed = 0;
let failed = 0;

function test(name, callback) {
    try {
        callback();
        passed++;
        console.log(`PASS ${passed}: ${name}`);
    } catch (error) {
        failed++;
        console.error(`FAIL: ${name}: ${error.message}`);
    }
}

function valid(name, schema, input, verify) {
    test(name, () => {
        const result = schema.safeParse(input);

        assert.equal(
            result.success,
            true,
            result.success ? '' : JSON.stringify(result.error.issues)
        );

        if (verify) verify(result.data);
    });
}

function invalid(name, schema, input) {
    test(name, () => {
        assert.equal(
            schema.safeParse(input).success,
            false,
            'Invalid input was accepted'
        );
    });
}

console.log('\n===== IDENTIFIER VALIDATION =====');

valid('Valid ticket UUID', ticketIdSchema, { id });

invalid('Invalid ticket UUID', ticketIdSchema, {
    id: 'invalid-id'
});

invalid('Missing ticket UUID', ticketIdSchema, {});

invalid('Unexpected identifier field', ticketIdSchema, {
    id,
    role: 'super_admin'
});

valid('Valid organization UUID', ticketOrganizationSchema, {
    organizationId: id
});

invalid('Invalid organization UUID', ticketOrganizationSchema, {
    organizationId: 'invalid'
});


console.log('\n===== TICKET CREATION VALIDATION =====');

valid('Valid ticket creation', createTicketSchema, validTicket);

valid('Default priority and impact', createTicketSchema,
    validTicket, data => {
        assert.equal(data.priority, 'medium');
        assert.equal(data.impact, 'medium');
    }
);

valid('Subject whitespace normalization', createTicketSchema, {
    ...validTicket,
    subject: '  Network issue  '
}, data => {
    assert.equal(data.subject, 'Network issue');
});

for (const priority of TICKET_PRIORITIES) {
    valid(`Priority ${priority} accepted`, createTicketSchema, {
        ...validTicket,
        priority
    });
}

for (const impact of TICKET_IMPACTS) {
    valid(`Impact ${impact} accepted`, createTicketSchema, {
        ...validTicket,
        impact
    });
}

invalid('Missing subject', createTicketSchema, {
    description: validTicket.description
});

invalid('Empty subject', createTicketSchema, {
    ...validTicket,
    subject: '   '
});

invalid('Short subject', createTicketSchema, {
    ...validTicket,
    subject: 'AB'
});

invalid('Oversized subject', createTicketSchema, {
    ...validTicket,
    subject: 'A'.repeat(251)
});

invalid('Short description', createTicketSchema, {
    ...validTicket,
    description: 'Short'
});

invalid('Oversized description', createTicketSchema, {
    ...validTicket,
    description: 'A'.repeat(20001)
});

invalid('Invalid priority', createTicketSchema, {
    ...validTicket,
    priority: 'urgent'
});

invalid('Critical impact rejected', createTicketSchema, {
    ...validTicket,
    impact: 'critical'
});

valid('Optional category accepted', createTicketSchema, {
    ...validTicket,
    category: 'Network'
});

invalid('Empty category rejected', createTicketSchema, {
    ...validTicket,
    category: '   '
});

invalid('Oversized category rejected', createTicketSchema, {
    ...validTicket,
    category: 'A'.repeat(101)
});

for (const field of [
    'organizationId',
    'createdBy',
    'assignedTo',
    'status',
    'role',
    'ticketNumber',
    'resolution',
    'version',
    'slaPolicyId'
]) {
    invalid(`Creation field injection blocked: ${field}`,
        createTicketSchema, {
            ...validTicket,
            [field]: id
        }
    );
}


console.log('\n===== TICKET LIST VALIDATION =====');

valid('Default listing configuration', ticketListSchema, {},
    data => {
        assert.equal(data.page, 1);
        assert.equal(data.limit, 20);
        assert.equal(data.status, 'all');
        assert.equal(data.queue, 'all');
        assert.equal(data.sortOrder, 'desc');
    }
);

valid('Query pagination conversion', ticketListSchema, {
    page: '2',
    limit: '50'
}, data => {
    assert.equal(data.page, 2);
    assert.equal(data.limit, 50);
});

for (const status of TICKET_STATUSES) {
    valid(`Status filter ${status}`, ticketListSchema, {
        status
    });
}

for (const queue of [
    'unassigned',
    'assigned',
    'my_tickets',
    'in_progress',
    'waiting_client',
    'waiting_internal',
    'resolved',
    'reopened',
    'closed',
    'sla_at_risk',
    'sla_breached'
]) {
    valid(`Queue ${queue}`, ticketListSchema, { queue });
}

invalid('Invalid status filter', ticketListSchema, {
    status: 'deleted'
});

invalid('Invalid priority filter', ticketListSchema, {
    priority: 'urgent'
});

invalid('Invalid queue', ticketListSchema, {
    queue: 'unknown'
});

invalid('Page zero rejected', ticketListSchema, {
    page: 0
});

invalid('Negative page rejected', ticketListSchema, {
    page: -1
});

invalid('Fractional page rejected', ticketListSchema, {
    page: 1.5
});

invalid('Excessive page rejected', ticketListSchema, {
    page: 100001
});

invalid('Excessive page size rejected', ticketListSchema, {
    limit: 101
});

invalid('Zero page size rejected', ticketListSchema, {
    limit: 0
});

invalid('Invalid sort field rejected', ticketListSchema, {
    sortBy: 'password_hash'
});

invalid('SQL sort injection rejected', ticketListSchema, {
    sortBy: 'created_at; DROP TABLE tickets'
});

invalid('Invalid sort direction rejected', ticketListSchema, {
    sortOrder: 'invalid'
});

invalid('Organization scope injection rejected', ticketListSchema, {
    organizationId: id
});

invalid('Invalid assignee filter', ticketListSchema, {
    assignedTo: 'invalid'
});

invalid('Invalid creator filter', ticketListSchema, {
    createdBy: 'invalid'
});

invalid('Oversized search rejected', ticketListSchema, {
    search: 'A'.repeat(251)
});


console.log('\n===== TICKET UPDATE VALIDATION =====');

valid('Valid subject update', updateTicketSchema, {
    subject: 'Updated network issue',
    version: 1
});

valid('Valid priority update', updateTicketSchema, {
    priority: 'critical',
    version: 1
});

valid('Category removal accepted', updateTicketSchema, {
    category: null,
    version: 1
});

invalid('Update without version', updateTicketSchema, {
    priority: 'high'
});

invalid('Empty update rejected', updateTicketSchema, {
    version: 1
});

invalid('Zero version rejected', updateTicketSchema, {
    priority: 'high',
    version: 0
});

invalid('Negative version rejected', updateTicketSchema, {
    priority: 'high',
    version: -1
});

invalid('Fractional version rejected', updateTicketSchema, {
    priority: 'high',
    version: 1.5
});

invalid('Version overflow rejected', updateTicketSchema, {
    priority: 'high',
    version: 2147483648
});

invalid('String version rejected', updateTicketSchema, {
    priority: 'high',
    version: '1'
});

invalid('Direct status modification rejected', updateTicketSchema, {
    priority: 'high',
    status: 'closed',
    version: 1
});

invalid('Ticket owner modification rejected', updateTicketSchema, {
    subject: 'Updated ticket',
    createdBy: id,
    version: 1
});


console.log('\n===== ASSIGNMENT AND LIFECYCLE VALIDATION =====');

valid('Valid administrator assignment', assignTicketSchema, {
    administratorId: id,
    version: 1
});

invalid('Invalid administrator UUID', assignTicketSchema, {
    administratorId: 'invalid',
    version: 1
});

invalid('Assignment without version', assignTicketSchema, {
    administratorId: id
});

for (const status of [
    'in_progress',
    'waiting_client',
    'waiting_internal'
]) {
    valid(`Lifecycle status ${status}`, updateTicketStatusSchema, {
        status,
        version: 1
    });
}

for (const status of [
    'new',
    'assigned',
    'resolved',
    'reopened',
    'closed'
]) {
    invalid(`Direct lifecycle status ${status} rejected`,
        updateTicketStatusSchema, {
            status,
            version: 1
        }
    );
}

valid('Valid resolution', resolveTicketSchema, {
    resolution: 'Network configuration corrected.',
    version: 1
});

invalid('Empty resolution rejected', resolveTicketSchema, {
    resolution: '   ',
    version: 1
});

invalid('Oversized resolution rejected', resolveTicketSchema, {
    resolution: 'A'.repeat(10001),
    version: 1
});

valid('Valid reopening reason', reopenTicketSchema, {
    reason: 'The issue occurred again.',
    version: 1
});

invalid('Missing reopening reason', reopenTicketSchema, {
    version: 1
});

invalid('Short reopening reason', reopenTicketSchema, {
    reason: 'AB',
    version: 1
});

invalid('Oversized reopening reason', reopenTicketSchema, {
    reason: 'A'.repeat(1001),
    version: 1
});

valid('Valid ticket closure', closeTicketSchema, {
    version: 1
});

valid('Closure with reason', closeTicketSchema, {
    reason: 'Issue confirmed resolved.',
    version: 1
});

invalid('Closure without version', closeTicketSchema, {});


console.log('\n===== CONVERSATION VALIDATION =====');

valid('Valid public reply', createTicketMessageSchema, {
    message: 'Thank you for the update.',
    visibility: 'public'
});

valid('Default public visibility', createTicketMessageSchema, {
    message: 'Please provide an update.'
}, data => {
    assert.equal(data.visibility, 'public');
});

valid('Internal note format accepted', createTicketMessageSchema, {
    message: 'Investigating the reported issue.',
    visibility: 'internal'
});

invalid('Empty message rejected', createTicketMessageSchema, {
    message: '   '
});

invalid('Oversized message rejected', createTicketMessageSchema, {
    message: 'A'.repeat(10001)
});

invalid('Invalid visibility rejected', createTicketMessageSchema, {
    message: 'Test message',
    visibility: 'private'
});

invalid('Message author injection rejected', createTicketMessageSchema, {
    message: 'Test message',
    authorId: id
});

invalid('Message organization injection rejected',
    createTicketMessageSchema, {
        message: 'Test message',
        organizationId: id
    }
);


console.log('\n===== ACTIVITY PAGINATION VALIDATION =====');

valid('Default activity pagination', ticketActivityListSchema, {},
    data => {
        assert.equal(data.page, 1);
        assert.equal(data.limit, 20);
        assert.equal(data.sortOrder, 'asc');
    }
);

valid('Valid activity pagination', ticketActivityListSchema, {
    page: '2',
    limit: '100',
    sortOrder: 'desc'
});

invalid('Invalid activity page', ticketActivityListSchema, {
    page: 0
});

invalid('Invalid activity limit', ticketActivityListSchema, {
    limit: 101
});

invalid('Invalid activity sort order', ticketActivityListSchema, {
    sortOrder: 'invalid'
});

invalid('Activity visibility injection rejected',
    ticketActivityListSchema, {
        visibility: 'internal'
    }
);


console.log('\n====================================');
console.log(`TOTAL TESTS: ${passed + failed}`);
console.log(`PASSED: ${passed}`);
console.log(`FAILED: ${failed}`);
console.log('====================================');

if (failed > 0) {
    process.exitCode = 1;
} else {
    console.log('ALL TICKET VALIDATION TESTS PASSED');
}
