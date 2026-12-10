// Proves the opt-in append-only script does what it says, without leaving
// anything behind: it runs inside a transaction that is always rolled back.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';

// Runs only against a throwaway database that CI (or you) created for it.
if (
    !/^niteops_audit_test_[0-9a-f]{32}$/.test(process.env.DB_NAME ?? '') ||
    !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)
) {
    throw new Error('Tests restricted to a local throwaway database');
}

const sql = readFileSync(
    new URL('../database/hardening/append-only-audit.sql', import.meta.url),
    'utf8'
)
    // The script manages its own transaction; this test owns it instead.
    .replace(/^\s*BEGIN;\s*$/m, '')
    .replace(/^\s*COMMIT;\s*$/m, '');

const client = new pg.Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.AUDIT_TEST_OWNER_USER,
    password: process.env.AUDIT_TEST_OWNER_PASSWORD
});

await client.connect();

let passed = 0;
const pass = name => console.log(`PASS ${++passed}: ${name}`);

const can = async (table, privilege) => (await client.query(
    `SELECT has_table_privilege('niteops_runtime', $1, $2) AS allowed`,
    [table, privilege]
)).rows[0].allowed;

const tables = ['audit_logs', 'ticket_history', 'license_history', 'sla_events'];

try {
    await client.query('BEGIN');
    await client.query(sql);

    for (const table of tables) {
        assert.equal(await can(table, 'INSERT'), true, `${table} INSERT`);
        assert.equal(await can(table, 'SELECT'), true, `${table} SELECT`);
        assert.equal(await can(table, 'UPDATE'), false, `${table} UPDATE`);
        assert.equal(await can(table, 'DELETE'), false, `${table} DELETE`);
        assert.equal(await can(table, 'TRUNCATE'), false, `${table} TRUNCATE`);
    }
    pass('Runtime role can add and read audit rows but not change or erase them');

    // Running it again changes nothing and does not fail.
    await client.query(sql);
    assert.equal(await can('audit_logs', 'DELETE'), false);
    pass('The script is safe to run twice');

    // The application's working tables are untouched.
    for (const table of ['tickets', 'sessions', 'notifications']) {
        assert.equal(await can(table, 'UPDATE'), true, `${table} UPDATE`);
    }
    pass('Ordinary tables keep their write access');

    console.log(`APPEND-ONLY AUDIT: ${passed} PASSED`);
} finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
}
