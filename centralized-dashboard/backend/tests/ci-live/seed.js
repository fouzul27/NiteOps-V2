// Seeds the throwaway CI database for the live security and load checks.
//
//   * A small named cast for the adversarial checks: two organisations (A, B),
//     each with a Team Lead (stored role "administrator") and clients; plus
//     Team Members in organisation A when the schema supports that role.
//   * A bulk population for the load run: CI_LIVE_LOAD_ORGS organisations of
//     CI_LIVE_LOAD_USERS_PER_ORG clients each (default 100 x 500 = 50,000), so
//     index behaviour is realistic. One password hash is computed once and
//     shared, as bcrypt at cost 12 would otherwise take hours.
//
// Needs the runtime database environment (DB_HOST, DB_NAME, DB_USER,
// DB_PASSWORD) and a migrated schema. Refuses to run twice.

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { PASSWORD, resultsDir } from './common.js';

process.env.NODE_ENV ??= 'development';

const { default: pool } = await import('../../src/config/database.js');
const { hashPassword } = await import('../../src/utils/password.js');
const { initializeDefaultSlaPolicies } =
    await import('../../src/services/sla-policy.service.js');

const loadOrgs = Number(process.env.CI_LIVE_LOAD_ORGS || 100);
const loadUsersPerOrg = Number(process.env.CI_LIVE_LOAD_USERS_PER_ORG || 500);

if (
    !Number.isInteger(loadOrgs) || loadOrgs < 1 ||
    !Number.isInteger(loadUsersPerOrg) || loadUsersPerOrg < 1
) {
    throw new Error('Invalid CI_LIVE_LOAD_ORGS / CI_LIVE_LOAD_USERS_PER_ORG');
}

const started = Date.now();
const db = await pool.connect();

