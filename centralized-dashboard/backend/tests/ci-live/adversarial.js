// Adversarial HTTP checks against a live server (see tests/ci-live/common.js).
//
// Covers authentication and token handling, session revocation, CSRF, tenant
// and role isolation, input hardening, rate limiting, upload abuse and
// download headers. Every check is independent: one failure does not stop the
// others. Checks that document a known finding from
// docs/security-and-scalability-assessment.md are observations (INFO) and never
// fail the run, but they will show when behaviour changes.
//
// Role cases for Team Members run only when the database supports that role.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import jwt from 'jsonwebtoken';

import {
    ORIGIN,
    PASSWORD,
    api,
    createReporter,
    deepFind,
    login,
    multipart,
    randomIp,
    readFixtures,
    request,
    startServer,
    tinyPng
} from './common.js';

const fixtures = readFixtures();

// LOGIN_IP_LIMIT=150 is the smallest value the server accepts; it keeps the
// per-IP login limit check short.
const server = await startServer('adversarial', { LOGIN_IP_LIMIT: '150' });

const { default: pool } = await import('../../src/config/database.js');

const report = createReporter('adversarial');

// A different valid password, derived so that no credential is written down.
const NEW_PASSWORD = `${PASSWORD}-changed`;
const ISSUER = 'niteops-service-desk';
const AUDIENCE = 'niteops-users';

const inStatus = (response, allowed, label) =>
    assert.ok(
        allowed.includes(response.status),
        `${label}: expected ${allowed.join(' or ')}, got ` +
        `${response.status} ${response.text.slice(0, 160)}`
    );

const ticketOf = response => {
    const data = response.json?.data;
    const ticket = data?.ticket ?? data;

    assert.ok(ticket?.id, `no ticket in response: ${response.text.slice(0, 160)}`);

    return ticket;
};

async function createTicket(session, subject) {
    const response = await api(session, 'POST', '/api/tickets', {
        subject,
        description: 'Created by the CI live adversarial checks.'
    });

    inStatus(response, [201], 'create ticket');

    return ticketOf(response);
}

let S;
let orgA;
let orgB;

try {
    S = {
        adminA: await login('cilive-admin-a'),
        adminB: await login('cilive-admin-b'),
        clientA1: await login('cilive-client-a1'),
        clientA2: await login('cilive-client-a2'),
        clientB1: await login('cilive-client-b1')
    };

    orgA = S.adminA.user.organizationId;
    orgB = S.adminB.user.organizationId;

    assert.ok(orgA && orgB && orgA !== orgB, 'fixture organisations missing');
} catch (error) {
    console.error('Setup failed:', error.message);
    await server.stop();
    await pool.end();
    process.exit(1);
}

const ZERO = '00000000-0000-4000-8000-000000000000';

// ---------------------------------------------------- authentication

await report.check('A1', 'Protected routes reject requests with no session', async () => {
    const routes = [
        ['GET', '/api/auth/me'],
        ['GET', '/api/tickets'],
        ['GET', '/api/users'],
        ['GET', '/api/notifications'],
        ['GET', '/api/dashboard/summary'],
        ['GET', '/api/organizations'],
        ['GET', `/api/licenses/${orgA}`],
        ['POST', '/api/tickets'],
        ['PATCH', `/api/tickets/${ZERO}/assign`]
    ];

    for (const [method, path] of routes) {
        const response = await request({
            method,
            path,
            json: method === 'GET' ? undefined : {},
            ip: randomIp()
        });

        inStatus(response, [401], `${method} ${path}`);
    }

    return `${routes.length} routes returned 401`;
});

