import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['node_modules/**', 'coverage/**'] },

    js.configs.recommended,

    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: globals.node
        },
        rules: {
            // Wants `throw new Error(msg, { cause })` inside catch blocks. This
            // codebase's transaction helpers instead throw an AggregateError that
            // holds both the original and the rollback/cleanup error, so nothing
            // is lost and the rule only produces false positives.
            'preserve-caught-error': 'off'
        }
    },

    {
        // Test code has accumulated unused imports and helpers. They are
        // reported as warnings, and `npm run lint` caps the number of
        // warnings so the backlog can shrink but never grow.
        files: ['tests/**/*.js'],
        rules: {
            'no-unused-vars': 'warn',
            'no-useless-assignment': 'warn',
            'no-unsafe-finally': 'warn'
        }
    }
];
