#!/usr/bin/env node
// Runs the complete backend integration suite against a dedicated,
// ephemeral local PostgreSQL cluster and isolated test databases.
// Never touches niteops_v2, demo databases, port 5432, or port 55440.

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repeatMode = process.argv.includes('--repeat');

const requestedPort = Number(process.env.TEST_PG_PORT || 55445);
if (!Number.isInteger(requestedPort) || requestedPort < 1024 || requestedPort > 65535 || requestedPort === 5432 || requestedPort === 55440) {
    throw new Error(`Invalid TEST_PG_PORT (${requestedPort}); must not use 5432 or 55440`);
}

function resolvePgBin() {
    if (process.env.PG_BIN && fs.existsSync(path.join(process.env.PG_BIN, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl'))) {
        return process.env.PG_BIN;
    }

    if (process.platform === 'win32') {
        const winDefault = 'C:\\Program Files\\PostgreSQL\\18\\bin';
        if (fs.existsSync(path.join(winDefault, 'pg_ctl.exe'))) {
            return winDefault;
        }
    }

    return '';
}

const pgBin = resolvePgBin();
const pgTool = (name) => {
    const ext = process.platform === 'win32' ? '.exe' : '';
    return pgBin ? path.join(pgBin, `${name}${ext}`) : name;
};

function runSync(command, args, env) {
    execFileSync(command, args, {
        cwd: root,
        env,
        stdio: 'inherit'
    });
}

function runStreaming(command, args, env) {
    return new Promise((resolve) => {
        const child = spawn(command, args, {
            cwd: root,
            env,
            stdio: 'inherit'
        });

        child.on('error', (err) => {
            console.error(`Failed to start ${command}: ${err.message}`);
            resolve(1);
        });

        child.on('close', (code) => resolve(code ?? 1));
    });
}

const clusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'niteops-isolated-pg-'));
const dataDir = path.join(clusterDir, 'data');
const logFile = path.join(clusterDir, 'postgres.log');
const pwFile = path.join(clusterDir, 'mig-pw.tmp');

const migUser = 'niteops_migrator';
const runUser = 'niteops_runtime';
const migPass = randomBytes(18).toString('hex');
const runPass = randomBytes(18).toString('hex');
const jwtSecret = randomBytes(48).toString('hex');
const mfaKey = randomBytes(32).toString('hex');

const mainDb = `niteops_integration_test_${randomBytes(16).toString('hex')}`;
const clientPermDb = `niteops_client_permission_test_${randomBytes(16).toString('hex')}`;
const auditDb = `niteops_audit_test_${randomBytes(16).toString('hex')}`;
const teamsDb = `niteops_teams_test_${randomBytes(16).toString('hex')}`;

let pgStarted = false;
let exitCode = 0;

