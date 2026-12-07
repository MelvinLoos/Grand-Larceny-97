import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Separate from vite.config.js so the PWA plugin stays out of tests
export default defineConfig({
    define: { __BUILD__: JSON.stringify('test') },
    // The Mission Studio's helpers import game modules through this alias (see vite.studio.config.js)
    resolve: { alias: { '@game': fileURLToPath(new URL('./src', import.meta.url)) } },
    // Outside node_modules (which `npm ci` wipes) so CI can persist it: holds vitest's results.json,
    // whose per-file durations let the next run schedule the slowest files first.
    cacheDir: '.cache/vite',
    test: {
        environment: 'node',
        include: ['tests/**/*.test.js'],
        // 15 s: the heavy 600-tick simulation suites must never flake on vitest's 5 s default under parallel CPU load.
        testTimeout: 15000,
        // Transformed-module cache, also kept outside node_modules for the CI cache.
        fsModuleCachePath: '.cache/vitest-modules'
    }
});
