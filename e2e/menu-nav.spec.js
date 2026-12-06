import { test, expect } from '@playwright/test';
test('manual grid order from the title and in play', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.waitForFunction(() => document.activeElement?.id === 'btn-start-game', null, { timeout: 60000 });
    await page.locator('#btn-open-manual').click();
    const at = () => page.evaluate(() => document.activeElement.id);
    const key = async (k) => {
        await page.keyboard.press(k);
        return at();
    };
    expect(await at()).toBe('btn-resume');
    expect(await key('ArrowRight')).toBe('btn-sound-manual');
    expect(await key('ArrowLeft')).toBe('btn-resume');
    expect(await key('ArrowDown')).toBe('btn-cast');
    expect(await key('ArrowRight')).toBe('btn-steer');
    expect(await key('ArrowLeft')).toBe('btn-cast');
    expect(await key('ArrowUp')).toBe('btn-resume');
    expect(await key('ArrowUp')).toBe('tab-game');
    expect(await key('ArrowRight')).toBe('tab-guide');
    await expect(page.locator('#pane-game')).toBeVisible();
});

test('on a phone-landscape screen the four buttons form one row', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/');
    await page.waitForFunction(() => document.activeElement?.id === 'btn-start-game', null, { timeout: 60000 });
    await page.locator('#btn-open-manual').click();
    const at = () => page.evaluate(() => document.activeElement.id);
    for (const id of ['btn-sound-manual', 'btn-cast', 'btn-steer']) {
        await page.keyboard.press('ArrowRight');
        expect(await at()).toBe(id);
    }
    await page.keyboard.press('ArrowLeft');
    expect(await at()).toBe('btn-cast');
});
