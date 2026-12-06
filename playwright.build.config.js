import { defineConfig, devices } from '@playwright/test';

// Runs against the PRODUCTION build (`vite build` + `vite preview`). The dev server never exercises the bundler's chunk
// and CSS preload wiring, which is where the phone-controller entry regressed. The service worker is blocked so it
// cannot intercept requests mid-test.
const PORT = 4175;

export default defineConfig({
    testDir: 'e2e-build',
    timeout: 60_000,
    expect: { timeout: 15_000 },
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['list']] : [['list']],
    use: {
        baseURL: `http://127.0.0.1:${PORT}`,
        ...devices['Desktop Chrome'],
        headless: true,
        serviceWorkers: 'block'
    },
    webServer: {
        command: `npm run build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000
    }
});
