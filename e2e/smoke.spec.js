import { expect, test } from '@playwright/test';

// Fast headless smoke: boot the real app, start a run, exercise the two fullscreen overlays
// (city map + pause menu), toggle the F3 telemetry readout, and assert the page stayed clean.
//
// The zero-error assertion is the point of the suite: src/main.js logs `Renderer failed to start` via
// console.error when WebGL is unavailable, so a silent renderer regression fails here rather than in
// the browser console of a player.

test('boots, plays, opens map + pause menu, zero errors', async ({ page }) => {
    /** @type {string[]} */
    const problems = [];
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
    });

    await page.goto('/');

    // 1. The renderer booted and the city finished building: the START button is only focused/enabled once
    //    initPixi, buildCity and populateWorld have all resolved (see src/main.js).
    const start = page.locator('#btn-start-game');
    await expect(start).toBeFocused({ timeout: 60_000 }); // init focuses it only after setupEvents() wired the click handler
    await start.click();

    // 2. A run is live. `#hud` gains the `on` class inside startGame() (src/ui.js) — a pure DOM signal,
    //    no dependency on the dev-only window.__gl hook.
    const hud = page.locator('#hud');
    await expect(hud).toHaveClass(/(^|\s)on(\s|$)/);

    // 3. City map (M) opens and closes with Escape.
    const map = page.locator('#map-overlay');
    await page.keyboard.press('m');
    await expect(map).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(map).toBeHidden();

    // 4. Pause menu (Escape) opens on the GAME tab.
    const manual = page.locator('#manual');
    await page.keyboard.press('Escape');
    await expect(manual).toBeVisible();
    await expect(page.locator('#tab-game')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#pane-game')).toBeVisible();

    // 5. The GUIDE tab switches panes.
    await page.locator('#tab-guide').click();
    await expect(page.locator('#tab-guide')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#tab-game')).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('#pane-guide')).toBeVisible();

    // 6. Back to GAME, then close the menu.
    await page.locator('#tab-game').click();
    await expect(page.locator('#pane-game')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(manual).toBeHidden();

    // 7. F3 telemetry overlay: hidden by default, shows a live FPS line, toggles back off.
    const telemetry = page.locator('#dev-telemetry');
    await expect(telemetry).toHaveCount(0); // the node is not even created until first use
    await page.keyboard.press('F3');
    await expect(telemetry).toBeVisible();
    await expect(telemetry).toContainText(/fps/i);
    await expect(telemetry).toContainText(/\d+ ms/);

    // Size guard: `toBeVisible()` passes for a collapsed box whose text is clipped out of sight, so assert the
    // readout is actually large enough to read. Catches regressions like `contain: strict` (which implies size
    // containment and shrinks the element to 0x0 plus padding).
    const box = await telemetry.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(120);
    expect(box?.height ?? 0).toBeGreaterThan(50);

    await page.keyboard.press('F3');
    await expect(telemetry).toBeHidden();

    // 8. The whole journey must have produced no uncaught exception and no console.error.
    expect(problems, `console/page errors during smoke run:\n${problems.join('\n')}`).toEqual([]);
});