await report.check('A2', 'Garbage, tampered and forged tokens are rejected', async () => {
    const userId = S.adminA.user.id;
    const real = S.adminA.cookie.split('=')[1];
    const [header, payload, signature] = real.split('.');

    const flipped = signature.slice(0, -2) +
        (signature.endsWith('A') ? 'B' : 'A') + signature.slice(-1);

    const b64 = value =>
        Buffer.from(JSON.stringify(value)).toString('base64url');

    const claims = {
        sub: userId,
        sid: randomUUID(),
        iss: ISSUER,
        aud: AUDIENCE,
        exp: Math.floor(Date.now() / 1000) + 600
    };

    const sign = (overrides, secret = server.secret) =>
        jwt.sign({ sid: randomUUID(), ...overrides.payload }, secret, {
            algorithm: 'HS256',
            subject: userId,
            issuer: ISSUER,
            audience: AUDIENCE,
            expiresIn: 600,
            ...overrides.options
        });

    const cases = {
        'garbage value': 'not-a-token',
        'tampered signature': `${header}.${payload}.${flipped}`,
        'alg none': `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.`,
        'valid signature but unknown session': sign({}),
        'signed with another secret': sign({}, 'x'.repeat(64)),
        'wrong audience': sign({ options: { audience: 'someone-else' } }),
        'wrong issuer': sign({ options: { issuer: 'someone-else' } }),
        expired: jwt.sign(
            { sid: randomUUID(), exp: Math.floor(Date.now() / 1000) - 60 },
            server.secret,
            { algorithm: 'HS256', subject: userId, issuer: ISSUER, audience: AUDIENCE }
        )
    };

    for (const [name, token] of Object.entries(cases)) {
        const response = await request({
            path: '/api/auth/me',
            cookie: `niteops_session=${token}`,
            ip: randomIp()
        });

        inStatus(response, [401], name);
    }

    return `${Object.keys(cases).length} bad tokens rejected`;
});

await report.check('A3', 'A session stops working after logout', async () => {
    const session = await login('cilive-client-a2');

    inStatus(await api(session, 'GET', '/api/auth/me'), [200], 'before logout');
    inStatus(await api(session, 'POST', '/api/auth/logout', {}), [200], 'logout');
    inStatus(await api(session, 'GET', '/api/auth/me'), [401], 'after logout');
});

await report.check('A4', 'Changing a password revokes every session and the old password', async () => {
    const first = await login('cilive-pwchange');
    const second = await login('cilive-pwchange');

    const change = await api(first, 'POST', '/api/auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD
    });

    inStatus(change, [200], 'change password');
    inStatus(await api(second, 'GET', '/api/auth/me'), [401], 'other session');
    inStatus(await api(first, 'GET', '/api/auth/me'), [401], 'same session');

    const old = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier: 'cilive-pwchange', password: PASSWORD },
        ip: randomIp()
    });

    inStatus(old, [401], 'old password');

    await login('cilive-pwchange', NEW_PASSWORD);
});

await report.check('A5', 'Login failures do not reveal whether an account exists', async () => {
    const known = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier: 'cilive-client-a1', password: 'wrong-password-123' },
        ip: randomIp()
    });

    const unknown = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier: 'nobody-here-123', password: 'wrong-password-123' },
        ip: randomIp()
    });

    assert.equal(known.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(known.json?.message, unknown.json?.message);
});

// --------------------------------------------------------------- CSRF

await report.check('C1', 'Login rejects foreign origins and cross-site requests', async () => {
    const body = { identifier: 'cilive-client-a1', password: PASSWORD };

    const foreign = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: body,
        origin: 'https://evil.example',
        ip: randomIp()
    });

    inStatus(foreign, [403], 'foreign Origin');

    const crossSite = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: body,
        headers: { 'sec-fetch-site': 'cross-site' },
        ip: randomIp()
    });

    inStatus(crossSite, [403], 'Sec-Fetch-Site cross-site');
    assert.equal(crossSite.headers['set-cookie'], undefined, 'cookie set on blocked login');
});

