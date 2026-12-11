import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// Mission Studio smoke suite. Separate from the game's playwright.config.js: it needs its own Studio dev server (port 5181, so a Studio open on 5180 is never touched)
// and no WebGL. It runs against a throwaway copy of the frozen placeholder campaign (tests/fixtures/campaign), served through
// STUDIO_DATA_DIR, so the real story in src/data is never read or written. The copy is made once, by the main process; the
// workers inherit the variable. reuseExistingServer stays off so a Studio already open on the real data can never be hit.
if (!process.env.STUDIO_DATA_DIR) {
    const dir = fileURLToPath(new URL('./.cache/studio-e2e-data', import.meta.url));
    rmSync(dir, { recursive: true, force: true });
    cpSync(fileURLToPath(new URL('./tests/fixtures/campaign', import.meta.url)), dir, {
        recursive: true,
        filter: (p) => !p.endsWith('storyline.md')
    });
    cpSync(
        fileURLToPath(new URL('./tests/fixtures/campaign/storyline.md', import.meta.url)),
        fileURLToPath(new URL('./.cache/studio-e2e-storyline.md', import.meta.url))
    );
    process.env.STUDIO_DATA_DIR = dir;
    process.env.STUDIO_DOCS_FILE = fileURLToPath(new URL('./.cache/studio-e2e-storyline.md', import.meta.url));
}
export default defineConfig({
    testDir: 'e2e',
    testMatch: 'studio.spec.js',
    timeout: 60_000,
    expect: { timeout: 15_000 },
    workers: 1,
    reporter: [['list']],
    use: {
        baseURL: 'http://localhost:5181',
        ...devices['Desktop Chrome'],
        headless: true,
        screenshot: 'only-on-failure'
    },
    webServer: {
        command: 'npm run studio -- --port 5181 --strictPort',
        url: 'http://localhost:5181',
        reuseExistingServer: false,
        env: { STUDIO_DATA_DIR: process.env.STUDIO_DATA_DIR },
        timeout: 120_000
    }
});
