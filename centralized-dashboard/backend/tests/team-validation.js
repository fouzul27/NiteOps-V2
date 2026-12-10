import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import {
    teamIdParamSchema,
    createTeamSchema,
    listTeamsSchema,
    updateTeamSchema,
    updateTeamStatusSchema,
    teamMembersQuerySchema,
    createTeamAccountSchema
} from '../src/validators/team.validator.js';

import {
    createTeamLeadSchema,
    createTeamMemberSchema,
    userListSchema
} from '../src/validators/user.validator.js';

import {
    reviewTicketSchema,
    ticketListSchema,
    ticketTeamSchema
} from '../src/validators/ticket.validator.js';

import { registerOrganizationSchema } from '../src/validators/organization.validator.js';

let passed = 0;

function test(name, callback) {
    callback();
    console.log(`PASS ${++passed}: ${name}`);
}

const ORG_ID = randomUUID();
const TEAM_ID = randomUUID();

const validLead = {
    name: 'Alice Lead',
    username: 'alice.lead',
    email: 'alice.lead@example.test',
    password: 'Strong-Unique-Password9!'
};

console.log('\n===== SUPPORT TEAM VALIDATORS =====');

test('Valid support team creation payload accepted', () => {
    const parsed = createTeamSchema.parse({
        organizationId: ORG_ID,
        name: 'Network Operations',
        description: 'Handles network and firewall escalations',
        lead: validLead
    });
    assert.equal(parsed.name, 'Network Operations');
    assert.equal(parsed.lead.username, 'alice.lead');
});

test('Team creation without lead rejected', () => {
    assert.throws(() => createTeamSchema.parse({
        organizationId: ORG_ID,
        name: 'Network Operations'
    }));
});

test('Team creation rejects weak lead password', () => {
    assert.throws(() => createTeamSchema.parse({
        organizationId: ORG_ID,
        name: 'Network Operations',
        lead: { ...validLead, password: 'Password123456!' }
    }));
});

test('Team update requires at least one permitted field', () => {
    assert.throws(() => updateTeamSchema.parse({}));
    assert.throws(() => updateTeamSchema.parse({ organizationId: ORG_ID }));
    assert.throws(() => updateTeamSchema.parse({ status: 'inactive' }));
    const parsed = updateTeamSchema.parse({ name: 'Platform Support' });
    assert.equal(parsed.name, 'Platform Support');
});

test('Team status update validates status and reason', () => {
    assert.throws(() => updateTeamStatusSchema.parse({ status: 'deleted', reason: 'Nope' }));
    assert.throws(() => updateTeamStatusSchema.parse({ status: 'inactive', reason: 'x' }));
    const parsed = updateTeamStatusSchema.parse({
        status: 'suspended',
        reason: 'Temporary team freeze'
    });
    assert.equal(parsed.status, 'suspended');
});

test('Team listing and members queries apply safe defaults and strict allowlists', () => {
    const teams = listTeamsSchema.parse({});
    assert.equal(teams.page, 1);
    assert.equal(teams.limit, 20);
    assert.equal(teams.status, 'all');

    const members = teamMembersQuerySchema.parse({});
    assert.equal(members.role, 'all');
    assert.equal(members.status, 'all');

    assert.throws(() => listTeamsSchema.parse({ sortBy: 'password_hash' }));
    assert.throws(() => teamMembersQuerySchema.parse({ role: 'super_admin' }));
});

test('Team account creation schema rejects role/team injection', () => {
    assert.throws(() => createTeamAccountSchema.parse({
        ...validLead,
        role: 'administrator'
    }));
    assert.throws(() => createTeamAccountSchema.parse({
        ...validLead,
        teamId: TEAM_ID
    }));
    const parsed = createTeamAccountSchema.parse(validLead);
    assert.equal(parsed.email, 'alice.lead@example.test');
});

test('Team ID param schema rejects malformed UUIDs', () => {
    assert.throws(() => teamIdParamSchema.parse({ id: 'not-a-uuid' }));
    assert.equal(teamIdParamSchema.parse({ id: TEAM_ID }).id, TEAM_ID);
});

console.log('\n===== USER & ORG TEAM EXTENSIONS =====');

test('createTeamLeadSchema requires exactly one of teamName or teamId', () => {
    assert.throws(() => createTeamLeadSchema.parse({
        organizationId: ORG_ID,
        ...validLead
    }));
    assert.throws(() => createTeamLeadSchema.parse({
        organizationId: ORG_ID,
        teamId: TEAM_ID,
        teamName: 'Both Provided',
        ...validLead
    }));
    const parsed = createTeamLeadSchema.parse({
        organizationId: ORG_ID,
        teamName: 'Cloud Desk',
        ...validLead
    });
    assert.equal(parsed.teamName, 'Cloud Desk');
});

test('createTeamMemberSchema and userListSchema accept optional teamId', () => {
    const member = createTeamMemberSchema.parse({ ...validLead, teamId: TEAM_ID });
    assert.equal(member.teamId, TEAM_ID);
    const list = userListSchema.parse({ teamId: TEAM_ID });
    assert.equal(list.teamId, TEAM_ID);
});

test('registerOrganizationSchema accepts optional teamName', () => {
    const parsed = registerOrganizationSchema.parse({
        name: 'Acme Corp',
        email: 'ops@acme.test',
        teamName: 'Tier 1 Support',
        administrator: validLead,
        license: {
            startsAt: new Date(Date.now() - 60000).toISOString(),
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
            maxUsers: 25
        }
    });
    assert.equal(parsed.teamName, 'Tier 1 Support');
});

console.log('\n===== TICKET REVIEW & TEAM ROUTING VALIDATORS =====');

test('reviewTicketSchema validates approve and rework decisions', () => {
    const approved = reviewTicketSchema.parse({ decision: 'approve', close: true, version: 3 });
    assert.equal(approved.close, true);

    const rework = reviewTicketSchema.parse({
        decision: 'rework',
        reason: 'Missing verification logs for VPN fix',
        version: 3
    });
    assert.equal(rework.decision, 'rework');

    assert.throws(() => reviewTicketSchema.parse({
        decision: 'rework',
        version: 3
    }));

    assert.throws(() => reviewTicketSchema.parse({
        decision: 'rework',
        close: true,
        reason: 'Missing verification logs',
        version: 3
    }));
});

test('ticketListSchema supports teamId and pending_review queue', () => {
    const parsed = ticketListSchema.parse({
        teamId: TEAM_ID,
        queue: 'pending_review'
    });
    assert.equal(parsed.teamId, TEAM_ID);
    assert.equal(parsed.queue, 'pending_review');
    assert.equal(ticketTeamSchema.parse({ teamId: TEAM_ID }).teamId, TEAM_ID);
});

console.log('\n====================================');
console.log(`TEAM VALIDATION TESTS: ${passed} PASSED`);
console.log('====================================');