await report.check('C2', 'State-changing calls need a matching Origin or Referer', async () => {
    const send = extra => api(S.clientA1, 'POST', '/api/tickets', {
        subject: 'CSRF probe',
        description: 'This ticket must never be created.'
    }, extra);

    inStatus(await send({ origin: 'https://evil.example' }), [403], 'foreign Origin');
    inStatus(await send({ origin: null }), [403], 'no Origin and no Referer');

    inStatus(
        await send({ origin: null, headers: { referer: 'https://evil.example/page' } }),
        [403],
        'foreign Referer'
    );

    inStatus(
        await send({ headers: { 'sec-fetch-site': 'cross-site' } }),
        [403],
        'cross-site fetch metadata'
    );

    const created = await pool.query(
        `SELECT COUNT(*)::int AS total FROM tickets WHERE subject = 'CSRF probe'`
    );

    assert.equal(created.rows[0].total, 0, 'a blocked request still created a ticket');
});

await report.check('C3', 'CORS never echoes a foreign origin', async () => {
    const response = await request({
        path: '/api/health',
        origin: 'https://evil.example'
    });

    const allowed = response.headers['access-control-allow-origin'];

    assert.ok(
        allowed === undefined || allowed === ORIGIN,
        `Access-Control-Allow-Origin was ${allowed}`
    );
});

// ------------------------------------------- tenant and role isolation

let ticketB;
let ticketA1;

await report.check('T1', 'A Team Lead cannot reach another organisation by id', async () => {
    const paths = [
        `/api/users/organization/${orgB}`,
        `/api/licenses/${orgB}`,
        `/api/tickets/organization/${orgB}`,
        `/api/sla/${orgB}/policies`
    ];

    for (const path of paths) {
        inStatus(await api(S.adminA, 'GET', path), [403, 404], path);
    }

    const create = await api(S.adminA, 'POST', `/api/users/organization/${orgB}`, {
        name: 'Intruder',
        username: 'cilive-intruder',
        email: 'cilive-intruder@example.invalid',
        password: PASSWORD
    });

    inStatus(create, [403, 404], 'create user in other organisation');

    // Added with the Team Lead / Team Member role; a 404 before it exists.
    const createMember = await api(
        S.adminA,
        'POST',
        `/api/users/organization/${orgB}/team-members`,
        {
            name: 'Intruder',
            username: 'cilive-intruder-member',
            email: 'cilive-intruder-member@example.invalid',
            password: PASSWORD
        }
    );

    inStatus(createMember, [403, 404], 'create team member in other organisation');
});

await report.check('T2', 'Tickets of another organisation are invisible and untouchable', async () => {
    ticketB = await createTicket(S.clientB1, 'Organisation B private ticket');

    for (const [who, session] of [['team lead', S.adminA], ['client', S.clientA1]]) {
        inStatus(await api(session, 'GET', `/api/tickets/${ticketB.id}`), [403, 404], `${who} read`);

        inStatus(
            await api(session, 'POST', `/api/tickets/${ticketB.id}/messages`, {
                message: 'Cross-tenant reply'
            }),
            [403, 404],
            `${who} reply`
        );
    }

    inStatus(
        await api(S.adminA, 'PATCH', `/api/tickets/${ticketB.id}/status`, {
            status: 'in_progress',
            version: 1
        }),
        [403, 404],
        'team lead status change'
    );

    const list = await api(S.adminA, 'GET', '/api/tickets?limit=100');

    inStatus(list, [200], 'list');
    assert.ok(!list.text.includes(ticketB.id), 'other organisation ticket in list');
});

await report.check('T3', 'A client cannot see another client\'s ticket in the same organisation', async () => {
    ticketA1 = await createTicket(S.clientA1, 'Client A1 private ticket');

    inStatus(await api(S.clientA2, 'GET', `/api/tickets/${ticketA1.id}`), [403, 404], 'read');

    inStatus(
        await api(S.clientA2, 'POST', `/api/tickets/${ticketA1.id}/messages`, {
            message: 'Peer reply'
        }),
        [403, 404],
        'reply'
    );

    const list = await api(S.clientA2, 'GET', '/api/tickets?limit=100');

    inStatus(list, [200], 'list');
    assert.ok(!list.text.includes(ticketA1.id), 'peer ticket in list');
});