try {
    fs.writeFileSync(pwFile, `${migPass}\n`, 'ascii');
    runSync(
        pgTool('initdb'),
        ['-D', dataDir, '-U', migUser, '--auth=scram-sha-256', `--pwfile=${pwFile}`, '-E', 'UTF8'],
        process.env
    );
    fs.rmSync(pwFile, { force: true });

    execFileSync(
        pgTool('pg_ctl'),
        ['-D', dataDir, '-l', logFile, '-o', `-p ${requestedPort} -h 127.0.0.1`, 'start'],
        {
            cwd: root,
            env: process.env,
            stdio: 'ignore'
        }
    );
    pgStarted = true;

    const psqlEnv = { ...process.env, PGPASSWORD: migPass };
    runSync(
        pgTool('psql'),
        [
            '-h', '127.0.0.1',
            '-p', String(requestedPort),
            '-U', migUser,
            '-d', 'postgres',
            '-v', 'ON_ERROR_STOP=1',
            '-c', `CREATE ROLE ${runUser} LOGIN PASSWORD '${runPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE;`
        ],
        psqlEnv
    );

    for (const dbName of [mainDb, clientPermDb, auditDb, teamsDb]) {
        runSync(
            pgTool('psql'),
            [
                '-h', '127.0.0.1',
                '-p', String(requestedPort),
                '-U', migUser,
                '-d', 'postgres',
                '-v', 'ON_ERROR_STOP=1',
                '-c', `CREATE DATABASE "${dbName}" OWNER ${migUser};`,
                '-c', `GRANT CONNECT ON DATABASE "${dbName}" TO ${runUser};`
            ],
            psqlEnv
        );

        const migEnv = {
            ...process.env,
            NODE_ENV: 'test',
            DB_HOST: '127.0.0.1',
            DB_PORT: String(requestedPort),
            DB_NAME: dbName,
            DB_SSL: 'false',
            DB_MIGRATION_MODE: 'true',
            DB_MIGRATION_USER: migUser,
            DB_MIGRATION_PASSWORD: migPass
        };
        delete migEnv.DB_USER;
        delete migEnv.DB_PASSWORD;
        runSync(process.execPath, ['database/migrate.js'], migEnv);
    }

    const runtimeBaseEnv = { ...process.env };
    delete runtimeBaseEnv.DB_MIGRATION_MODE;
    delete runtimeBaseEnv.DB_MIGRATION_USER;
    delete runtimeBaseEnv.DB_MIGRATION_PASSWORD;
    delete runtimeBaseEnv.PGPASSWORD;

    const runtimeEnv = (dbName, nodeEnv = 'test') => ({
        ...runtimeBaseEnv,
        NODE_ENV: nodeEnv,
        DB_HOST: '127.0.0.1',
        DB_PORT: String(requestedPort),
        DB_NAME: dbName,
        DB_USER: runUser,
        DB_PASSWORD: runPass,
        DB_SSL: 'false',
        JWT_SECRET: jwtSecret,
        MFA_ENCRYPTION_KEY: mfaKey,
        FRONTEND_ORIGIN: 'http://localhost:3030',
        ATTACHMENT_STORAGE_DRIVER: 'local',
        ATTACHMENT_SCAN_DRIVER: 'disabled'
    });

    const adminInitEnv = {
        ...runtimeEnv(mainDb, 'development'),
        BOOTSTRAP_ADMIN_NAME: 'Isolated Test Admin',
        BOOTSTRAP_ADMIN_USERNAME: 'isolatedadmin',
        BOOTSTRAP_ADMIN_EMAIL: 'isolated.admin@example.invalid',
        BOOTSTRAP_ADMIN_PASSWORD: `Admin-${randomBytes(8).toString('hex')}!1`
    };
    runSync(process.execPath, ['scripts/create-super-admin.js'], adminInitEnv);
    runSync(
        pgTool('psql'),
        [
            '-h', '127.0.0.1',
            '-p', String(requestedPort),
            '-U', migUser,
            '-d', mainDb,
            '-v', 'ON_ERROR_STOP=1',
            '-c', "UPDATE users SET must_change_password = FALSE WHERE username = 'isolatedadmin';"
        ],
        psqlEnv
    );

    const passes = repeatMode ? 2 : 1;
    for (let passIndex = 1; passIndex <= passes; passIndex++) {
        console.log(`\n======== ISOLATED INTEGRATION PASS ${passIndex}/${passes} ========`);
        const code = await runStreaming(process.execPath, ['scripts/run-tests.js'], runtimeEnv(mainDb, 'test'));
        if (code !== 0) {
            exitCode = code;
        }
    }

    console.log('\n======== ISOLATED CLIENT PERMISSION TEST ========');
    const clientPermCode = await runStreaming(
        process.execPath,
        ['tests/user-client-creation-permissions.integration.js'],
        runtimeEnv(clientPermDb, 'test')
    );
    if (clientPermCode !== 0) {
        exitCode = clientPermCode;
    }

    console.log('\n======== ISOLATED APPEND-ONLY AUDIT TEST ========');
    const auditCode = await runStreaming(
        process.execPath,
        ['tests/append-only-audit-integration.js'],
        {
            ...runtimeEnv(auditDb, 'test'),
            AUDIT_TEST_OWNER_USER: migUser,
            AUDIT_TEST_OWNER_PASSWORD: migPass
        }
    );
    if (auditCode !== 0) {
        exitCode = auditCode;
    }

    console.log('\n======== ISOLATED SUPPORT TEAMS TEST ========');
    const teamsCode = await runStreaming(
        process.execPath,
        ['tests/support-teams-integration.js'],
        runtimeEnv(teamsDb, 'test')
    );
    if (teamsCode !== 0) {
        exitCode = teamsCode;
    }
} finally {
    if (pgStarted) {
        try {
            runSync(pgTool('pg_ctl'), ['-D', dataDir, 'stop', '-m', 'fast'], process.env);
        } catch (err) {
            console.error(`Failed to stop temporary PostgreSQL cluster: ${err.message}`);
        }
    }

    try {
        fs.rmSync(clusterDir, { recursive: true, force: true });
    } catch (err) {
        console.error(`Failed to remove temporary PostgreSQL directory ${clusterDir}: ${err.message}`);
    }
}

process.exit(exitCode);
