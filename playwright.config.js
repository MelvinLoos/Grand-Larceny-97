import { defineConfig, devices } from '@playwright/test';

// Headless Chromium smoke suite. Runs against the Vite DEV server on purpose: `vite preview` serves the
// built app with the PWA service worker registered, which can intercept requests mid-test and flake.
const PORT = 5174;

export default defineConfig({
    testDir: 'e2e',
    testIgnore: 'studio.spec.js', // needs the Studio server: `npm run test:e2e:studio`
    timeout: 60_000,
    expect: { timeout: 15_000 },
    fullyParallel: false,
    workers: 1, // one WebGL context at a time
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['list']] : [['list']],
    use: {
        baseURL: `http://127.0.0.1:${PORT}`,
        ...devices['Desktop Chrome'],
        headless: true,
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
        launchOptions: {
            // Pixi boots WebGL or the app logs `Renderer failed to start`; SwiftShader gives headless
            // Chromium a real GL context so the zero-console-error assertion stays meaningful.
            args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--mute-audio']
        }
    },
    webServer: {
        // Bind explicitly to IPv4: plain `vite` binds IPv6 `localhost` only on this platform, which the
        // 127.0.0.1 readiness probe below would never reach.
        command: `npm run dev -- --port ${PORT} --strictPort --host 127.0.0.1`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000
    }
});
