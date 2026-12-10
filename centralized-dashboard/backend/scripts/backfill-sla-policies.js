import pool from '../src/config/database.js';

import {
    initializeDefaultSlaPolicies
} from '../src/services/sla-policy.service.js';

const apply = process.argv.includes('--apply');

let db;
let releaseError;

try {

    if (
        process.env.NODE_ENV !== 'development' ||
        process.env.DB_NAME !== 'niteops_v2' ||
        !['localhost', '127.0.0.1', '::1']
            .includes(process.env.DB_HOST)
    ) {
        throw new Error('Local development database required');
    }

    db = await pool.connect();

    await db.query('BEGIN');

    const organizations = await db.query(`
        SELECT id, name
        FROM organizations
        ORDER BY id
    `);

    let created = 0;

    for (const organization of organizations.rows) {

        const result = await initializeDefaultSlaPolicies(
            db,
            organization.id
        );

        created += result.createdCount;

        console.log(
            `${organization.name}: ${result.createdCount} missing policies`
        );
    }

    if (apply) {
        await db.query('COMMIT');
    } else {
        await db.query('ROLLBACK');
    }

    console.log('\n===== SLA BACKFILL SUMMARY =====');
    console.log(`Organizations: ${organizations.rowCount}`);
    console.log(`Missing policies: ${created}`);
    console.log(`Mode: ${apply ? 'APPLIED' : 'PREVIEW - ROLLED BACK'}`);

} catch (error) {

    if (db) {
        try {
            await db.query('ROLLBACK');
        } catch (rollbackError) {
            releaseError = rollbackError;
        }
    }

    console.error('BACKFILL FAILED:', error);
    process.exitCode = 1;

} finally {

    if (db) {
        db.release(releaseError);
    }

    await pool.end();
}
