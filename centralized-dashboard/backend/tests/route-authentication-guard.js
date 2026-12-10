// Route authentication guard (no database needed).
//
// Walks the real Express router tree built by src/app.js and checks, for every
// route, that:
//   1. `authenticate` runs before the handler, except for an explicit list of
//      public routes;
//   2. `requirePasswordChanged` also runs, except on the account routes that
//      must keep working while a password change is pending;
//   3. every router mounted in app.js is known to this test, so a new router
//      cannot be added without someone deciding how it is protected.
//
// It also derives, for each route, which roles get past the route's
// `authorizeRoles(...)` gates, by calling the gate with a fake request. A route
// with no gate relies on checks inside the service layer, and is reported as
// "service-level".
//
// Run it again after any change to roles or routes (for example the Team Lead /
// Team Member redesign) and compare the matrix:
//
//   node tests/route-authentication-guard.js            check only
//   node tests/route-authentication-guard.js --matrix   also print the matrix
//
// Importing the app does not open a database connection; the values below are
// placeholders so the configuration modules load.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.NODE_ENV ??= 'development';
process.env.DB_HOST ??= '127.0.0.1';
process.env.DB_NAME ??= 'route_guard_placeholder';
process.env.DB_USER ??= 'route_guard_placeholder';
process.env.DB_PASSWORD ??= 'route_guard_placeholder';
process.env.JWT_SECRET ??= randomBytes(64).toString('hex');

const { default: app } = await import('../src/app.js');

const {
    authenticate,
    requirePasswordChanged
} = await import('../src/middleware/auth.middleware.js');

// Mirror of the router mounts in src/app.js. If app.js mounts a router that is
// not listed here, the completeness check below fails.
const MOUNTS = [
    ['/api/auth', 'auth.routes.js'],
    ['/api/organizations', 'organization.routes.js'],
    ['/api/teams', 'team.routes.js'],
    ['/api/licenses', 'license.routes.js'],
    ['/api/notifications', 'notification.routes.js'],
    ['/api/users', 'user.routes.js'],
    ['/api/tickets', 'ticket.routes.js'],
    ['/api/sla', 'sla.routes.js'],
    ['/api/dashboard', 'dashboard.routes.js']
];

// Routes that are allowed to be reachable without a session. Adding to this
// list is a security decision and should be reviewed as one.
const PUBLIC_ROUTES = [
    'GET /api/health',
    'GET /api/ready',
    'POST /api/auth/login',
    // Second step of sign-in. There is no session yet; the request is
    // authorised by the signed, short-lived challenge from the login step,
    // and is rate limited per account (reviewed with the MFA feature).
    'POST /api/auth/mfa/verify'
];

// Authenticated routes that must not require a completed password change,
// otherwise a user forced to change their password could never do so.
const PASSWORD_CHANGE_EXEMPT = [
    'GET /api/auth/me',
    'POST /api/auth/logout',
    'POST /api/auth/change-password'
];

// Roles probed against each gate. A gate only checks membership, so a name
// that is not (yet) a stored role is harmless. 'administrator' is the stored
// value presented as "Team Lead"; 'team_member' is the Team Member role. The
// unknown role must never get through any gate (default-deny).
const PROBE_ROLES = [
    'super_admin',
    'administrator',
    'team_member',
    'client',
    '__unknown_role__'
];

const routers = new Map();

for (const [prefix, file] of MOUNTS) {
    const module = await import(`../src/routes/${file}`);
    routers.set(module.default, prefix);
}

function isRoleGate(handler) {
    return (
        typeof handler === 'function' &&
        handler.length === 3 &&
        handler.toString().includes('allowedRoles')
    );
}

function rolesAllowedBy(gate) {
    const allowed = [];

    for (const role of PROBE_ROLES) {
        let passed = false;

        const response = {
            status() { return response; },
            json() { return response; },
            setHeader() { return response; }
        };

        gate(
            { user: { role } },
            response,
            () => { passed = true; }
        );

        if (passed) allowed.push(role);
    }

    return allowed;
}

function intersect(current, next) {
    return current === null
        ? next
        : current.filter(role => next.includes(role));
}

const routes = [];
const unknownRouters = [];

