import assert from 'node:assert/strict';

import {
    TICKET_TRANSITIONS,
    canTransition,
    assertTicketTransition,
    getAllowedTransitions,
    shouldPauseSla,
    shouldResumeSla
} from '../src/utils/ticket-lifecycle.js';

let passed = 0;

function test(name, callback) {

    callback();

    console.log(`PASS ${++passed}: ${name}`);
}


const expected = {
    new: ['assigned'],
    assigned: ['in_progress'],
    in_progress: [
        'resolving',
        'waiting_client',
        'waiting_internal',
        'resolved'
    ],
    resolving: [
        'in_progress',
        'waiting_client',
        'waiting_internal',
        'resolved'
    ],
    waiting_client: [
        'in_progress',
        'resolving',
        'resolved'
    ],
    waiting_internal: [
        'in_progress',
        'resolving',
        'resolved'
    ],
    resolved: [
        'reopened',
        'closed'
    ],
    reopened: ['in_progress'],
    closed: []
};


console.log('\n===== STATUS TRANSITION MATRIX =====');

for (const current of Object.keys(expected)) {

    for (const next of Object.keys(expected)) {

        test(`${current} -> ${next}`, () => {

            assert.equal(
                canTransition(current, next),
                expected[current].includes(next)
            );
        });
    }
}


console.log('\n===== ROLE PERMISSIONS =====');

for (const role of ['administrator']) {

    test(`${role} can start work`, () => {

        assert.equal(
            assertTicketTransition(
                'assigned',
                'in_progress',
                role
            ),
            true
        );
    });

    test(`${role} can resolve ticket`, () => {

        assert.equal(
            assertTicketTransition(
                'in_progress',
                'resolved',
                role
            ),
            true
        );
    });
}

console.log('\n===== TEAM MEMBER PERMISSIONS =====');

// Team Member workflow: Assigned -> In Progress -> Resolving ->
// Completed (stored as 'resolved').

for (const [from, to] of [
    ['assigned', 'in_progress'],
    ['in_progress', 'resolving'],
    ['in_progress', 'waiting_client'],
    ['in_progress', 'waiting_internal'],
    ['resolving', 'waiting_client'],
    ['resolving', 'waiting_internal'],
    ['resolving', 'resolved'],
    ['in_progress', 'resolved'],
    ['resolving', 'in_progress'],
    ['reopened', 'in_progress'],
    ['waiting_client', 'in_progress'],
    ['waiting_internal', 'resolving']
]) {

    test(`Team Member can move ${from} -> ${to}`, () => {

        assert.equal(
            assertTicketTransition(from, to, 'team_member'),
            true
        );
    });
}

for (const [from, to] of [
    ['resolved', 'closed'],
    ['resolved', 'reopened'],
    ['new', 'assigned']
]) {

    test(`Team Member cannot move ${from} -> ${to}`, () => {

        assert.throws(
            () => assertTicketTransition(from, to, 'team_member'),
            error => error.code === 'ACCESS_DENIED'
        );
    });
}

test('Team Member cannot skip a step: assigned -> resolving', () => {

    assert.throws(
        () => assertTicketTransition(
            'assigned',
            'resolving',
            'team_member'
        ),
        error =>
            error.code === 'INVALID_TICKET_TRANSITION'
    );
});

test('Team Member cannot touch a closed ticket', () => {

    assert.throws(
        () => assertTicketTransition(
            'closed',
            'in_progress',
            'team_member'
        ),
        error =>
            error.code === 'INVALID_TICKET_TRANSITION'
    );
});

test('Team Lead can move a ticket into Resolving', () => {

    assert.equal(
        assertTicketTransition(
            'in_progress',
            'resolving',
            'administrator'
        ),
        true
    );
});

