import { expect, test } from '@playwright/test';
import { pier4Mission } from '../tests/fixtures/cutscene.js';

// Cutscene smoke: registers the Pier 4 fixture through the dev hook, plays it into the letterbox, skips it with two Space
// presses and checks the hand-off (bars gone, HUD back, the player in the getaway car, step 2 live). A zero-console-error
// run is the point: a broken import in the shell views would show up here and nowhere else.
test('letterbox, HUD hide and a two-press skip that hands the wheel back', async ({ page }) => {
    const problems = [];
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-start-game').click();
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);

    // an open east-west run of ground to lay the scene along
    const run = await page.evaluate(() => {
        const { city } = window.__gl;
        for (let ty = 8; ty < 88; ty++)
            for (let tx = 8; tx < 70; tx++) {
                let ok = true;
                for (let k = 0; k <= 17 * 144 && ok; k += 40) ok = !city.isSolidAt(tx * 144 + k, (ty + 0.5) * 144, 16);
                if (ok) return { tx, ty };
            }
        return null;
    });
    expect(run).not.toBeNull();
    const file = pier4Mission(undefined, (tx) => ({ type: 'tile', tx: run.tx + (tx - 55), ty: run.ty }));

    const started = await page.evaluate(
        async ({ file, run }) => {
            const g = window.__gl;
            await g.registerMission(file);
            g.state.player.x = (run.tx + 6) * 144;
            g.state.player.y = (run.ty + 0.5) * 144 + 60;
            const ok = g.missions.startMission(file.id);
            g.missions.dialogueClose();
            return ok;
        },
        { file, run }
    );
    expect(started).toBe(true);

    // the scene is up: letterbox bars in, the HUD out, the sim locked
    await expect(page.locator('body')).toHaveClass(/cutscene/);
    await expect(page.locator('#letterbox .lb-top')).toBeVisible();
    await expect(page.locator('#hud')).toBeHidden();
    expect(await page.evaluate(() => window.__gl.state.cutscene.lock)).toBe(true);
    // a caption lands inside the bottom bar
    await expect(page.locator('#cut-caption')).toHaveClass(/on/, { timeout: 5_000 });
    await expect(page.locator('#cut-caption b')).toHaveText(/./);

    // Space does not drive the scene: the first press only arms the prompt, the second one skips
    await page.keyboard.press('Space');
    await expect(page.locator('#cut-skip')).toHaveText(/PRESS AGAIN/);
    await expect(page.locator('body')).toHaveClass(/cutscene/);
    await page.keyboard.press('Space');

    await expect(page.locator('body')).not.toHaveClass(/cutscene/, { timeout: 10_000 });
    await expect(page.locator('#hud')).toBeVisible();
    const after = await page.evaluate(() => {
        const { mission, player, cutscene } = window.__gl.state;
        return {
            step: mission.step,
            seated: player.inCar?.missionTag ?? null,
            active: cutscene.active,
            lock: cutscene.lock,
            flag: window.__gl.state.story.flags['act1.pier4_burned'] ?? 0
        };
    });
    expect(after).toEqual({ step: 'escape', seated: 'getaway', active: false, lock: false, flag: 1 });
    expect(problems).toEqual([]);
});