try {
    const existing = await db.query(
        `SELECT 1 FROM users WHERE username = 'cilive-superadmin'`
    );

    if (existing.rowCount > 0) {
        throw new Error('Fixtures already exist; use a fresh database');
    }

    const hash = await hashPassword(PASSWORD);

    await db.query('BEGIN');

    const superAdminId = randomUUID();

    await db.query(`
        INSERT INTO users (
            id, organization_id, name, username, email,
            password_hash, role, status, must_change_password
        )
        VALUES ($1, NULL, 'CI Live Super Admin', 'cilive-superadmin',
                'cilive-superadmin@example.invalid', $2,
                'super_admin', 'active', FALSE)
    `, [superAdminId, hash]);

    const orgs = {
        a: randomUUID(),
        b: randomUUID()
    };

    for (const [key, id] of Object.entries(orgs)) {
        await db.query(`
            INSERT INTO organizations (id, code, name, email, status)
            VALUES ($1, $2, $3, $4, 'active')
        `, [
            id,
            `CILIVE-${key.toUpperCase()}`,
            `CI Live Organization ${key.toUpperCase()}`,
            `org-${key}@example.invalid`
        ]);
    }

    async function addUser(organizationId, username, role) {
        await db.query(`
            INSERT INTO users (
                id, organization_id, name, username, email,
                password_hash, role, status, must_change_password
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', FALSE)
        `, [
            randomUUID(),
            organizationId,
            `CI Live ${username}`,
            username,
            `${username}@example.invalid`,
            hash,
            role
        ]);
    }

    await addUser(orgs.a, 'cilive-admin-a', 'administrator');
    await addUser(orgs.b, 'cilive-admin-b', 'administrator');

    for (const username of [
        'cilive-client-a1',
        'cilive-client-a2',
        'cilive-lockme',
        'cilive-pwchange'
    ]) {
        await addUser(orgs.a, username, 'client');
    }

    await addUser(orgs.b, 'cilive-client-b1', 'client');

    // Accounts for the concurrent-login burst check.
    for (let n = 1; n <= 24; n++) {
        await addUser(
            orgs.a,
            `cilive-burst-${String(n).padStart(2, '0')}`,
            'client'
        );
    }

    // Team Members exist only if the schema allows the role. Detect that with
    // a savepoint so the same script works before and after the role change.
    let teamMembers = false;

    await db.query('SAVEPOINT team_member_probe');

    try {
        await addUser(orgs.a, 'cilive-member-a1', 'team_member');
        await addUser(orgs.a, 'cilive-member-a2', 'team_member');
        teamMembers = true;
    } catch (error) {
        if (error.code !== '23514') throw error;

        await db.query('ROLLBACK TO SAVEPOINT team_member_probe');
    }

    // Load population.
    await db.query(`
        INSERT INTO organizations (id, code, name, email, status)
        SELECT gen_random_uuid(),
               'CILIVE-LOAD-' || lpad(g::text, 3, '0'),
               'CI Live Load Org ' || g,
               'load-org-' || g || '@example.invalid',
               'active'
        FROM generate_series(1, $1::int) AS g
    `, [loadOrgs]);

    const loadOrgsCte = `
        (SELECT id, split_part(code, '-', 3)::int AS n
         FROM organizations
         WHERE code LIKE 'CILIVE-LOAD-%') AS o
    `;

    await db.query(`
        INSERT INTO users (
            id, organization_id, name, username, email,
            password_hash, role, status, must_change_password
        )
        SELECT gen_random_uuid(), o.id, 'Load Team Lead',
               'cilive-ladmin-' || o.n,
               'cilive-ladmin-' || o.n || '@example.invalid',
               $1, 'administrator', 'active', FALSE
        FROM ${loadOrgsCte}
    `, [hash]);

    await db.query(`
        INSERT INTO users (
            id, organization_id, name, username, email,
            password_hash, role, status, must_change_password
        )
        SELECT gen_random_uuid(), o.id, 'Load Client',
               'cilive-l-' || o.n || '-' || u,
               'cilive-l-' || o.n || '-' || u || '@example.invalid',
               $1, 'client', 'active', FALSE
        FROM ${loadOrgsCte}
        CROSS JOIN generate_series(1, $2::int) AS u
    `, [hash, loadUsersPerOrg]);

    // Licences last, as the existing fixtures do.
    await db.query(`
        INSERT INTO organization_licenses (
            organization_id, starts_at, expires_at, max_users, created_by
        )
        SELECT id, NOW() - INTERVAL '1 day', NOW() + INTERVAL '365 days',
               $1, $2
        FROM organizations
        WHERE code LIKE 'CILIVE-%'
    `, [loadUsersPerOrg + 100, superAdminId]);

    // Default SLA policies, as organisation creation does, so tickets carry
    // SLA deadlines and the dashboard queries do their normal work.
    const seeded = await db.query(
        `SELECT id FROM organizations WHERE code LIKE 'CILIVE-%'`
    );

    for (const row of seeded.rows) {
        await initializeDefaultSlaPolicies(db, row.id);
    }

    await db.query('COMMIT');

    const counts = (await pool.query(`
        SELECT
            (SELECT COUNT(*)::int FROM organizations
             WHERE code LIKE 'CILIVE-%') AS organizations,
            (SELECT COUNT(*)::int FROM users
             WHERE username LIKE 'cilive-%') AS users
    `)).rows[0];

    writeFileSync(
        path.join(resultsDir, 'fixtures.json'),
        JSON.stringify({
            teamMembers,
            loadOrgs,
            loadUsersPerOrg,
            ...counts
        }, null, 2)
    );

    console.log(
        `Seeded ${counts.users} users in ${counts.organizations} ` +
        `organisations in ${((Date.now() - started) / 1000).toFixed(1)} s ` +
        `(team members supported: ${teamMembers})`
    );
} catch (error) {
    try {
        await db.query('ROLLBACK');
    } catch {
        // connection already unusable
    }

    console.error(error);
    process.exitCode = 1;
} finally {
    db.release();
    await pool.end();
}