function describeRoute(method, path, handlers, state) {
    let authenticated = state.authenticated;
    let passwordGate = state.passwordGate;
    let roles = state.roles;

    for (const handler of handlers) {
        if (handler === authenticate) authenticated = true;
        if (handler === requirePasswordChanged) passwordGate = true;
        if (isRoleGate(handler)) {
            roles = intersect(roles, rolesAllowedBy(handler));
        }
    }

    routes.push({
        key: `${method.toUpperCase()} ${path}`,
        authenticated,
        passwordGate,
        roles
    });
}

for (const layer of app.router.stack) {
    if (layer.route) {
        const methods = Object.keys(layer.route.methods);

        for (const method of methods) {
            describeRoute(
                method,
                layer.route.path,
                layer.route.stack.map(item => item.handle),
                { authenticated: false, passwordGate: false, roles: null }
            );
        }

        continue;
    }

    const router = layer.handle;

    if (!router || !Array.isArray(router.stack)) continue;

    const prefix = routers.get(router);

    if (prefix === undefined) {
        unknownRouters.push(layer.name || '<anonymous router>');
        continue;
    }

    const state = {
        authenticated: false,
        passwordGate: false,
        roles: null
    };

    for (const inner of router.stack) {
        if (!inner.route) {
            if (inner.handle === authenticate) {
                state.authenticated = true;
            }

            if (inner.handle === requirePasswordChanged) {
                state.passwordGate = true;
            }

            if (isRoleGate(inner.handle)) {
                state.roles = intersect(
                    state.roles,
                    rolesAllowedBy(inner.handle)
                );
            }

            continue;
        }

        for (const method of Object.keys(inner.route.methods)) {
            describeRoute(
                method,
                prefix + (inner.route.path === '/' ? '' : inner.route.path),
                inner.route.stack.map(item => item.handle),
                state
            );
        }
    }
}

// 3. Every mounted router is known.
assert.deepEqual(
    unknownRouters,
    [],
    'app.js mounts a router that tests/route-authentication-guard.js does not ' +
    `know about: ${unknownRouters.join(', ')}. Add it to MOUNTS after deciding ` +
    'how it is authenticated.'
);
console.log('PASS: every mounted router is covered by this guard');

assert.ok(
    routes.length >= 30,
    `Expected to find the application routes, found only ${routes.length}`
);
console.log(`PASS: ${routes.length} routes discovered`);

// 1. Authentication.
const unauthenticated = routes
    .filter(route => !route.authenticated)
    .map(route => route.key)
    .sort();

assert.deepEqual(
    unauthenticated,
    [...PUBLIC_ROUTES].sort(),
    'The set of routes reachable without authentication changed.'
);
console.log(
    `PASS: only ${PUBLIC_ROUTES.length} routes are public ` +
    `(${PUBLIC_ROUTES.join(', ')})`
);

// 2. Password-change gate.
const missingPasswordGate = routes
    .filter(route =>
        route.authenticated &&
        !route.passwordGate &&
        !PASSWORD_CHANGE_EXEMPT.includes(route.key)
    )
    .map(route => route.key);

assert.deepEqual(
    missingPasswordGate,
    [],
    'Authenticated routes without requirePasswordChanged.'
);
console.log('PASS: every protected route enforces requirePasswordChanged');

const exemptNotFound = PASSWORD_CHANGE_EXEMPT.filter(
    key => !routes.some(route => route.key === key)
);

assert.deepEqual(
    exemptNotFound,
    [],
    'PASSWORD_CHANGE_EXEMPT lists a route that no longer exists.'
);
console.log('PASS: password-change exemptions still match real routes');

// Default-deny: a role that does not exist must never pass a route gate.
const gatedForUnknown = routes
    .filter(route => route.roles !== null && route.roles.includes('__unknown_role__'))
    .map(route => route.key);

assert.deepEqual(
    gatedForUnknown,
    [],
    'A route gate lets an unknown role through.'
);
console.log('PASS: no route gate admits an unknown role');

if (process.argv.includes('--matrix')) {
    const rows = routes
        .slice()
        .sort((a, b) => a.key.localeCompare(b.key))
        .map(route => {
            const access = !route.authenticated
                ? 'public'
                : route.roles === null
                    ? 'any authenticated role (service-level checks)'
                    : route.roles.length
                        ? route.roles.join(', ')
                        : 'nobody (gate rejects every probed role)';

            return `| ${route.key} | ${access} |`;
        });

    console.log('\n| Route | Route-level access |');
    console.log('| --- | --- |');
    console.log(rows.join('\n'));
}

console.log('\nAll route authentication guard checks passed.');

process.exit(0);
