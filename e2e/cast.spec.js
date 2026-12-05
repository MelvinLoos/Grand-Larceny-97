import { expect, test } from '@playwright/test';

// Cast mode on a phone-sized landscape viewport: 16:9 frame, 1x render, ghost pedals, scaled HUD, live toggle.
test.use({ hasTouch: true, isMobile: true, viewport: { width: 915, height: 412 } });

test('?cast=1 frames 16:9, shows ghost pedals and drives with the pedals', async ({ page }) => {
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    await page.goto('/?cast=1');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await expect(page.locator('body')).toHaveClass(/cast/);

    const box = await page.locator('#canvas-wrapper').boundingBox();
    expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
    expect(box.height).toBeLessThanOrEqual(412);

    await page.locator('#btn-start-game').tap();
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);
    await expect(page.locator('#cast-pad')).toBeVisible();
    await expect(page.locator('#touch-controls')).toBeHidden();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.cp-gas')).opacity)).toBe('1');

    // hold the on-foot FIRE (gas) zone: the sim's pad state sees it, and lets go again
    const fire = () => page.evaluate(() => window.__gl.state.pad.fire);
    expect(await fire()).toBe(false);
    await page.evaluate(() => {
        const z = document.querySelector('.cp-gas');
        z.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, bubbles: true, cancelable: true }));
    });
    await expect.poll(fire, { timeout: 5000 }).toBe(true);
    await page.evaluate(() => {
        const z = document.querySelector('.cp-gas');
        z.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7, bubbles: true }));
    });
    await expect.poll(fire, { timeout: 5000 }).toBe(false);
    expect(problems).toEqual([]);
});

test('Cast mode toggles live from the pause menu without reloading', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await expect(page.locator('body')).not.toHaveClass(/cast/);
    await page.locator('#btn-start-game').tap();
    await page.evaluate(() => (window.__marker = 1));
    await page.locator('#btn-help').tap();
    await page.locator('#btn-cast').tap();
    await expect(page.locator('body')).toHaveClass(/cast/);
    await expect(page.locator('#btn-ghost')).toBeVisible();
    await page.locator('#btn-ghost').tap();
    expect(await page.evaluate(() => window.__marker)).toBe(1); // no reload happened
    await page.locator('#btn-cast').tap();
    await expect(page.locator('body')).not.toHaveClass(/cast/);
});
