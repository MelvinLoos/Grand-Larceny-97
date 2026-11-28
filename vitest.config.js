import { defineConfig } from 'vitest/config';

// Separate from vite.config.js so the PWA plugin stays out of tests
export default defineConfig({
    define: { __BUILD__: JSON.stringify('test') },
    test: { environment: 'node', include: ['tests/**/*.test.js'] }
});