await report.check('T4', 'A client cannot use staff-only endpoints', async () => {
    const calls = [
        ['PATCH', `/api/tickets/${ticketA1.id}/assign`, { assigneeId: S.adminA.user.id, version: 1 }],
        ['PATCH', `/api/tickets/${ticketA1.id}/status`, { status: 'in_progress', version: 1 }],
        ['POST', `/api/tickets/${ticketA1.id}/internal-notes`, { message: 'client note', visibility: 'internal' }],
        ['GET', '/api/users'],
        ['GET', `/api/users/${S.clientA2.user.id}`],
        ['POST', `/api/users/organization/${orgA}`, {
            name: 'Nope', username: 'cilive-nope', email: 'nope@example.invalid', password: PASSWORD
        }],
        ['POST', `/api/users/organization/${orgA}/team-members`, {
            name: 'Nope', username: 'cilive-nope3', email: 'nope3@example.invalid', password: PASSWORD
        }],
        ['GET', `/api/tickets/organization/${orgA}`],
        ['PUT', `/api/sla/${orgA}/policies/high`, {}],
        ['GET', '/api/organizations']
    ];

    for (const [method, path, body] of calls) {
        inStatus(await api(S.clientA1, method, path, body), [403, 404], `${method} ${path}`);
    }

    return `${calls.length} staff-only calls refused`;
});

await report.check('T5', 'Internal notes never reach the client', async () => {
    const marker = `INTERNAL-${randomUUID()}`;

    inStatus(
        await api(S.adminA, 'POST', `/api/tickets/${ticketA1.id}/internal-notes`, {
            message: marker,
            visibility: 'internal'
        }),
        [201],
        'team lead internal note'
    );

    const asStaff = await api(S.adminA, 'GET', `/api/tickets/${ticketA1.id}/messages`);

    assert.ok(asStaff.text.includes(marker), 'control failed: staff cannot see the note');

    for (const path of [
        `/api/tickets/${ticketA1.id}/messages`,
        `/api/tickets/${ticketA1.id}`,
        `/api/tickets/${ticketA1.id}/history`,
        '/api/notifications?limit=100'
    ]) {
        const response = await api(S.clientA1, 'GET', path);

        assert.ok(!response.text.includes(marker), `internal note visible at ${path}`);
    }
});

if (fixtures.teamMembers) {
    await report.check('T6', 'A Team Member only reaches tickets assigned to them', async () => {
        const memberOne = await login('cilive-member-a1');
        const memberTwo = await login('cilive-member-a2');

        const assigned = await createTicket(S.clientA1, 'Assigned to member one');
        const unassigned = await createTicket(S.clientA1, 'Unassigned');
        const other = await createTicket(S.clientA1, 'Assigned to member two');

        const assign = async (ticket, member) => {
            const details = await api(S.adminA, 'GET', `/api/tickets/${ticket.id}`);
            const version = deepFind(details.json, 'version');

            const response = await api(S.adminA, 'PATCH', `/api/tickets/${ticket.id}/assign`, {
                assigneeId: member.user.id,
                version
            });

            inStatus(response, [200], `assign ${ticket.id}`);
        };

        await assign(assigned, memberOne);
        await assign(other, memberTwo);

        const list = await api(memberOne, 'GET', '/api/tickets?limit=100');

        inStatus(list, [200], 'member list');
        assert.ok(list.text.includes(assigned.id), 'assigned ticket missing from member list');
        assert.ok(!list.text.includes(unassigned.id), 'unassigned ticket in member list');
        assert.ok(!list.text.includes(other.id), 'other member ticket in member list');

        inStatus(await api(memberOne, 'GET', `/api/tickets/${assigned.id}`), [200], 'own ticket');
        inStatus(await api(memberOne, 'GET', `/api/tickets/${unassigned.id}`), [403, 404], 'unassigned');
        inStatus(await api(memberOne, 'GET', `/api/tickets/${other.id}`), [403, 404], 'other member');

        for (const ticket of [unassigned, other]) {
            inStatus(
                await api(memberOne, 'PATCH', `/api/tickets/${ticket.id}/status`, {
                    status: 'in_progress',
                    version: 1
                }),
                [403, 404],
                'status on a ticket not assigned'
            );

            inStatus(
                await api(memberOne, 'POST', `/api/tickets/${ticket.id}/messages`, {
                    message: 'Not mine'
                }),
                [403, 404],
                'reply on a ticket not assigned'
            );

            inStatus(
                await api(memberOne, 'POST', `/api/tickets/${ticket.id}/internal-notes`, {
                    message: 'Not mine', visibility: 'internal'
                }),
                [403, 404],
                'note on a ticket not assigned'
            );
        }

        for (const [method, path, body] of [
            ['PATCH', `/api/tickets/${assigned.id}/assign`, { assigneeId: memberTwo.user.id, version: 1 }],
            ['GET', '/api/users'],
            ['GET', `/api/users/${S.clientA1.user.id}`],
            ['POST', `/api/users/organization/${orgA}`, {
                name: 'Nope', username: 'cilive-nope2', email: 'nope2@example.invalid', password: PASSWORD
            }],
            ['POST', `/api/users/organization/${orgA}/team-members`, {
                name: 'Nope', username: 'cilive-nope4', email: 'nope4@example.invalid', password: PASSWORD
            }],
            ['GET', `/api/tickets/organization/${orgA}`],
            ['GET', `/api/licenses/${orgA}`],
            ['PUT', `/api/sla/${orgA}/policies/high`, {}]
        ]) {
            inStatus(await api(memberOne, method, path, body), [403, 404], `${method} ${path}`);
        }
    });
} else {
    report.skip(
        'T6',
        'A Team Member only reaches tickets assigned to them',
        'The database does not allow the team_member role yet.'
    );
}

