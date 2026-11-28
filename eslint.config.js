import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['dist/', 'node_modules/', '.agents/', '.impeccable/', '.playwright-mcp/', 'dev-dist/'] },
    js.configs.recommended,
    {
        files: ['src/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: { ...globals.browser, __BUILD__: 'readonly' }
        },
        rules: { 'no-unused-vars': ['warn', { args: 'none' }] }
    },
    {
        files: ['tests/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: { ...globals.node, __BUILD__: 'readonly' }
        }
    },
    {
        files: ['public/sw-*.js'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: globals.serviceworker }
    },
    {
        files: ['*.js'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node }
    }
];
