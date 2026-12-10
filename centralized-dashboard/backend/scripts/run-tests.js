#!/usr/bin/env node
// Runs every `test:*` script from package.json, one after another.
//
//   npm test                     run everything
//   npm test -- --list           show what would run, without running it
//   npm test -- --only ticket    run only scripts whose name contains "ticket"
//
// All tests keep running after a failure so one run reports every problem;
// the process exits non-zero if any script failed. These are integration
// tests: they need the PostgreSQL setup described in the README (migrated
// schema, runtime role, NODE_ENV=development).

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

// This test refuses to run against the shared development database: it needs
// NODE_ENV=test and a throwaway local database named
// niteops_client_permission_test_<32 hex chars>. CI creates one and runs it in
// its own step (see "Run isolated client-permission test" in
// .github/workflows/ci.yml, which is also the recipe for doing it locally).
const ISOLATED = new Set(['test:user:client-permissions']);

const inCi = process.env.GITHUB_ACTIONS === 'true';

function parseArgs(argv) {
    const options = { list: false, only: '' };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];

        if (arg === '--list') {
            options.list = true;
        } else if (arg === '--only') {
            options.only = argv[++i] ?? '';
        } else if (arg.startsWith('--only=')) {
            options.only = arg.slice('--only='.length);
        } else {
            console.error(`Unknown option: ${arg}`);
            console.error('Usage: npm test -- [--list] [--only <text>]');
            process.exit(2);
        }
    }

    return options;
}

// Run npm the same way on every platform. Under `npm test`, npm_execpath is
// npm's own JavaScript entry point, which avoids needing a shell on Windows.
function npmCommand(script) {
    const execPath = process.env.npm_execpath;

    if (execPath && /\.c?js$/.test(execPath)) {
        return {
            command: process.execPath,
            args: [execPath, 'run', '-s', script],
            shell: false
        };
    }

    return {
        command: 'npm',
        args: ['run', '-s', script],
        shell: process.platform === 'win32'
    };
}

function runScript(script) {
    return new Promise(resolve => {
        const { command, args, shell } = npmCommand(script);
        const started = Date.now();

        if (inCi) console.log(`::group::${script}`);
        else console.log(`\n▶ ${script}`);

        const child = spawn(command, args, {
            cwd: root,
            stdio: 'inherit',
            shell
        });

        const finish = code => {
            const ms = Date.now() - started;
            if (inCi) {
                if (code !== 0) console.log(`::error::${script} failed`);
                console.log('::endgroup::');
            }
            resolve({ script, code, ms });
        };

        child.on('error', error => {
            console.error(`Could not start ${script}: ${error.message}`);
            finish(1);
        });

        child.on('close', code => finish(code ?? 1));
    });
}

const options = parseArgs(process.argv.slice(2));

const scripts = Object.keys(pkg.scripts)
    .filter(name => name.startsWith('test:') && !ISOLATED.has(name))
    .filter(name => name.includes(options.only));

if (scripts.length === 0) {
    // A typo in --only must not look like a pass.
    console.error(
        options.only
            ? `No test scripts match "${options.only}".`
            : 'No test scripts found in package.json.'
    );
    process.exit(1);
}

if (options.list) {
    console.log(scripts.join('\n'));
    console.log(`\n${scripts.length} test script(s).`);

    if (!options.only) {
        console.log(`Not included (need their own database): ${[...ISOLATED].join(', ')}`);
    }

    process.exit(0);
}

const results = [];

for (const script of scripts) {
    results.push(await runScript(script));
}

const failed = results.filter(result => result.code !== 0);
const seconds = results.reduce((sum, result) => sum + result.ms, 0) / 1000;

console.log('\n──────── Test summary ────────');
console.log(`${results.length - failed.length} passed, ${failed.length} failed, ${seconds.toFixed(1)}s total`);

if (failed.length > 0) {
    console.log('\nFailed:');
    for (const result of failed) {
        console.log(`  ✖ ${result.script} (exit ${result.code})`);
    }
}

process.exitCode = failed.length > 0 ? 1 : 0;
