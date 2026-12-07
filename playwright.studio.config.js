import { defineConfig, devices } from '@playwright/test';

// Mission Studio smoke suite. Separate from the game's playwright.config.js: it needs the Studio dev server (port 5180)
// and no WebGL. The spec restores any data file it edits, so a run leaves src/data untouched.
export default defineConfig({
    testDir: 'e2e',
    testMatch: 'studio.spec.js',
    timeout: 60_000,
    expect: { timeout: 15_000 },
    workers: 1,
    reporter: [['list']],
    use: {
        baseURL: 'http://localhost:5180',
        ...devices['Desktop Chrome'],
        headless: true,
        screenshot: 'only-on-failure'
    },
    webServer: {
        command: 'npm run studio',
        url: 'http://localhost:5180',
        reuseExistingServer: true,
        timeout: 120_000
    }
});