test('Client cannot move a ticket into Resolving', () => {

    assert.throws(
        () => assertTicketTransition(
            'in_progress',
            'resolving',
            'client'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Super Admin cannot perform ticket lifecycle transitions', () => {

    assert.throws(
        () => assertTicketTransition(
            'assigned',
            'in_progress',
            'super_admin'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Client can reopen resolved ticket', () => {

    assert.equal(
        assertTicketTransition(
            'resolved',
            'reopened',
            'client'
        ),
        true
    );
});


test('Client cannot close resolved ticket', () => {

    assert.throws(
        () => assertTicketTransition(
            'resolved',
            'closed',
            'client'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Client cannot resolve ticket', () => {

    assert.throws(
        () => assertTicketTransition(
            'in_progress',
            'resolved',
            'client'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Client cannot assign ticket', () => {

    assert.throws(
        () => assertTicketTransition(
            'new',
            'assigned',
            'client'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Unknown role rejected', () => {

    assert.throws(
        () => assertTicketTransition(
            'new',
            'assigned',
            'unknown'
        ),
        error => error.code === 'ACCESS_DENIED'
    );
});


test('Closed ticket cannot be reopened', () => {

    assert.throws(
        () => assertTicketTransition(
            'closed',
            'reopened',
            'administrator'
        ),
        error =>
            error.code === 'INVALID_TICKET_TRANSITION'
    );
});


test('Unknown status rejected', () => {

    assert.equal(
        canTransition('unknown', 'resolved'),
        false
    );
});


test('Prototype property rejected', () => {

    assert.equal(
        canTransition('constructor', 'resolved'),
        false
    );
});


console.log('\n===== AVAILABLE ACTIONS =====');


test('Administrator receives valid transitions', () => {

    assert.deepEqual(
        getAllowedTransitions(
            'in_progress',
            'administrator'
        ),
        expected.in_progress
    );
});


test('Team Member receives permitted progress transitions', () => {

    assert.deepEqual(
        getAllowedTransitions('in_progress', 'team_member'),
        ['resolving', 'waiting_client', 'waiting_internal', 'resolved']
    );

    assert.deepEqual(
        getAllowedTransitions('resolving', 'team_member'),
        ['in_progress', 'waiting_client', 'waiting_internal', 'resolved']
    );
});


test('Team Member cannot close or reopen', () => {

    assert.deepEqual(
        getAllowedTransitions('resolved', 'team_member'),
        []
    );
});


test('Client receives only permitted transitions', () => {

    assert.deepEqual(
        getAllowedTransitions('resolved', 'client'),
        ['reopened']
    );
});


test('Client receives no staff-only actions', () => {

    assert.deepEqual(
        getAllowedTransitions(
            'in_progress',
            'client'
        ),
        []
    );
});


test('Unknown role receives no actions', () => {

    assert.deepEqual(
        getAllowedTransitions('resolved', 'unknown'),
        []
    );
});

test('Super Admin receives no ticket actions', () => {

    assert.deepEqual(
        getAllowedTransitions('resolved', 'super_admin'),
        []
    );
});


test('Returned actions cannot modify rules', () => {

    const actions = getAllowedTransitions(
        'new',
        'administrator'
    );

    actions.push('closed');

    assert.deepEqual(
        TICKET_TRANSITIONS.new,
        ['assigned']
    );
});


console.log('\n===== SLA PAUSE AND RESUME =====');


const ticket = {
    sla_policy_id: 'test-policy',
    resolution_due_at: new Date(),
    resolved_at: null,
    sla_pause_on_waiting_client: true,
    sla_paused_at: null
};


test('Waiting Client pauses configured SLA', () => {

    assert.equal(
        shouldPauseSla(ticket, 'waiting_client'),
        true
    );
});


test('Waiting Internal does not pause SLA', () => {

    assert.equal(
        shouldPauseSla(ticket, 'waiting_internal'),
        false
    );
});


test('Disabled pause policy respected', () => {

    assert.equal(
        shouldPauseSla({
            ...ticket,
            sla_pause_on_waiting_client: false
        }, 'waiting_client'),
        false
    );
});


test('Unconfigured SLA is not paused', () => {

    assert.equal(
        shouldPauseSla({
            ...ticket,
            sla_policy_id: null
        }, 'waiting_client'),
        false
    );
});


test('Already paused SLA is not paused again', () => {

    assert.equal(
        shouldPauseSla({
            ...ticket,
            sla_paused_at: new Date()
        }, 'waiting_client'),
        false
    );
});


test('Completed resolution SLA is not paused', () => {

    assert.equal(
        shouldPauseSla({
            ...ticket,
            resolved_at: new Date()
        }, 'waiting_client'),
        false
    );
});


const paused = {
    ...ticket,
    sla_paused_at: new Date()
};


test('Returning to In Progress resumes SLA', () => {

    assert.equal(
        shouldResumeSla(paused, 'in_progress'),
        true
    );
});


test('Resolving paused ticket ends pause', () => {

    assert.equal(
        shouldResumeSla(paused, 'resolved'),
        true
    );
});


test('Remaining in Waiting Client preserves pause', () => {

    assert.equal(
        shouldResumeSla(paused, 'waiting_client'),
        false
    );
});


test('Unpaused SLA does not resume again', () => {

    assert.equal(
        shouldResumeSla(ticket, 'in_progress'),
        false
    );
});


console.log('\n====================================');
console.log(`TICKET LIFECYCLE TESTS: ${passed} PASSED`);
console.log('====================================');
