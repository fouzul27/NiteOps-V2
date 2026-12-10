import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
    rollbackTransaction
} from '../src/utils/database-transaction.js';

process.env.DB_MIGRATION_MODE = 'true';

const { default: pool } =
    await import('../src/config/database.js');

const directory = path.dirname(
    fileURLToPath(import.meta.url)
);

const migrationsDirectory =
    path.join(directory, 'migrations');

const MIGRATION_LOCK_ID = 20261203;

async function loadMigrations() {

    const files = (
        await fs.readdir(migrationsDirectory)
    ).filter(file => /\.sql$/i.test(file)).sort();

    if (files.length === 0) {
        throw new Error('No migration files found');
    }

    const migrations = [];

    for (let index = 0; index < files.length; index++) {

        const filename = files[index];

        const match =
            /^(\d{3})_[a-z0-9_]+\.sql$/.exec(filename);

        if (!match || Number(match[1]) !== index + 1) {
            throw new Error(
                'Invalid migration sequence: ' + filename
            );
        }

        const sql = (
            await fs.readFile(
                path.join(migrationsDirectory, filename),
                'utf8'
            )
        ).replace(/^\uFEFF/, '');

        if (!sql.trim()) {
            throw new Error(
                'Empty migration: ' + filename
            );
        }

        migrations.push({
            filename,
            sql,
            checksum: crypto
                .createHash('sha256')
                .update(sql)
                .digest('hex')
        });
    }

    return migrations;
}

async function migrate() {

    const migrations = await loadMigrations();

    const client = await pool.connect();

    let locked = false;
    let failure;
    let releaseError;

    try {

        await client.query(
            'SELECT pg_advisory_lock($1::bigint)',
            [MIGRATION_LOCK_ID]
        );

        locked = true;

        await client.query(`
            CREATE TABLE IF NOT EXISTS public.schema_migrations (
                id BIGSERIAL PRIMARY KEY,
                filename VARCHAR(255) NOT NULL UNIQUE,
                checksum VARCHAR(64) NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        `);

        const applied = await client.query(`
            SELECT filename, checksum
            FROM public.schema_migrations
            ORDER BY id
        `);

        if (applied.rowCount > migrations.length) {
            throw new Error(
                'Applied migration files are missing'
            );
        }

        for (let index = 0; index < applied.rowCount; index++) {

            const recorded = applied.rows[index];
            const expected = migrations[index];

            if (recorded.filename !== expected.filename) {
                throw new Error(
                    'Migration history mismatch: ' +
                    recorded.filename
                );
            }

            if (recorded.checksum !== expected.checksum) {
                throw new Error(
                    'Applied migration has been modified: ' +
                    recorded.filename
                );
            }
        }

        console.log(
            'Migration preflight verified: ' +
            applied.rowCount + '/' + migrations.length
        );

        for (let index = 0; index < migrations.length; index++) {

            const migration = migrations[index];

            if (index < applied.rowCount) {
                console.log('Skipped: ' + migration.filename);
                continue;
            }

            console.log('Applying: ' + migration.filename);

            try {

                await client.query('BEGIN');

                await client.query(migration.sql);

                await client.query(
                    'INSERT INTO public.schema_migrations ' +
                    '(filename, checksum) VALUES ($1, $2)',
                    [migration.filename, migration.checksum]
                );

                await client.query('COMMIT');

                console.log(
                    'Completed: ' + migration.filename
                );

            } catch (error) {

                const rollback =
                    await rollbackTransaction(client, error);

                releaseError = rollback.releaseError;

                throw rollback.error;
            }
        }

    } catch (error) {

        failure = error;

    } finally {

        if (locked && !releaseError) {

            try {

                const result = await client.query(
                    'SELECT pg_advisory_unlock($1::bigint) AS released',
                    [MIGRATION_LOCK_ID]
                );

                if (!result.rows[0].released) {
                    // This throw is caught by the catch block just below, which
                    // records it in `failure`; it cannot mask an earlier error.
                    // eslint-disable-next-line no-unsafe-finally
                    throw new Error(
                        'Migration advisory lock release failed'
                    );
                }

            } catch (error) {

                releaseError = error;

                failure = failure
                    ? new AggregateError(
                        [failure, error],
                        'Migration and lock cleanup failed'
                    )
                    : error;
            }
        }

        client.release(releaseError);
    }

    if (failure) {
        throw failure;
    }

    console.log('All migrations completed successfully.');
}

try {

    await migrate();

} catch (error) {

    console.error(
        'Migration failed:',
        error.message
    );

    if (error instanceof AggregateError) {
        for (const cause of error.errors) {
            console.error(
                'Migration error:',
                cause.code || cause.name
            );
        }
    }

    process.exitCode = 1;

} finally {

    await pool.end();
}