// ------------------------------------------------- input hardening

await report.check('I1', 'Malformed, oversized and mistyped requests get clean errors', async () => {
    const post = (extra) => request({
        method: 'POST',
        path: '/api/auth/login',
        ip: randomIp(),
        ...extra
    });

    inStatus(
        await post({ json: { identifier: 'cilive-client-a1', password: PASSWORD, admin: true } }),
        [400],
        'unknown field'
    );

    const malformed = await post({
        body: Buffer.from('{"identifier":'),
        headers: { 'content-type': 'application/json' }
    });

    inStatus(malformed, [400], 'malformed JSON');
    assert.ok(!/SyntaxError|node_modules|\bat .*\(/.test(malformed.text), 'stack details leaked');

    inStatus(
        await post({
            body: Buffer.from('identifier=a&password=b'),
            headers: { 'content-type': 'text/plain' }
        }),
        [415],
        'wrong content type'
    );

    inStatus(
        await post({
            json: { identifier: 'a'.repeat(1_300_000), password: 'x' }
        }),
        [413],
        'oversized body'
    );
});

await report.check('I2', 'Injection-style query parameters are rejected or harmless', async () => {
    const enc = encodeURIComponent;

    for (const query of [
        `sortBy=${enc('createdAt;DROP TABLE users')}`,
        `status=${enc("x' OR '1'='1")}`,
        'page=-1',
        'limit=100000',
        'unknownParam=1',
        'assignedTo=1'
    ]) {
        inStatus(await api(S.clientA1, 'GET', `/api/tickets?${query}`), [400], query);
    }

    inStatus(await api(S.clientA1, 'GET', '/api/tickets/not-a-uuid'), [400], 'bad id');

    const search = await api(S.clientA1, 'GET', `/api/tickets?search=${enc("' OR 1=1--")}&limit=100`);

    inStatus(search, [200], 'tautology search');
    assert.ok(ticketB?.id, 'control failed: no organisation B ticket (T2 must pass first)');
    assert.ok(!search.text.includes(ticketB.id), 'tautology search returned another organisation');

    const slow = await api(S.clientA1, 'GET', `/api/tickets?search=${enc("'; SELECT pg_sleep(3);--")}`);

    inStatus(slow, [200], 'pg_sleep search');
    assert.ok(slow.ms < 2500, `search took ${Math.round(slow.ms)} ms`);

    const users = await pool.query('SELECT COUNT(*)::int AS total FROM users');

    assert.ok(users.rows[0].total > 0, 'users table was damaged');
});

await report.check('I3', 'Errors and headers do not leak implementation details', async () => {
    const missing = await request({ path: '/api/does-not-exist', ip: randomIp() });

    inStatus(missing, [404], 'unknown route');
    assert.ok(missing.json?.requestId, 'no request id in error body');
    assert.ok(!/node_modules|\bat .*\(|Error:/.test(missing.text), 'stack details leaked');

    const health = await request({ path: '/api/health' });

    assert.equal(health.headers['x-powered-by'], undefined);
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.ok(health.headers['x-request-id'], 'no X-Request-ID header');
});

// ------------------------------------------------------ rate limiting

await report.observe('R1', 'Lock-out of a named account from many addresses (finding M5: now needs 100 attempts, not 10)', async () => {
    let blockedAt = null;

    for (let attempt = 1; attempt <= 12; attempt++) {
        const response = await request({
            method: 'POST',
            path: '/api/auth/login',
            json: { identifier: 'cilive-lockme', password: 'wrong-password-123' },
            ip: randomIp()
        });

        if (response.status === 429 && blockedAt === null) blockedAt = attempt;
    }

    const owner = await request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier: 'cilive-lockme', password: PASSWORD },
        ip: randomIp()
    });

    return `attempts from 12 different addresses started returning 429 at attempt ` +
        `${blockedAt}; the owner's correct password then returned ${owner.status}`;
});

