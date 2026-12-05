import { expect, test } from '@playwright/test';

// A scripted standard-mapping gamepad: the page reads `window.__pad` through navigator.getGamepads() every frame.
// Drives the real shell wiring (src/input/sources.js): Start pauses, the D-pad + A navigate the manual, Start resumes.

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const mk = () => ({
            id: 'Test Pad',
            index: 0,
            connected: true,
            mapping: 'standard',
            axes: [0, 0, 0, 0],
            buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }))
        });
        window.__pad = mk();
        window.__press = (i, on) => (window.__pad.buttons[i] = { pressed: on, value: on ? 1 : 0 });
        navigator.getGamepads = () => [window.__pad];
    });
});

// The game polls the pad once per animation frame, and software-rendered CI frames can each take longer than any fixed
// hold time, so a timed press could start and end between two polls. Count real frames instead: hold the button
// across several so the rising edge is seen, then release it across a few more so the next tap is a fresh edge.
async function tap(page, index) {
    await page.evaluate(async (i) => {
        const frames = (n) =>
            new Promise((done) => {
                const step = () => (--n > 0 ? requestAnimationFrame(step) : done());
                requestAnimationFrame(step);
            });
        window.__press(i, true);
        await frames(3);
        window.__press(i, false);
        await frames(3);
    }, index);
}

test('a gamepad starts the game, pauses, navigates the menu and resumes', async ({ page }) => {
    const problems = [];
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => msg.type() === 'error' && problems.push(msg.text()));

    await page.goto('/');
    const start = page.locator('#btn-start-game');
    await expect(start).toBeFocused({ timeout: 60_000 });

    await tap(page, 0); // A on the focused PLAY button clicks it
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);

    await tap(page, 9); // Start: pause menu
    const manual = page.locator('#manual');
    await expect(manual).toBeVisible();

    await tap(page, 15); // D-pad right then A on a focused control must not throw and must keep the menu open
    await tap(page, 14);
    await expect(manual).toBeVisible();

    await tap(page, 1); // B: back, resumes
    await expect(manual).toBeHidden();

    await tap(page, 8); // Back / Select: fold-out map
    await expect(page.locator('#map-overlay')).toBeVisible();
    await tap(page, 8);
    await expect(page.locator('#map-overlay')).toBeHidden();

    expect(problems).toEqual([]);
});

test('driving input hides the touch overlay; a touch brings it back', async ({ browser }) => {
    const ctx = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
        window.__pad = {
            id: 'Test Pad',
            index: 0,
            connected: true,
            mapping: 'standard',
            axes: [0, 0, 0, 0],
            buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }))
        };
        navigator.getGamepads = () => [window.__pad];
    });
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-start-game').tap();
    await expect(page.locator('body')).toHaveClass(/touch-ui/);

    await page.evaluate(() => (window.__pad.axes = [0.9, 0, 0, 0]));
    await expect(page.locator('body')).toHaveClass(/pad-active/);
    await expect(page.locator('#touch-controls')).toBeHidden();

    await page.evaluate(() => (window.__pad.axes = [0, 0, 0, 0]));
    await page.touchscreen.tap(400, 200);
    await expect(page.locator('body')).not.toHaveClass(/pad-active/);
    await expect(page.locator('#touch-controls')).toBeVisible();
    await ctx.close();
});
