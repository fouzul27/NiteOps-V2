import assert from 'node:assert/strict';

import {
    ROLES,
    ALL_ROLES,
    ASSIGNABLE_ROLES,
    TEAM_MEMBER_TARGET_STATUSES,
    isKnownRole,
    canReadInternalContent,
    ticketAccessCondition,
    actorOwnsTicket,
    actorCanReadInternalTicketContent
} from '../src/utils/roles.js';

let passed = 0;

function test(name, callback) {

    callback();

    console.log(`PASS ${++passed}: ${name}`);
}


// Records the values a condition registers, like a query builder.
function builder() {

    const values = [];

    return {
        values,
        parameter(value) {
            values.push(value);
            return `$${values.length}`;
        }
    };
}


const memberId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const clientId = '33333333-3333-4333-8333-333333333333';
const orgAId = '66666666-6666-4666-8666-666666666666';
const orgBId = '77777777-7777-4777-8777-777777777777';
const teamAId = '44444444-4444-4444-8444-444444444444';
const teamBId = '55555555-5555-4555-8555-555555555555';


console.log('\n===== ROLE CATALOG =====');

test('Exactly four roles exist', () => {

    assert.deepEqual(
        [...ALL_ROLES].sort(),
        [
            'administrator',
            'client',
            'super_admin',
            'team_member'
        ]
    );
});

test('Team Lead keeps the stored value administrator', () => {

    assert.equal(ROLES.TEAM_LEAD, 'administrator');
});

test('Unknown roles are not known', () => {

    for (const role of [
        undefined,
        null,
        '',
        'admin',
        'Administrator',
        'team-member',
        'staff',
        '__proto__',
        'constructor'
    ]) {
        assert.equal(isKnownRole(role), false, String(role));
    }
});

test('Only team roles can be assigned a ticket', () => {

    assert.deepEqual(
        [...ASSIGNABLE_ROLES].sort(),
        ['administrator', 'team_member']
    );
});


console.log('\n===== TICKET ROW ACCESS (SQL) =====');

test('Super Admin gets no extra row filter; Team Lead has shared org read scope', () => {

    const superBuilder = builder();

    assert.equal(
        ticketAccessCondition(
            { id: memberId, role: 'super_admin' },
            superBuilder.parameter
        ),
        null
    );

    assert.deepEqual(superBuilder.values, []);

    const leadBuilder = builder();

    assert.equal(
        ticketAccessCondition(
            { id: memberId, role: 'administrator', organization_id: orgAId, team_id: teamAId },
            leadBuilder.parameter
        ),
        't.organization_id = $1 AND (t.team_id IS NULL OR t.team_id = $2)'
    );

    assert.deepEqual(leadBuilder.values, [orgAId, teamAId]);
});

test('Client is limited to tickets they created inside their organization', () => {

    const b = builder();

    assert.equal(
        ticketAccessCondition(
            { id: clientId, role: 'client', organization_id: orgAId, team_id: null },
            b.parameter
        ),
        't.organization_id = $1 AND t.created_by = $2'
    );

    assert.deepEqual(b.values, [orgAId, clientId]);
});

test('Team Member is limited to tickets assigned to them inside their team', () => {

    const b = builder();

    assert.equal(
        ticketAccessCondition(
            { id: memberId, role: 'team_member', team_id: teamAId },
            b.parameter
        ),
        't.team_id = $1 AND t.assigned_to = $2'
    );

    assert.deepEqual(b.values, [teamAId, memberId]);
});

test('Team Member filter never uses created_by', () => {

    const condition = ticketAccessCondition(
        { id: memberId, role: 'team_member', team_id: teamAId },
        builder().parameter
    );

    assert.equal(condition.includes('created_by'), false);
});

test('Table alias is honoured', () => {

    assert.equal(
        ticketAccessCondition(
            { id: memberId, role: 'team_member', team_id: teamAId },
            builder().parameter,
            'tk'
        ),
        'tk.team_id = $1 AND tk.assigned_to = $2'
    );
});

test('Non-super-admin roles without team_id are denied', () => {

    for (const role of ['administrator', 'team_member', 'client']) {
        assert.throws(
            () => ticketAccessCondition(
                { id: memberId, role },
                builder().parameter
            ),
            error => error.code === 'ACCESS_DENIED',
            role
        );
    }
});

test('Unknown roles are denied instead of treated as staff', () => {

    for (const role of [
        undefined,
        null,
        '',
        'staff',
        'owner',
        'Administrator'
    ]) {

        assert.throws(
            () => ticketAccessCondition(
                { id: memberId, role },
                builder().parameter
            ),
            error => error.code === 'ACCESS_DENIED',
            String(role)
        );
    }
});

