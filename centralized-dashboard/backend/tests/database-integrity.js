import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pool from '../src/config/database.js';

const isolatedTestDbPattern = /^niteops_(?:[a-z0-9_]+_)?test_[0-9a-f]{32}$/;
if (
    !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || '') ||
    (
        !(process.env.NODE_ENV === 'development' && process.env.DB_NAME === 'niteops_v2') &&
        !(process.env.NODE_ENV === 'test' && isolatedTestDbPattern.test(process.env.DB_NAME || ''))
    )
) {
    throw new Error('Database integrity tests require a local isolated test or development database');
}

const db = await pool.connect();
const suffix = randomUUID();

let passed = 0;

async function expectRejected(name, sql, params, code) {
    await db.query('SAVEPOINT test_case');

    let error;

    try {
        await db.query(sql, params);
    } catch (err) {
        error = err;
    }

    await db.query('ROLLBACK TO SAVEPOINT test_case');
    await db.query('RELEASE SAVEPOINT test_case');

    assert.equal(error?.code, code, name);

    console.log(`PASS: ${name}`);
    passed++;
}

try {
    await db.query('BEGIN');

    const createOrg = async (name) => {
        const result = await db.query(`
            INSERT INTO organizations (code, name, email)
            VALUES ($1, $2, $3)
            RETURNING id
        `, [
            `${name}-${suffix}`,
            name,
            `${name}@example.test`
        ]);

        return result.rows[0].id;
    };

    const createTeam = async (orgId, name) => {
        const result = await db.query(`
            INSERT INTO support_teams (organization_id, name, status)
            VALUES ($1, $2, 'active')
            RETURNING id
        `, [orgId, name]);

        return result.rows[0].id;
    };

    const orgA = await createOrg('Test-A');
    const orgB = await createOrg('Test-B');
    const teamA = await createTeam(orgA, 'Team-A');
    const teamB = await createTeam(orgB, 'Team-B');

    const createUser = async (org, teamId, role, name) => {
        const result = await db.query(`
            INSERT INTO users (
                organization_id, team_id, name, username,
                email, password_hash, role
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id
        `, [
            org,
            teamId,
            name,
            `${name}-${suffix}`,
            `${name}-${suffix}@example.test`,
            'TEST_ONLY_NOT_A_REAL_PASSWORD_HASH',
            role
        ]);

        return result.rows[0].id;
    };

    const superAdmin = await createUser(
        null, null, 'super_admin', 'test-super'
    );

    const adminA = await createUser(
        orgA, teamA, 'administrator', 'test-admin-a'
    );

    const adminB = await createUser(
        orgB, teamB, 'administrator', 'test-admin-b'
    );

    const clientA = await createUser(
        orgA, teamA, 'client', 'test-client-a'
    );

    const clientB = await createUser(
        orgB, teamB, 'client', 'test-client-b'
    );

    console.log('PASS: Valid organizations and roles');
    passed++;

    await expectRejected(
        'Duplicate Team Lead in same team blocked',
        `INSERT INTO users (
            organization_id, team_id, name, username,
            email, password_hash, role
        ) VALUES ($1, $2, $3, $4, $5, $6, 'administrator')`,
        [
            orgA, teamA, 'Duplicate Lead',
            `duplicate-${suffix}`,
            `duplicate-${suffix}@example.test`,
            'TEST_ONLY'
        ],
        '23505'
    );

    await expectRejected(
        'Client without organization blocked',
        `INSERT INTO users (
            name, username, email, password_hash, role
        ) VALUES ($1, $2, $3, $4, 'client')`,
        [
            'Invalid Client',
            `invalid-${suffix}`,
            `invalid-${suffix}@example.test`,
            'TEST_ONLY'
        ],
        '23514'
    );

    await expectRejected(
        'Invalid license dates blocked',
        `INSERT INTO organization_licenses (
            organization_id, starts_at,
            expires_at, created_by
        ) VALUES (
            $1, NOW(), NOW() - INTERVAL '1 day', $2
        )`,
        [orgA, superAdmin],
        '23514'
    );

    await db.query(`
        INSERT INTO organization_licenses (
            organization_id, starts_at,
            expires_at, created_by
        ) VALUES (
            $1,
            NOW() - INTERVAL '30 days',
            NOW() - INTERVAL '1 day',
            $2
        )
    `, [orgA, superAdmin]);

    const license = await db.query(`
        SELECT license_status, remaining_days
        FROM organization_license_status
        WHERE organization_id = $1
    `, [orgA]);

    assert.equal(
        license.rows[0].license_status,
        'expired'
    );

    assert.equal(
        license.rows[0].remaining_days,
        0
    );

    console.log('PASS: Expired license detected');
    passed++;

    const ticket = await db.query(`
        INSERT INTO tickets (
            organization_id, team_id, created_by,
            assigned_to, subject, description
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
    `, [
        orgA, teamA, clientA, adminA,
        'Test ticket', 'Integrity testing'
    ]);

    const ticketId = ticket.rows[0].id;

    console.log('PASS: Valid ticket relationship');
    passed++;

    await expectRejected(
        'Cross-organization ticket creator blocked',
        `INSERT INTO tickets (
            organization_id, team_id, created_by,
            subject, description
        ) VALUES ($1, $2, $3, $4, $5)`,
        [orgA, null, clientB, 'Invalid', 'Invalid'],
        '23503'
    );

    await expectRejected(
        'Cross-organization assignment blocked',
        `UPDATE tickets
         SET assigned_to = $1
         WHERE id = $2`,
        [adminB, ticketId],
        '23514'
    );

    await expectRejected(
        'Cross-organization message relationship blocked',
        `INSERT INTO ticket_messages (
            organization_id, ticket_id,
            author_id, message
        ) VALUES ($1, $2, $3, $4)`,
        [orgB, ticketId, clientB, 'Invalid'],
        '23503'
    );

    await expectRejected(
        'Invalid ticket priority blocked',
        `UPDATE tickets
         SET priority = 'invalid'
         WHERE id = $1`,
        [ticketId],
        '23514'
    );

    await expectRejected(
        'Invalid ticket status blocked',
        `UPDATE tickets
         SET status = 'invalid'
         WHERE id = $1`,
        [ticketId],
        '23514'
    );

    await expectRejected(
        'Invalid SLA duration blocked',
        `INSERT INTO sla_policies (
            organization_id, priority,
            first_response_minutes,
            resolution_minutes
        ) VALUES ($1, 'high', 60, 30)`,
        [orgA],
        '23514'
    );

    console.log(`\n${passed}/12 integrity tests passed.`);

} catch (error) {
    console.error('TEST FAILED:', error.message);
    process.exitCode = 1;

} finally {
    try {
        await db.query('ROLLBACK');
        console.log('Test records rolled back.');
    } finally {
        db.release();
        await pool.end();
    }
}
