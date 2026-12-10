import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';

import pool from '../src/config/database.js';
import {
    hashPassword,
    verifyPassword
} from '../src/utils/password.js';

const DEMO_ENV_FLAG = 'DEMO_ENV_ENABLED';
const DEMO_CREDENTIALS_FILE = 'DEMO_CREDENTIALS_FILE';

const ORGANIZATION_A_ID = '10000000-0000-4000-8000-000000000001';
const ORGANIZATION_B_ID = '10000000-0000-4000-8000-000000000002';
const TEAM_ALPHA_ID = '20000000-0000-4000-8000-000000000001';
const TEAM_BETA_ID = '20000000-0000-4000-8000-000000000002';
const TEAM_GAMMA_ID = '20000000-0000-4000-8000-000000000003';

const USERS = [
    {
        id: '30000000-0000-4000-8000-000000000001',
        organizationId: null,
        teamId: null,
        name: 'Demo Super Admin',
        username: 'demo.super',
        email: 'demo.super@niteops.local',
        role: 'super_admin',
        label: 'Super Admin'
    },
    {
        id: '30000000-0000-4000-8000-000000000002',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_ALPHA_ID,
        name: 'Alpha Team Lead',
        username: 'lead.alpha',
        email: 'lead.alpha@niteops.local',
        role: 'administrator',
        label: 'Team Lead A'
    },
    {
        id: '30000000-0000-4000-8000-000000000003',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_BETA_ID,
        name: 'Beta Team Lead',
        username: 'lead.beta',
        email: 'lead.beta@niteops.local',
        role: 'administrator',
        label: 'Team Lead B'
    },
    {
        id: '30000000-0000-4000-8000-000000000004',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_ALPHA_ID,
        name: 'Alpha Engineer',
        username: 'member.alpha',
        email: 'member.alpha@niteops.local',
        role: 'team_member',
        label: 'Team Member'
    },
    {
        id: '30000000-0000-4000-8000-000000000005',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_ALPHA_ID,
        name: 'Alpha Client',
        username: 'client.alpha',
        email: 'client.alpha@niteops.local',
        role: 'client',
        label: 'Client'
    },
    {
        id: '30000000-0000-4000-8000-000000000006',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_BETA_ID,
        name: 'Beta Engineer',
        username: 'member.beta',
        email: 'member.beta@niteops.local',
        role: 'team_member',
        label: 'Synthetic Team Member'
    },
    {
        id: '30000000-0000-4000-8000-000000000007',
        organizationId: ORGANIZATION_A_ID,
        teamId: TEAM_BETA_ID,
        name: 'Beta Client',
        username: 'client.beta',
        email: 'client.beta@niteops.local',
        role: 'client',
        label: 'Synthetic Client'
    },
    {
        id: '30000000-0000-4000-8000-000000000008',
        organizationId: ORGANIZATION_B_ID,
        teamId: TEAM_GAMMA_ID,
        name: 'Gamma Team Lead',
        username: 'lead.gamma',
        email: 'lead.gamma@niteops.local',
        role: 'administrator',
        label: 'Synthetic Team Lead'
    },
    {
        id: '30000000-0000-4000-8000-000000000009',
        organizationId: ORGANIZATION_B_ID,
        teamId: TEAM_GAMMA_ID,
        name: 'Gamma Engineer',
        username: 'member.gamma',
        email: 'member.gamma@niteops.local',
        role: 'team_member',
        label: 'Synthetic Team Member'
    },
    {
        id: '30000000-0000-4000-8000-00000000000a',
        organizationId: ORGANIZATION_B_ID,
        teamId: TEAM_GAMMA_ID,
        name: 'Gamma Client',
        username: 'client.gamma',
        email: 'client.gamma@niteops.local',
        role: 'client',
        label: 'Synthetic Client'
    }
];