await report.check('R2', 'The per-address login limit engages and has a clean error', async () => {
    const ip = '203.0.113.7';
    let blocked = null;

    for (let attempt = 1; attempt <= 160 && !blocked; attempt++) {
        const response = await request({
            method: 'POST',
            path: '/api/auth/login',
            json: { identifier: `nobody-${attempt}-${randomUUID().slice(0, 8)}`, password: 'wrong-password-123' },
            ip
        });

        if (response.status === 429) blocked = { attempt, response };
        else inStatus(response, [401], `attempt ${attempt}`);
    }

    assert.ok(blocked, 'no 429 after 160 attempts from one address');
    assert.equal(blocked.response.json?.code, 'RATE_LIMIT_EXCEEDED');
    assert.ok(blocked.response.json?.requestId, 'no request id in 429 body');

    return `429 at attempt ${blocked.attempt}`;
});

await report.check('R3', 'A spoofed X-Forwarded-For cannot dodge the limit', async () => {
    const attempt = ip => request({
        method: 'POST',
        path: '/api/auth/login',
        json: { identifier: `nobody-${randomUUID().slice(0, 8)}`, password: 'wrong-password-123' },
        ip
    });

    inStatus(await attempt('198.51.100.1, 203.0.113.7'), [429], 'spoofed left-hand address');
    inStatus(await attempt('203.0.113.99'), [401], 'a different client');
});

await report.observe('R4', 'Concurrent logins are capped per process', async () => {
    const burst = await Promise.all(
        Array.from({ length: 24 }, (_, index) =>
            request({
                method: 'POST',
                path: '/api/auth/login',
                json: {
                    identifier: `cilive-burst-${String(index + 1).padStart(2, '0')}`,
                    password: PASSWORD
                },
                ip: randomIp()
            }))
    );

    const counts = {};

    for (const response of burst) {
        counts[response.status] = (counts[response.status] || 0) + 1;
    }

    const statuses = Object.keys(counts).map(Number);

    assert.ok(
        statuses.every(status => status === 200 || status === 503),
        `unexpected statuses ${JSON.stringify(counts)}`
    );

    for (const response of burst.filter(item => item.status === 503)) {
        assert.equal(response.json?.code, 'AUTH_BUSY');
        assert.ok(response.headers['retry-after'], 'no Retry-After on 503');
    }

    const health = await request({ path: '/api/health' });

    assert.equal(health.status, 200);

    return `24 simultaneous logins: ${JSON.stringify(counts)}; server healthy afterwards`;
});

// ------------------------------------------------------------ uploads

