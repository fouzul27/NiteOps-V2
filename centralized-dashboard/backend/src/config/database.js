import dotenv from 'dotenv';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

function readInteger(name, fallback, min, max) {
    const raw = process.env[name];

    if (raw === undefined) {
        return fallback;
    }

    if (!/^\d+$/.test(raw)) {
        throw new Error(`Invalid database configuration: ${name}`);
    }

    const value = Number(raw);

    if (
        !Number.isSafeInteger(value) ||
        value < min ||
        value > max
    ) {
        throw new Error(`Database configuration out of range: ${name}`);
    }

    return value;
}

const migrationMode =
    process.env.DB_MIGRATION_MODE === 'true';

const runtimeEnvPath = fileURLToPath(
    new URL('../../.env', import.meta.url)
);

if (fs.existsSync(runtimeEnvPath)) {
    const result = dotenv.config({
        path: runtimeEnvPath,
        quiet: true
    });

    if (result.error) {
        throw new Error(
            'Runtime environment loading failed'
        );
    }
}

if (migrationMode) {

    const migrationEnvPath = fileURLToPath(
        new URL('../../.env.migration', import.meta.url)
    );

    if (fs.existsSync(migrationEnvPath)) {

        const result = dotenv.config({
            path: migrationEnvPath,
            quiet: true
        });

        if (result.error) {
            throw new Error(
                'Migration environment loading failed'
            );
        }
    }

} else {

    if (
        process.env.DB_MIGRATION_USER !== undefined ||
        process.env.DB_MIGRATION_PASSWORD !== undefined
    ) {
        throw new Error(
            'Privileged credentials present in runtime environment'
        );
    }
}

const databaseUser = migrationMode
    ? process.env.DB_MIGRATION_USER
    : process.env.DB_USER;

const databasePassword = migrationMode
    ? process.env.DB_MIGRATION_PASSWORD
    : process.env.DB_PASSWORD;

if (!databaseUser || !databasePassword) {
    throw new Error('Database credentials are missing');
}

const pool = new Pool({
    host: process.env.DB_HOST,

    port: readInteger(
        'DB_PORT', 5432, 1, 65535
    ),

    database: process.env.DB_NAME,
    user: databaseUser,
    password: databasePassword,

    max: readInteger(
        'DB_POOL_MAX', 10, 1, 100
    ),

    idleTimeoutMillis: readInteger(
        'DB_IDLE_TIMEOUT_MS', 30000, 1000, 600000
    ),

    connectionTimeoutMillis: readInteger(
        'DB_CONNECTION_TIMEOUT_MS', 5000, 1000, 120000
    ),

    statement_timeout: migrationMode
        ? readInteger(
            'DB_MIGRATION_STATEMENT_TIMEOUT_MS',
            120000, 1000, 3600000
        )
        : readInteger(
            'DB_STATEMENT_TIMEOUT_MS',
            10000, 1000, 300000
        ),

    lock_timeout: readInteger(
        'DB_LOCK_TIMEOUT_MS', 5000, 100, 120000
    ),

    idle_in_transaction_session_timeout: readInteger(
        'DB_IDLE_TRANSACTION_TIMEOUT_MS',
        30000, 1000, 600000
    ),

    application_name: migrationMode
        ? 'niteops-migration'
        : 'niteops-backend',

    ssl: process.env.DB_SSL === 'true'
        ? { rejectUnauthorized: true }
        : false
});

pool.on('connect', (client) => {
    client.on('error', (error) => {
        console.error(
            'Database client error:',
            error.code || 'UNKNOWN'
        );
    });
});

pool.on('error', (error) => {
    console.error(
        'Database pool error:',
        error.code || 'UNKNOWN'
    );
});

export default pool;
