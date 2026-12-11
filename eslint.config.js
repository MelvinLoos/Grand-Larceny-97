import js from '@eslint/js';
import globals from 'globals';

const DEV_ONLY_IMPORTS = {
    group: ['@modelcontextprotocol/*', 'zod', 'zod/*', '**/studio/**', '**/scripts/**'],
    message: 'src/ is the shipped game: it may not import dev-only code (Studio, MCP, scripts).'
};
const SHELL_IMPORTS = [
    '**/hud.js',
    '**/ui.js',
    '**/touch.js',
    '**/minimap.js',
    '**/main.js',
    '**/shell.js',
    '**/canvas.js',
    '**/telemetry.js',
    '**/render/*',
    '**/render/**',
    'pixi.js'
];

export default [
    { ignores: ['dist/', 'node_modules/', '.agents/', '.impeccable/', '.playwright-mcp/', 'dev-dist/', '.cache/'] },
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
        // Playwright specs run in Node but hand callbacks to the page, so browser globals appear inside page.evaluate.
        files: ['e2e/**/*.js'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: { ...globals.node, ...globals.browser }
        }
    },
    {
        // Mission Studio (dev-only tool): React/JSX in the browser, plain Node for its API and Vite plugin.
        files: ['studio/src/**/*.{js,jsx}'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
            globals: { ...globals.browser, __BUILD__: 'readonly' }
        },
        rules: { 'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^[A-Z_]' }] }
    },
    {
        files: ['studio/server/**/*.js', 'studio/mcp/**/*.{js,mjs}', 'vite.studio.config.js'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node }
    },
    {
        // The game bundle must never reach into the dev-only Studio or its MCP/zod dependencies (they are devDependencies).
        files: ['src/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [DEV_ONLY_IMPORTS]
                }
            ]
        }
    },
    {
        // Pure helpers imported by both the browser Studio and the Node servers: no globals of either kind.
        files: ['studio/shared/**/*.js'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: {} }
    },
    {
        files: ['public/sw-*.js'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'script', globals: globals.serviceworker }
    },
    {
        files: ['*.js', 'scripts/**/*.mjs'],
        languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: globals.node }
    },

    // --- DETERMINISM GUARD ---------------------------------------------------------------
    // The simulation must replay exactly from a seed (tests/golden.test.js locks the result), so
    // no module that owns simulated state may draw from Math.random. Cosmetic-only noise (audio,
    // screen shake, grime seeds, the renderer) is out of scope and may keep using it.
    {
        files: [
            'src/sim/**/*.js',
            'src/world/**/*.js',
            'src/ecs/**/*.js',
            'src/update.js',
            'src/ai.js',
            'src/combat.js',
            'src/loot.js',
            'src/fire.js',
            'src/city.js',
            'src/interiors.js',
            'src/interiors-update.js',
            'src/safehouses.js',
            'src/safehouse-update.js'
        ],
        rules: {
            'no-restricted-properties': [
                'error',
                {
                    object: 'Math',
                    property: 'random',
                    message:
                        'Deterministic sim: use simRand() (src/sim/rng.js) or hash01(). Only render/audio may use Math.random.'
                }
            ]
        }
    },

    // --- LAYER BOUNDARY GUARD ------------------------------------------------------------
    // The headless simulation (sim / ECS / world) must not reach up into the browser shell.
    // Data flows down (config, state, city) and events flow out through sim/events.js.
    {
        files: ['src/sim/**/*.js', 'src/ecs/**/*.js', 'src/world/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        DEV_ONLY_IMPORTS,
                        {
                            group: SHELL_IMPORTS,
                            message:
                                'Headless sim/ECS/world must not import the browser shell (DOM/Pixi). Pass data down; emit events via sim/events.js.'
                        }
                    ]
                }
            ]
        }
    },
    // --- CUTSCENE RNG GUARD ----------------------------------------------------------------
    // A cutscene never draws from the gameplay RNG: scripted fire / blasts use hash01 so a skipped scene and a watched one
    // leave the same stream. (flat config replaces a rule's options, so the sim + dev-only groups are repeated here)
    {
        files: ['src/sim/missions/cutscene.js', 'src/sim/missions/cutscene-math.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        DEV_ONLY_IMPORTS,
                        { group: SHELL_IMPORTS, message: 'Headless sim must not import the browser shell.' },
                        { group: ['**/sim/rng.js', '**/rng.js'], message: 'Cutscenes use hash01, never simRand().' }
                    ]
                }
            ]
        }
    }
];
