
import 'dotenv/config';
import pool from '../src/config/database.js';
import { hashPassword } from '../src/utils/password.js';

async function initializeSuperAdmin() {
    const name = process.env.BOOTSTRAP_ADMIN_NAME?.trim();
    const username = process.env.BOOTSTRAP_ADMIN_USERNAME?.trim().toLowerCase();
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;

    if (!name || !username || !email || !password) {
        throw new Error('Missing Super Admin initialization details');
    }

    if (!/^[a-z0-9._-]{3,100}$/.test(username)) {
        throw new Error('Invalid username');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Invalid email address');
    }

    const passwordHash = await hashPassword(password);

    const db = await pool.connect();

    try {
        await db.query('BEGIN');

        await db.query(
            'SELECT pg_advisory_xact_lock(20261204)'
        );

        const existing = await db.query(`
            SELECT id
            FROM users
            WHERE role = 'super_admin'
            LIMIT 1
        `);

        if (existing.rowCount > 0) {
            await db.query('ROLLBACK');

            console.log('Super Admin already exists.');
            console.log('No changes were made.');
            return;
        }

        const result = await db.query(`
            INSERT INTO users (
                organization_id,
                name,
                username,
                email,
                password_hash,
                role,
                status,
                must_change_password
            )
            VALUES (
                NULL, $1, $2, $3, $4,
                'super_admin', 'active', TRUE
            )
            RETURNING id, name, username, role, status
        `, [
            name,
            username,
            email,
            passwordHash
        ]);

        const admin = result.rows[0];

        await db.query(`
            INSERT INTO audit_logs (
                actor_id,
                action,
                resource_type,
                resource_id,
                outcome
            )
            VALUES (
                $1,
                'super_admin_initialized',
                'user',
                $1,
                'success'
            )
        `, [admin.id]);

        await db.query('COMMIT');

        console.log('Super Admin created successfully.');
        console.table([admin]);

    } catch (error) {
        await db.query('ROLLBACK');
        throw error;

    } finally {
        db.release();
    }
}

try {
    await initializeSuperAdmin();
} catch (error) {
    console.error(
        'Initialization failed:',
        error.code || error.message
    );
    process.exitCode = 1;
} finally {
    await pool.end();
}
