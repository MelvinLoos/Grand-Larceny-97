import { defineConfig } from 'vitest/config';

// Separate from vite.config.js so the PWA plugin stays out of tests
export default defineConfig({
    define: { __BUILD__: JSON.stringify('test') },
    // 15 s: the heavy 600-tick simulation suites must never flake on vitest's 5 s default under parallel CPU load.
    test: { environment: 'node', include: ['tests/**/*.test.js'], testTimeout: 15000 }
});