const TICKET_IDS = {
    alphaNew: '40000000-0000-4000-8000-000000000001',
    alphaAssigned: '40000000-0000-4000-8000-000000000002',
    alphaWaiting: '40000000-0000-4000-8000-000000000003',
    alphaResolving: '40000000-0000-4000-8000-000000000004',
    alphaResolved: '40000000-0000-4000-8000-000000000005',
    alphaClosed: '40000000-0000-4000-8000-000000000006',
    alphaReopened: '40000000-0000-4000-8000-000000000007',
    gammaNew: '40000000-0000-4000-8000-000000000008',
    gammaClosed: '40000000-0000-4000-8000-000000000009'
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function assertDemoEnvironment() {
    if (process.env[DEMO_ENV_FLAG] !== 'true') {
        throw new Error(
            `Demo initialization requires ${DEMO_ENV_FLAG}=true`
        );
    }

    if (
        process.env.NODE_ENV === 'production' ||
        process.env.DB_SSL === 'true'
    ) {
        throw new Error(
            'Demo initialization refused for a production database'
        );
    }

    if (!LOCAL_HOSTS.has(process.env.DB_HOST || '')) {
        throw new Error(
            'Demo initialization requires a localhost database'
        );
    }

    if (!/(?:^|_)demo(?:_|$)/i.test(process.env.DB_NAME || '')) {
        throw new Error(
            'Demo initialization requires a database name containing "demo"'
        );
    }

    if (
        process.env.DB_MIGRATION_USER ||
        process.env.DB_MIGRATION_PASSWORD
    ) {
        throw new Error(
            'Demo initialization must use the runtime database role'
        );
    }
}

function generatePassword() {
    const groups = [
        'ABCDEFGHJKLMNPQRSTUVWXYZ',
        'abcdefghijkmnopqrstuvwxyz',
        '23456789',
        '!@#$%^&*'
    ];
    const all = groups.join('');
    const characters = groups.map(
        group => group[randomInt(group.length)]
    );

    while (characters.length < 20) {
        characters.push(all[randomInt(all.length)]);
    }

    for (let index = characters.length - 1; index > 0; index--) {
        const swapIndex = randomInt(index + 1);
        [characters[index], characters[swapIndex]] =
            [characters[swapIndex], characters[index]];
    }

    return characters.join('');
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readStoredPasswords(contents) {
    const passwords = new Map();

    for (const user of USERS) {
        const pattern = new RegExp(
            `${escapeRegExp(user.email)}\\s*\\|\\s*Password:\\s*(\\S+)`,
            'i'
        );
        const match = pattern.exec(contents);

        if (match) {
            passwords.set(user.email, match[1]);
        }
    }

    return passwords;
}

async function loadCredentials(credentialsFile) {
    let contents = '';

    try {
        contents = await fs.readFile(credentialsFile, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }

    const stored = readStoredPasswords(contents);
    const passwords = new Map();

    for (const user of USERS) {
        const password = stored.get(user.email) || generatePassword();
        passwords.set(user.email, password);
    }

    return {
        passwords,
        existingContents: contents
    };
}

async function writeCredentials(credentialsFile, passwords) {
    await fs.mkdir(path.dirname(credentialsFile), { recursive: true });

    const lines = [
        'NiteOps V2 Local Demo Accounts',
        `Target database: ${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.DB_NAME}`,
        `Generated: ${new Date().toISOString()}`,
        'Passwords are generated locally and must not be committed.',
        ''
    ];

    for (const user of USERS) {
        lines.push(
            `${user.label.padEnd(24)} ${user.email} | Password: ${passwords.get(user.email)}`
        );
    }

    await fs.writeFile(
        credentialsFile,
        `${lines.join('\n')}\n`,
        { encoding: 'utf8', mode: 0o600 }
    );

    try {
        await fs.chmod(credentialsFile, 0o600);
    } catch {
        // Windows does not support POSIX mode bits; the file remains outside the repo.
    }
}

async function assertMigrationState(db) {
    const result = await db.query(`
        SELECT COUNT(*)::INTEGER AS count
        FROM schema_migrations
    `);

    if (result.rows[0].count !== 23) {
        throw new Error(
            `Demo initialization requires all 23 migrations; found ${result.rows[0].count}`
        );
    }
}

async function ensureOrganization(db, id, code, name, email) {
    await db.query(`
        INSERT INTO organizations (id, code, name, email, status)
        SELECT
            $1::UUID,
            $2::VARCHAR(50),
            $3::VARCHAR(200),
            $4::VARCHAR(254),
            'active'
        WHERE NOT EXISTS (
            SELECT 1
            FROM organizations
            WHERE code = $2
        )
    `, [id, code, name, email]);

    const result = await db.query(`
        SELECT id, code, name, status
        FROM organizations
        WHERE code = $1
    `, [code]);

    if (
        result.rowCount !== 1 ||
        result.rows[0].name !== name ||
        result.rows[0].status !== 'active'
    ) {
        throw new Error(
            `Existing demo organization '${code}' is not safe to reuse`
        );
    }

    return result.rows[0].id;
}

async function ensureTeam(db, id, organizationId, name, description) {
    await db.query(`
        INSERT INTO support_teams (
            id, organization_id, name, description, status
        )
        SELECT
            $1::UUID,
            $2::UUID,
            $3::VARCHAR(150),
            $4::TEXT,
            'active'
        WHERE NOT EXISTS (
            SELECT 1
            FROM support_teams
            WHERE organization_id = $2
              AND LOWER(TRIM(name)) = LOWER(TRIM($3))
        )
    `, [id, organizationId, name, description]);

    const result = await db.query(`
        SELECT id, status
        FROM support_teams
        WHERE organization_id = $1
          AND LOWER(TRIM(name)) = LOWER(TRIM($2))
    `, [organizationId, name]);

    if (result.rowCount !== 1 || result.rows[0].status !== 'active') {
        throw new Error(
            `Existing demo team '${name}' is not safe to reuse`
        );
    }

    return result.rows[0].id;
}

async function ensureUser(db, user, password, passwordHash) {
    await db.query(`
        INSERT INTO users (
            id, organization_id, team_id, name, username,
            email, password_hash, role, status,
            must_change_password
        )
        SELECT
            $1::UUID,
            $2::UUID,
            $3::UUID,
            $4::VARCHAR(150),
            $5::VARCHAR(100),
            $6::VARCHAR(254),
            $7::TEXT,
            $8::VARCHAR(20),
            'active', FALSE
        WHERE NOT EXISTS (
            SELECT 1
            FROM users
            WHERE LOWER(email) = LOWER($6)
        )
    `, [
        user.id,
        user.organizationId,
        user.teamId,
        user.name,
        user.username,
        user.email,
        passwordHash,
        user.role
    ]);

    const result = await db.query(`
        SELECT
            id, organization_id, team_id, username,
            role, status, must_change_password, password_hash
        FROM users
        WHERE LOWER(email) = LOWER($1)
    `, [user.email]);

    if (
        result.rowCount !== 1 ||
        result.rows[0].role !== user.role ||
        result.rows[0].status !== 'active' ||
        result.rows[0].organization_id !== user.organizationId ||
        result.rows[0].team_id !== user.teamId ||
        result.rows[0].username !== user.username
    ) {
        throw new Error(
            `Existing demo account '${user.email}' conflicts with the expected role or scope`
        );
    }

    if (!await verifyPassword(password, result.rows[0].password_hash)) {
        await db.query(`
            UPDATE users
            SET password_hash = $2,
                updated_at = clock_timestamp()
            WHERE id = $1
        `, [result.rows[0].id, passwordHash]);
    }

    await db.query(`
        UPDATE users
        SET must_change_password = FALSE,
            updated_at = clock_timestamp()
        WHERE id = $1
          AND must_change_password = TRUE
    `, [result.rows[0].id]);

    return result.rows[0].id;
}

async function ensureLicense(db, organizationId, superAdminId) {
    await db.query(`
        INSERT INTO organization_licenses (
            organization_id, starts_at, expires_at,
            max_users, created_by
        )
        SELECT
            $1,
            NOW() - INTERVAL '1 day',
            NOW() + INTERVAL '365 days',
            50,
            $2
        WHERE NOT EXISTS (
            SELECT 1
            FROM organization_licenses
            WHERE organization_id = $1
        )
    `, [organizationId, superAdminId]);

    const result = await db.query(`
        SELECT id, is_suspended, starts_at <= NOW() AS started,
               expires_at > NOW() AS unexpired
        FROM organization_licenses
        WHERE organization_id = $1
    `, [organizationId]);

    if (
        result.rowCount !== 1 ||
        result.rows[0].is_suspended ||
        !result.rows[0].started ||
        !result.rows[0].unexpired
    ) {
        throw new Error(
            'Existing demo organization license is not active'
        );
    }
}

async function ensureSlaPolicies(db, organizationId) {
    const policies = [
        ['low', 480, 2880],
        ['medium', 240, 1440],
        ['high', 120, 480],
        ['critical', 30, 240]
    ];

    for (const [priority, responseMinutes, resolutionMinutes] of policies) {
        await db.query(`
            INSERT INTO sla_policies (
                organization_id, priority,
                first_response_minutes, resolution_minutes,
                warning_percentage, pause_on_waiting_client,
                is_active
            )
            SELECT
                $1::UUID,
                $2::VARCHAR(20),
                $3::INTEGER,
                $4::INTEGER,
                80, TRUE, TRUE
            WHERE NOT EXISTS (
                SELECT 1
                FROM sla_policies
                WHERE organization_id = $1
                  AND priority = $2
            )
        `, [
            organizationId,
            priority,
            responseMinutes,
            resolutionMinutes
        ]);
    }
}

async function ensureTickets(db, ids, accounts, organizations, teams) {
    const tickets = [
        {
            id: ids.alphaNew,
            organizationId: organizations.alpha,
            teamId: null,
            createdBy: accounts.clientAlpha,
            assignedTo: null,
            assignedBy: null,
            subject: 'VPN disconnects during remote sessions',
            description: 'The VPN drops every 15 minutes when a remote support session starts.',
            category: 'Network',
            priority: 'high',
            impact: 'high',
            status: 'new',
            age: '5 hours',
            dueResponse: '4 hours',
            dueResolution: '16 hours'
        },
        {
            id: ids.alphaAssigned,
            organizationId: organizations.alpha,
            teamId: teams.alpha,
            createdBy: accounts.clientAlpha,
            assignedTo: accounts.memberAlpha,
            assignedBy: accounts.leadAlpha,
            subject: 'New employee cannot access shared drive',
            description: 'A new account has no access to the finance shared drive.',
            category: 'Access',
            priority: 'medium',
            impact: 'medium',
            status: 'in_progress',
            age: '2 days',
            dueResponse: '4 hours',
            dueResolution: '20 hours',
            firstResponse: '2 hours'
        },
        {
            id: ids.alphaWaiting,
            organizationId: organizations.alpha,
            teamId: teams.alpha,
            createdBy: accounts.clientAlpha,
            assignedTo: accounts.leadAlpha,
            assignedBy: accounts.leadAlpha,
            subject: 'Production report export fails',
            description: 'CSV export times out for reports containing more than 10,000 rows.',
            category: 'Application',
            priority: 'critical',
            impact: 'high',
            status: 'waiting_client',
            age: '1 day',
            dueResponse: '30 minutes',
            dueResolution: '4 hours',
            firstResponse: '20 minutes'
        },
        {
            id: ids.alphaResolving,
            organizationId: organizations.alpha,
            teamId: teams.alpha,
            createdBy: accounts.clientAlpha,
            assignedTo: accounts.memberAlpha,
            assignedBy: accounts.leadAlpha,
            subject: 'Printer queue remains paused after restart',
            description: 'The accounting printer queue returns to paused after every restart.',
            category: 'Hardware',
            priority: 'low',
            impact: 'low',
            status: 'resolving',
            age: '3 days',
            dueResponse: '8 hours',
            dueResolution: '48 hours',
            firstResponse: '1 hour'
        },
        {
            id: ids.alphaResolved,
            organizationId: organizations.alpha,
            teamId: teams.alpha,
            createdBy: accounts.clientAlpha,
            assignedTo: accounts.memberAlpha,
            assignedBy: accounts.leadAlpha,
            subject: 'Email notifications arrive after long delay',
            description: 'Notification emails were delayed by an SMTP relay queue issue.',
            category: 'Email',
            priority: 'high',
            impact: 'medium',
            status: 'resolved',
            age: '5 days',
            dueResponse: '2 hours',
            dueResolution: '8 hours',
            firstResponse: '45 minutes',
            resolved: '4 hours',
            resolution: 'Cleared the SMTP relay queue and added monitoring for delivery latency.',
            reviewStatus: 'pending_review'
        },
        {
            id: ids.alphaClosed,
            organizationId: organizations.alpha,
            teamId: teams.alpha,
            createdBy: accounts.clientAlpha,
            assignedTo: accounts.leadAlpha,
            assignedBy: accounts.leadAlpha,
            subject: 'Laptop docking station has intermittent power',
            description: 'The docking station loses power when the laptop is moved.',
            category: 'Hardware',
            priority: 'medium',
            impact: 'medium',
            status: 'closed',
            age: '10 days',
            dueResponse: '4 hours',
            dueResolution: '24 hours',
            firstResponse: '1 hour',
            resolved: '1 day',
            closed: '2 days',
            resolution: 'Replaced the docking station and confirmed stable power delivery.',
            reviewStatus: 'approved',
            reviewedBy: accounts.leadAlpha
        },
        {
            id: ids.alphaReopened,
            organizationId: organizations.alpha,
            teamId: teams.beta,
            createdBy: accounts.clientBeta,
            assignedTo: accounts.memberBeta,
            assignedBy: accounts.leadBeta,
            subject: 'Finance dashboard export is missing a column',
            description: 'The reopened export omits the cost-center column.',
            category: 'Application',
            priority: 'high',
            impact: 'medium',
            status: 'reopened',
            age: '6 days',
            dueResponse: '2 hours',
            dueResolution: '8 hours',
            firstResponse: '40 minutes',
            resolved: '2 days',
            resolution: 'Updated the report template and restored the missing column.',
            reopenCount: 1
        },
        {
            id: ids.gammaNew,
            organizationId: organizations.gamma,
            teamId: null,
            createdBy: accounts.clientGamma,
            assignedTo: null,
            assignedBy: null,
            subject: 'Office Wi-Fi drops in the east wing',
            description: 'Wireless clients lose connectivity near the east-wing meeting rooms.',
            category: 'Network',
            priority: 'critical',
            impact: 'high',
            status: 'new',
            age: '3 hours',
            dueResponse: '30 minutes',
            dueResolution: '4 hours'
        },
        {
            id: ids.gammaClosed,
            organizationId: organizations.gamma,
            teamId: teams.gamma,
            createdBy: accounts.clientGamma,
            assignedTo: accounts.memberGamma,
            assignedBy: accounts.leadGamma,
            subject: 'Password reset link expired immediately',
            description: 'The initial reset link was rejected before it could be used.',
            category: 'Account',
            priority: 'medium',
            impact: 'medium',
            status: 'closed',
            age: '8 days',
            dueResponse: '4 hours',
            dueResolution: '24 hours',
            firstResponse: '30 minutes',
            resolved: '6 hours',
            closed: '1 day',
            resolution: 'Corrected the reset-link clock skew and verified a new reset flow.',
            reviewStatus: 'approved',
            reviewedBy: accounts.leadGamma
        }
    ];

    for (const ticket of tickets) {
        await db.query(`
            INSERT INTO tickets (
                id, organization_id, team_id, created_by,
                assigned_to, assigned_by, assigned_at,
                subject, description, category, priority, impact,
                status, resolution, first_response_at,
                resolved_at, closed_at, reopen_count,
                sla_policy_id, first_response_due_at,
                resolution_due_at, sla_first_response_minutes,
                sla_resolution_minutes, sla_warning_percentage,
                sla_pause_on_waiting_client, review_status,
                resolved_by, reviewed_by, reviewed_at,
                created_at, updated_at
            )
            SELECT
                $1::UUID,
                $2::UUID,
                $3::UUID,
                $4::UUID,
                $5::UUID,
                $6::UUID,
                CASE WHEN $5 IS NULL THEN NULL ELSE NOW() - ($7::TEXT)::INTERVAL END,
                $8::VARCHAR(250),
                $9::TEXT,
                $10::VARCHAR(100),
                $11::VARCHAR(20),
                $12::VARCHAR(20),
                $13::VARCHAR(30),
                $14::TEXT,
                CASE WHEN $15::TEXT IS NULL THEN NULL ELSE NOW() - ($15::TEXT)::INTERVAL END,
                CASE WHEN $16::TEXT IS NULL THEN NULL ELSE NOW() - ($16::TEXT)::INTERVAL END,
                CASE WHEN $17::TEXT IS NULL THEN NULL ELSE NOW() - ($17::TEXT)::INTERVAL END,
                $18::INTEGER,
                (SELECT id FROM sla_policies
                 WHERE organization_id = $2 AND priority = $11::VARCHAR(20) AND is_active),
                NOW() - ($7::TEXT)::INTERVAL + ($19::TEXT)::INTERVAL,
                NOW() - ($7::TEXT)::INTERVAL + ($20::TEXT)::INTERVAL,
                (SELECT first_response_minutes FROM sla_policies
                 WHERE organization_id = $2 AND priority = $11::VARCHAR(20) AND is_active),
                (SELECT resolution_minutes FROM sla_policies
                 WHERE organization_id = $2 AND priority = $11::VARCHAR(20) AND is_active),
                80, TRUE, $21::VARCHAR(30), $22::UUID, $23::UUID,
                CASE WHEN $24::TEXT IS NULL THEN NULL ELSE NOW() - ($24::TEXT)::INTERVAL END,
                NOW() - ($7::TEXT)::INTERVAL,
                NOW() - ($7::TEXT)::INTERVAL
            WHERE NOT EXISTS (
                SELECT 1
                FROM tickets
                WHERE id = $1
            )
        `, [
            ticket.id,
            ticket.organizationId,
            ticket.teamId,
            ticket.createdBy,
            ticket.assignedTo,
            ticket.assignedBy,
            ticket.age,
            ticket.subject,
            ticket.description,
            ticket.category,
            ticket.priority,
            ticket.impact,
            ticket.status,
            ticket.resolution || null,
            ticket.firstResponse || null,
            ticket.resolved || null,
            ticket.closed || null,
            ticket.reopenCount || 0,
            ticket.dueResponse,
            ticket.dueResolution,
            ticket.reviewStatus || null,
            ticket.resolved && ticket.assignedTo
                ? ticket.assignedTo
                : null,
            ticket.reviewedBy || null,
            ticket.closed || null
        ]);
    }
}

async function ensureTicketContent(db, ids, accounts) {
    const messages = [
        [ids.alphaNew, accounts.clientAlpha, 'public', 'The VPN drops during remote support sessions.'],
        [ids.alphaAssigned, accounts.clientAlpha, 'public', 'The shared drive is required for today’s finance work.'],
        [ids.alphaAssigned, accounts.memberAlpha, 'public', 'I am checking the account group memberships now.'],
        [ids.alphaAssigned, accounts.memberAlpha, 'internal', 'Verified the account; the finance group sync is delayed.'],
        [ids.alphaWaiting, accounts.clientAlpha, 'public', 'The export should include the current fiscal period.'],
        [ids.alphaWaiting, accounts.leadAlpha, 'public', 'Please send a sample report and the exact timeout message.'],
        [ids.alphaResolving, accounts.memberAlpha, 'public', 'The queue configuration has been corrected; final testing remains.'],
        [ids.alphaResolving, accounts.leadAlpha, 'internal', 'Confirm the print test before submitting for completion.'],
        [ids.alphaResolved, accounts.memberAlpha, 'public', 'The SMTP relay queue is clear and delivery latency is normal.'],
        [ids.alphaResolved, accounts.leadAlpha, 'internal', 'Resolution ready for review.'],
        [ids.alphaClosed, accounts.leadAlpha, 'public', 'Replacement hardware is installed and stable.'],
        [ids.alphaReopened, accounts.clientBeta, 'public', 'The cost-center column is still missing from the export.'],
        [ids.alphaReopened, accounts.memberBeta, 'public', 'I have reproduced the issue and am updating the report query.'],
        [ids.gammaNew, accounts.clientGamma, 'public', 'The east-wing meeting rooms have intermittent wireless access.'],
        [ids.gammaClosed, accounts.memberGamma, 'public', 'The reset-link clock skew is corrected and verified.']
    ];

    for (let index = 0; index < messages.length; index++) {
        const [ticketId, authorId, visibility, message] = messages[index];
        await db.query(`
            INSERT INTO ticket_messages (
                id, organization_id, ticket_id, author_id,
                message, visibility, created_at
            )
            SELECT
                $1,
                tickets.organization_id,
                tickets.id,
                $3,
                $4,
                $5,
                NOW() - (($6::INTEGER) * INTERVAL '1 hour')
            FROM tickets
            WHERE tickets.id = $2
              AND NOT EXISTS (
                  SELECT 1
                  FROM ticket_messages
                  WHERE id = $1
              )
        `, [
            `50000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
            ticketId,
            authorId,
            message,
            visibility,
            messages.length - index
        ]);
    }

    const history = [
        [ids.alphaNew, accounts.clientAlpha, 'ticket_created', null, '{"status":"new"}'],
        [ids.alphaAssigned, accounts.clientAlpha, 'ticket_created', null, '{"status":"new"}'],
        [ids.alphaAssigned, accounts.leadAlpha, 'ticket_assigned', '{"status":"new"}', '{"status":"assigned","assigned_to":"member.alpha"}'],
        [ids.alphaAssigned, accounts.memberAlpha, 'ticket_status_changed', '{"status":"assigned"}', '{"status":"in_progress"}'],
        [ids.alphaWaiting, accounts.clientAlpha, 'ticket_created', null, '{"status":"new"}'],
        [ids.alphaWaiting, accounts.leadAlpha, 'ticket_assigned', '{"status":"new"}', '{"status":"assigned"}'],
        [ids.alphaWaiting, accounts.leadAlpha, 'ticket_status_changed', '{"status":"assigned"}', '{"status":"waiting_client"}'],
        [ids.alphaResolving, accounts.memberAlpha, 'ticket_status_changed', '{"status":"in_progress"}', '{"status":"resolving"}'],
        [ids.alphaResolved, accounts.memberAlpha, 'ticket_status_changed', '{"status":"resolving"}', '{"status":"resolved"}'],
        [ids.alphaResolved, accounts.leadAlpha, 'ticket_review_requested', '{"review_status":null}', '{"review_status":"pending_review"}'],
        [ids.alphaClosed, accounts.leadAlpha, 'ticket_status_changed', '{"status":"resolving"}', '{"status":"resolved"}'],
        [ids.alphaClosed, accounts.leadAlpha, 'ticket_review_approved', '{"review_status":"pending_review"}', '{"review_status":"approved"}'],
        [ids.alphaClosed, accounts.leadAlpha, 'ticket_closed', '{"status":"resolved"}', '{"status":"closed"}'],
        [ids.alphaReopened, accounts.memberBeta, 'ticket_status_changed', '{"status":"resolved"}', '{"status":"reopened"}'],
        [ids.gammaNew, accounts.clientGamma, 'ticket_created', null, '{"status":"new"}'],
        [ids.gammaClosed, accounts.memberGamma, 'ticket_status_changed', '{"status":"resolving"}', '{"status":"resolved"}'],
        [ids.gammaClosed, accounts.leadGamma, 'ticket_closed', '{"status":"resolved"}', '{"status":"closed"}']
    ];

    for (let index = 0; index < history.length; index++) {
        const [
            ticketId,
            performedBy,
            action,
            previousValues,
            newValues
        ] = history[index];

        await db.query(`
            INSERT INTO ticket_history (
                id, organization_id, ticket_id, performed_by,
                action, previous_values, new_values, created_at
            )
            SELECT
                $1,
                tickets.organization_id,
                tickets.id,
                $3,
                $4,
                $5::JSONB,
                $6::JSONB,
                NOW() - (($7::INTEGER) * INTERVAL '1 hour')
            FROM tickets
            WHERE tickets.id = $2
              AND NOT EXISTS (
                  SELECT 1
                  FROM ticket_history
                  WHERE id = $1
              )
        `, [
            `60000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
            ticketId,
            performedBy,
            action,
            previousValues,
            newValues,
            history.length - index
        ]);
    }
}

async function ensureNotifications(db, ids, accounts) {
    const notifications = [
        [accounts.leadAlpha, ids.alphaNew, 'ticket_created', 'New high-priority ticket', 'VPN disconnects during remote sessions.'],
        [accounts.clientAlpha, ids.alphaAssigned, 'ticket_assigned', 'Ticket assigned', 'Your shared-drive access ticket is in progress.'],
        [accounts.memberAlpha, ids.alphaAssigned, 'ticket_assigned', 'Ticket assigned to you', 'Review the finance shared-drive access request.'],
        [accounts.memberAlpha, ids.alphaAssigned, 'ticket_internal_note', 'Internal note added', 'The finance group sync is delayed.'],
        [accounts.leadAlpha, ids.alphaWaiting, 'ticket_updated', 'Client response required', 'The report export ticket is waiting for a sample report.'],
        [accounts.memberAlpha, ids.alphaResolving, 'ticket_internal_note', 'Review requested', 'Confirm the printer test before completion.'],
        [accounts.leadAlpha, ids.alphaResolved, 'ticket_resolved', 'Resolution ready for review', 'Email delivery is restored and ready for approval.'],
        [accounts.clientAlpha, ids.alphaClosed, 'ticket_closed', 'Ticket closed', 'Your docking station ticket is complete.'],
        [accounts.memberBeta, ids.alphaReopened, 'ticket_reopened', 'Ticket reopened', 'The export report requires another investigation.'],
        [accounts.leadGamma, ids.gammaNew, 'ticket_created', 'New critical ticket', 'East-wing wireless connectivity is disrupted.'],
        [accounts.clientGamma, ids.gammaClosed, 'ticket_closed', 'Ticket closed', 'Your password reset issue is resolved.']
    ];

    for (let index = 0; index < notifications.length; index++) {
        const [
            userId,
            ticketId,
            notificationType,
            title,
            message
        ] = notifications[index];
        const deduplicationKey =
            `demo:${ticketId}:${notificationType}:${index}`;

        await db.query(`
            INSERT INTO notifications (
                id, organization_id, user_id, ticket_id,
                notification_type, title, message,
                deduplication_key, is_read, read_at,
                created_at
            )
            SELECT
                $1,
                tickets.organization_id,
                $3,
                tickets.id,
                $4,
                $5,
                $6,
                $7,
                $8,
                CASE WHEN $8 THEN NOW() - INTERVAL '1 hour' ELSE NULL END,
                NOW() - (($9::INTEGER) * INTERVAL '1 hour')
            FROM tickets
            WHERE tickets.id = $2
              AND NOT EXISTS (
                  SELECT 1
                  FROM notifications
                  WHERE user_id = $3
                    AND deduplication_key = $7
              )
        `, [
            `70000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
            ticketId,
            userId,
            notificationType,
            title,
            message,
            deduplicationKey,
            index % 3 === 0,
            notifications.length - index
        ]);
    }
}

async function verifyDemoData(db) {
    const result = await db.query(`
        SELECT
            (SELECT COUNT(*) FROM organizations
             WHERE code IN ('DEMO-NSK', 'DEMO-PARTNER')) AS organizations,
            (SELECT COUNT(*) FROM support_teams
             WHERE organization_id IN (
                 SELECT id FROM organizations
                 WHERE code IN ('DEMO-NSK', 'DEMO-PARTNER')
             )) AS teams,
            (SELECT COUNT(*) FROM users
             WHERE email = ANY($1::TEXT[])) AS users,
            (SELECT COUNT(*) FROM sla_policies
             WHERE organization_id IN (
                 SELECT id FROM organizations
                 WHERE code IN ('DEMO-NSK', 'DEMO-PARTNER')
             )) AS sla_policies,
            (SELECT COUNT(*) FROM tickets
             WHERE id = ANY($2::UUID[])) AS tickets,
            (SELECT COUNT(*) FROM ticket_messages
             WHERE ticket_id = ANY($2::UUID[])) AS messages,
            (SELECT COUNT(*) FROM ticket_history
             WHERE ticket_id = ANY($2::UUID[])) AS history,
            (SELECT COUNT(*) FROM notifications
             WHERE ticket_id = ANY($2::UUID[])
               AND deduplication_key LIKE 'demo:%') AS notifications
    `, [
        USERS.map(user => user.email),
        Object.values(TICKET_IDS)
    ]);

    const counts = result.rows[0];
    const expected = {
        organizations: 2,
        teams: 3,
        users: USERS.length,
        sla_policies: 8,
        tickets: Object.values(TICKET_IDS).length,
        messages: 15,
        history: 17,
        notifications: 11
    };

    for (const [name, value] of Object.entries(expected)) {
        if (Number(counts[name]) !== value) {
            throw new Error(
                `Demo verification failed for ${name}: expected ${value}, found ${counts[name]}`
            );
        }
    }

    const statusResult = await db.query(`
        SELECT status, COUNT(*)::INTEGER AS count
        FROM tickets
        WHERE id = ANY($1::UUID[])
        GROUP BY status
        ORDER BY status
    `, [Object.values(TICKET_IDS)]);

    return {
        counts,
        statuses: statusResult.rows
    };
}

async function initializeDemo() {
    assertDemoEnvironment();

    const credentialsFile =
        process.env[DEMO_CREDENTIALS_FILE] ||
        path.join(
            process.env.LOCALAPPDATA ||
            process.env.HOME ||
            process.cwd(),
            '.niteops',
            'demo-credentials.txt'
        );

    const { passwords, existingContents } =
        await loadCredentials(credentialsFile);

    const existingDemoUsers = await pool.query(`
        SELECT email
        FROM users
        WHERE LOWER(email) = ANY($1::TEXT[])
    `, [USERS.map(user => user.email.toLowerCase())]);

    const existingEmails = new Set(
        existingDemoUsers.rows.map(row => row.email.toLowerCase())
    );

    for (const user of USERS) {
        if (
            existingEmails.has(user.email) &&
            !readStoredPasswords(existingContents).has(user.email)
        ) {
            throw new Error(
                `Cannot initialize existing demo account '${user.email}' without its locally stored password`
            );
        }
    }

    const passwordHashes = new Map();

    for (const user of USERS) {
        passwordHashes.set(
            user.email,
            await hashPassword(passwords.get(user.email))
        );
    }

    await writeCredentials(credentialsFile, passwords);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(20261210)');

        await assertMigrationState(db);

        const organizationAId = await ensureOrganization(
            db,
            ORGANIZATION_A_ID,
            'DEMO-NSK',
            'NiteOps Demo Corp',
            'ops@niteops-demo.local'
        );
        const organizationBId = await ensureOrganization(
            db,
            ORGANIZATION_B_ID,
            'DEMO-PARTNER',
            'Northwind Synthetic Services',
            'ops@northwind-demo.local'
        );

        const teamAlphaId = await ensureTeam(
            db,
            TEAM_ALPHA_ID,
            organizationAId,
            'Team Alpha',
            'Primary support engineering team'
        );
        const teamBetaId = await ensureTeam(
            db,
            TEAM_BETA_ID,
            organizationAId,
            'Team Beta',
            'Secondary isolated support team'
        );
        const teamGammaId = await ensureTeam(
            db,
            TEAM_GAMMA_ID,
            organizationBId,
            'Team Gamma',
            'Synthetic partner organization support team'
        );

        const accountIds = {};

        for (const user of USERS) {
            const resolvedOrganizationId =
                user.organizationId === ORGANIZATION_A_ID
                    ? organizationAId
                    : user.organizationId === ORGANIZATION_B_ID
                        ? organizationBId
                        : null;
            const resolvedTeamId =
                user.teamId === TEAM_ALPHA_ID
                    ? teamAlphaId
                    : user.teamId === TEAM_BETA_ID
                        ? teamBetaId
                        : user.teamId === TEAM_GAMMA_ID
                            ? teamGammaId
                            : null;
            const resolvedUser = {
                ...user,
                organizationId: resolvedOrganizationId,
                teamId: resolvedTeamId
            };

            const id = await ensureUser(
                db,
                resolvedUser,
                passwords.get(user.email),
                passwordHashes.get(user.email)
            );

            accountIds[user.username] = id;
        }

        await ensureLicense(db, organizationAId, accountIds['demo.super']);
        await ensureLicense(db, organizationBId, accountIds['demo.super']);
        await ensureSlaPolicies(db, organizationAId);
        await ensureSlaPolicies(db, organizationBId);

        const accounts = {
            leadAlpha: accountIds['lead.alpha'],
            leadBeta: accountIds['lead.beta'],
            memberAlpha: accountIds['member.alpha'],
            memberBeta: accountIds['member.beta'],
            clientAlpha: accountIds['client.alpha'],
            clientBeta: accountIds['client.beta'],
            leadGamma: accountIds['lead.gamma'],
            memberGamma: accountIds['member.gamma'],
            clientGamma: accountIds['client.gamma']
        };

        await ensureTickets(
            db,
            TICKET_IDS,
            accounts,
            {
                alpha: organizationAId,
                gamma: organizationBId
            },
            {
                alpha: teamAlphaId,
                beta: teamBetaId,
                gamma: teamGammaId
            }
        );
        await ensureTicketContent(db, TICKET_IDS, accounts);
        await ensureNotifications(db, TICKET_IDS, accounts);

        const verification = await verifyDemoData(db);

        await db.query('COMMIT');

        console.log('Demo initialization completed successfully.');
        console.log(`Credentials: ${credentialsFile}`);
        console.log(
            `Records: ${verification.counts.organizations} organizations, ` +
            `${verification.counts.teams} teams, ` +
            `${verification.counts.users} users, ` +
            `${verification.counts.tickets} tickets`
        );
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    } finally {
        db.release();
    }
}

try {
    await initializeDemo();
} catch (error) {
    console.error(
        'Demo initialization failed:',
        error.message,
        error.code ? `(code: ${error.code})` : ''
    );
    process.exitCode = 1;
} finally {
    await pool.end();
}