let uploaded;

await report.check('U1', 'A valid image uploads; unsafe files are refused', async () => {
    const url = `/api/tickets/${ticketA1.id}/attachments`;
    const png = tinyPng();

    const send = (files, extra = {}) => {
        const form = multipart(files);

        return api(S.clientA1, 'POST', url, undefined, {
            body: form.body,
            headers: form.headers,
            ...extra
        });
    };

    const ok = await send([{ filename: 'ci-live.png', type: 'image/png', data: png }]);

    inStatus(ok, [200, 201], 'valid upload');

    const listing = await api(S.clientA1, 'GET', url);

    inStatus(listing, [200], 'listing');

    uploaded = listing.json?.data?.attachments?.find(
        item => item.original_filename === 'ci-live.png'
    );

    assert.ok(uploaded?.id, 'uploaded attachment not in listing');

    inStatus(
        await send([{ filename: 'run.png.exe', type: 'application/octet-stream', data: png }]),
        [400, 415],
        'double extension'
    );

    inStatus(
        await send([{ filename: 'fake.png', type: 'image/png', data: Buffer.from('plain text, not an image') }]),
        [400],
        'content does not match extension'
    );

    inStatus(
        await send([{ filename: 'mime.png', type: 'application/octet-stream', data: png }]),
        [400, 415],
        'MIME type does not match extension'
    );

    const traversal = await send([
        { filename: '../../etc/passwd.png', type: 'image/png', data: png }
    ]);

    if (traversal.status < 300) {
        const names = (await api(S.clientA1, 'GET', url)).json?.data?.attachments ?? [];

        assert.ok(
            names.every(item => !/[\\/]|\.\./.test(item.original_filename)),
            'a path-like filename was stored'
        );
    } else {
        inStatus(traversal, [400, 415], 'path traversal name');
    }

    inStatus(
        await send(Array.from({ length: 6 }, (_, index) => ({
            filename: `many-${index}.png`, type: 'image/png', data: png
        }))),
        [400, 413],
        'six files'
    );

    // The server may refuse an oversized file before the client has finished
    // writing it, which shows up as a reset connection instead of a 413.
    const big = Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]);

    try {
        inStatus(
            await send([{ filename: 'big.png', type: 'image/png', data: big }]),
            [413],
            'file over 10 MiB'
        );
    } catch (error) {
        if (error instanceof assert.AssertionError) throw error;

        assert.match(
            error.message,
            /reset|hang up|EPIPE/i,
            `file over 10 MiB: ${error.message}`
        );
    }

    inStatus(
        await api(S.clientA1, 'POST', url, { not: 'multipart' }),
        [415],
        'JSON instead of multipart'
    );

    const foreign = multipart([
        { filename: 'x.png', type: 'image/png', data: png }
    ]);

    inStatus(
        await api(S.clientB1, 'POST', url, undefined, {
            body: foreign.body,
            headers: foreign.headers
        }),
        [403, 404],
        'other organisation uploading'
    );
});

await report.check('U2', 'Downloads are forced, non-executable and tenant-scoped', async () => {
    assert.ok(uploaded?.id, 'no uploaded attachment (U1 must pass first)');

    const url = `/api/tickets/${ticketA1.id}/attachments/${uploaded.id}/download`;

    const own = await api(S.clientA1, 'GET', url);

    inStatus(own, [200], 'own download');
    assert.match(own.headers['content-disposition'] ?? '', /^attachment/i);
    assert.equal(own.headers['content-type'], 'application/octet-stream');
    assert.equal(own.headers['x-content-type-options'], 'nosniff');
    assert.ok(Buffer.compare(own.raw, tinyPng()) === 0, 'downloaded bytes differ from upload');

    inStatus(await api(S.clientB1, 'GET', url), [403, 404], 'other organisation');
    inStatus(await api(S.clientA2, 'GET', url), [403, 404], 'other client');
    inStatus(await request({ path: url }), [401], 'no session');
});

// ------------------------------------------------------------- finish

await server.stop();
await pool.end();

process.exit(report.finish());
