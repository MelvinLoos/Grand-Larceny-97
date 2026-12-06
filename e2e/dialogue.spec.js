import { expect, test } from '@playwright/test';

// Modal briefing smoke: boots a run, asks the dev hook for the first mission, and drives the frame entirely through the
// keyboard (1–4 picks a reply, Enter advances). The zero-error assertion is the point of the suite: a broken import in
// the dialogue shell would surface as a console error here and nowhere else.
test('opens a modal briefing, picks a reply and resumes the sim', async ({ page }) => {
    const problems = [];
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
        if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 }); // focused only once init wired the handler
    await page.locator('#btn-start-game').click();
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);

    // Start act 1 by id through the dev hook (the same entry point a payphone uses).
    const started = await page.evaluate(() => {
        const g = window.__gl;
        if (!g || !g.missions) return false;
        return g.missions.startMission('act1.pinkslip');
    });
    expect(started).toBe(true);

    const frame = page.locator('#dialogue');
    await expect(frame).toBeVisible();
    await expect(page.locator('#dlg-name')).toHaveText(/MAMA VOLTA/);
    await expect(page.locator('#dlg-portrait')).toBeVisible();

    // First press completes the typewriter, second press advances to the next line, then choices appear.
    for (let i = 0; i < 8; i++) {
        if (await page.locator('.dlg-choice').count()) break;
        await page.keyboard.press('Enter');
    }
    await expect(page.locator('.dlg-choice')).toHaveCount(3);

    // Every reply is on screen at once (no inner scrolling) and the frame fits the viewport.
    const layout = await page.evaluate(() => {
        const list = document.getElementById('dlg-choices');
        const frame = document.querySelector('#dialogue .dlg-frame');
        const choices = [...document.querySelectorAll('.dlg-choice')];
        return {
            scrolls: list.scrollHeight > list.clientHeight + 1,
            listHeight: list.getBoundingClientRect().height,
            frameTop: frame.getBoundingClientRect().top,
            frameBottom: frame.getBoundingClientRect().bottom,
            viewportHeight: window.innerHeight,
            allOnScreen: choices.every((c) => {
                const r = c.getBoundingClientRect();
                return r.top >= 0 && r.bottom <= window.innerHeight;
            })
        };
    });
    expect(layout.scrolls).toBe(false);
    expect(layout.allOnScreen).toBe(true);
    expect(layout.frameTop).toBeGreaterThanOrEqual(0);
    expect(layout.frameBottom).toBeLessThanOrEqual(layout.viewportHeight);
    expect(layout.listHeight).toBeGreaterThan(60);

    // Pick "HOT WHEELS" with the number row and finish the graph.
    await page.keyboard.press('Digit2');
    for (let i = 0; i < 6; i++) {
        if (!(await frame.isVisible())) break;
        await page.keyboard.press('Enter');
    }
    await expect(frame).toBeHidden();

    // The sim resumed: the mission is active and the HUD shows its objective.
    const active = await page.evaluate(() => window.__gl.state.mission.active);
    expect(active).toBe(true);
    await expect(page.locator('#hud-mission-timer')).toBeVisible();

    expect(problems).toEqual([]);
});

// Regression: a save that already marks the briefing seen (every page load after the first play-through) used to skip the
// dialogue and start the job silently, with no payout or heat chosen.
test('opens the briefing even when a saved story marks it seen', async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('gl97_story_v1', JSON.stringify({ seenNodes: { 'act1.pinkslip.intro': 1 } }));
    });
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-start-game').click();
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);
    expect(await page.evaluate(() => window.__gl.missions.startMission('act1.pinkslip'))).toBe(true);
    await expect(page.locator('#dialogue')).toBeVisible();
    await expect(page.locator('#dlg-name')).toHaveText(/MAMA VOLTA/);
});