test('Missing actor is denied', () => {

    assert.throws(
        () => ticketAccessCondition(
            undefined,
            builder().parameter
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});

test('Condition never embeds the actor id in SQL text', () => {

    for (const role of ['administrator', 'client', 'team_member']) {

        const condition = ticketAccessCondition(
            { id: "x'; DROP TABLE tickets; --", role, organization_id: orgAId, team_id: teamAId },
            builder().parameter
        );

        assert.equal(condition.includes('DROP'), false);
        assert.match(condition, /= \$\d(?:\)|$)/);
    }
});


console.log('\n===== TICKET OWNERSHIP (LOADED ROW) =====');

const ticket = {
    organization_id: orgAId,
    team_id: teamAId,
    created_by: clientId,
    assigned_to: memberId
};

test('Assigned Team Member owns the ticket', () => {

    assert.equal(
        actorOwnsTicket(
            { id: memberId, role: 'team_member', team_id: teamAId },
            ticket
        ),
        true
    );
});

test('Another Team Member does not own the ticket', () => {

    assert.equal(
        actorOwnsTicket(
            { id: otherId, role: 'team_member', team_id: teamAId },
            ticket
        ),
        false
    );
});

test('Assigned Team Member in another team does not own the ticket', () => {

    assert.equal(
        actorOwnsTicket(
            { id: memberId, role: 'team_member', team_id: teamBId },
            ticket
        ),
        false
    );
});

test('Team Member does not own an unassigned ticket', () => {

    assert.equal(
        actorOwnsTicket(
            { id: memberId, role: 'team_member', team_id: teamAId },
            { team_id: teamAId, created_by: clientId, assigned_to: null }
        ),
        false
    );
});

test('Team Member id matching created_by does not grant access', () => {

    assert.equal(
        actorOwnsTicket(
            { id: memberId, role: 'team_member', team_id: teamAId },
            { team_id: teamAId, created_by: memberId, assigned_to: otherId }
        ),
        false
    );
});

test('Creator client owns the ticket in their organization; other clients or orgs do not', () => {

    assert.equal(
        actorOwnsTicket(
            { id: clientId, role: 'client', organization_id: orgAId, team_id: null },
            ticket
        ),
        true
    );

    assert.equal(
        actorOwnsTicket(
            { id: otherId, role: 'client', organization_id: orgAId, team_id: teamAId },
            ticket
        ),
        false
    );

    assert.equal(
        actorOwnsTicket(
            { id: clientId, role: 'client', organization_id: orgBId, team_id: teamAId },
            ticket
        ),
        false
    );
});

test('Client assigned_to match does not grant access', () => {

    assert.equal(
        actorOwnsTicket(
            { id: memberId, role: 'client', organization_id: orgAId, team_id: teamAId },
            ticket
        ),
        false
    );
});

test('Team Lead owns every ticket in their own team and none in another team', () => {

    assert.equal(
        actorOwnsTicket(
            { id: otherId, role: 'administrator', organization_id: orgAId, team_id: teamAId },
            ticket
        ),
        true
    );

    assert.equal(
        actorOwnsTicket(
            { id: otherId, role: 'administrator', organization_id: orgAId, team_id: teamBId },
            ticket
        ),
        false
    );
});

test('Internal content isolation isolates peer Team Leads across teams', () => {

    assert.equal(
        actorCanReadInternalTicketContent(
            { id: otherId, role: 'administrator', organization_id: orgAId, team_id: teamAId },
            ticket
        ),
        true
    );

    assert.equal(
        actorCanReadInternalTicketContent(
            { id: otherId, role: 'administrator', organization_id: orgAId, team_id: teamBId },
            ticket
        ),
        false
    );

    assert.equal(
        actorCanReadInternalTicketContent(
            { id: otherId, role: 'administrator', organization_id: orgAId, team_id: teamBId },
            { ...ticket, team_id: null }
        ),
        false
    );
});

test('Unknown roles own nothing', () => {

    for (const role of [undefined, 'staff', '']) {

        assert.equal(
            actorOwnsTicket({ id: memberId, role }, ticket),
            false
        );
    }

    assert.equal(actorOwnsTicket(undefined, ticket), false);
});


console.log('\n===== INTERNAL CONTENT =====');

test('Staff roles read internal content', () => {

    for (const role of [
        'super_admin',
        'administrator',
        'team_member'
    ]) {
        assert.equal(canReadInternalContent(role), true, role);
    }
});

test('Clients and unknown roles never read internal content', () => {

    for (const role of ['client', undefined, 'staff', '']) {
        assert.equal(
            canReadInternalContent(role),
            false,
            String(role)
        );
    }
});


console.log('\n===== TEAM MEMBER STATUS RIGHTS =====');

test('Team Member can report progress and waiting states', () => {

    assert.deepEqual(
        [...TEAM_MEMBER_TARGET_STATUSES],
        ['in_progress', 'resolving', 'waiting_client', 'waiting_internal', 'resolved']
    );
});

test('Team Member rights exclude closing, reopening, and assignment', () => {

    for (const status of [
        'closed',
        'reopened',
        'new',
        'assigned'
    ]) {
        assert.equal(
            TEAM_MEMBER_TARGET_STATUSES.includes(status),
            false,
            status
        );
    }
});

test('Policy tables are frozen', () => {

    assert.throws(() => ALL_ROLES.push('root'));
    assert.throws(() => ASSIGNABLE_ROLES.push('client'));
    assert.throws(() => TEAM_MEMBER_TARGET_STATUSES.push('closed'));
});


console.log('\n====================================');
console.log(`ROLE POLICY TESTS: ${passed} PASSED`);
console.log('====================================');
