import { expect, test } from '@playwright/test';

// HUD fit guard: at every viewport the game ships to, force the busiest resting HUD (a long page, a long job, the radio,
// the district sign, the rotate hint on portrait phones) and assert that no two visible pieces overlap and none leaves
// the screen. New HUD content has to take a slot (src/styles/layout.css) instead of guessing coordinates; this spec is
// what tells you when it did not. LAYOUT_SHOTS=1 also saves each state's screenshot under test-results/.

const PIECES = [
    '.st-status',
    '.st-right',
    '#pager-box',
    '#hud-mission-timer',
    '#radar',
    '#district-label',
    '#radio',
    '#rotate-hint',
    '#touch-controls .actions'
];

const CASES = [
    { name: 'small phone', url: '/', viewport: { width: 360, height: 640 }, touch: true },
    { name: 'phone portrait', url: '/', viewport: { width: 390, height: 844 }, touch: true },
    { name: 'phone landscape', url: '/', viewport: { width: 844, height: 390 }, touch: true },
    { name: 'narrow landscape', url: '/', viewport: { width: 667, height: 375 }, touch: true },
    { name: 'tablet portrait', url: '/', viewport: { width: 768, height: 1024 }, touch: true },
    { name: 'laptop', url: '/', viewport: { width: 1280, height: 720 }, touch: false },
    { name: 'desktop', url: '/', viewport: { width: 1440, height: 900 }, touch: false },
    { name: 'TV host', url: '/?tv', viewport: { width: 1920, height: 1080 }, touch: false },
    { name: 'Cast', url: '/?cast', viewport: { width: 844, height: 390 }, touch: true }
];

for (const c of CASES) {
    test.describe(c.name, () => {
        test.use({ viewport: c.viewport, hasTouch: c.touch, isMobile: c.touch });

        test(`HUD pieces fit without overlap at ${c.viewport.width}x${c.viewport.height}`, async ({ page }) => {
            await page.goto(c.url);
            const start = page.locator('#btn-start-game');
            await expect(start).toBeFocused({ timeout: 60_000 });
            await start.click();
            await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);

            // Real job: Mama Volta's first call, played through to the active objective (same path as dialogue.spec.js).
            expect(await page.evaluate(() => window.__gl.missions.startMission('act1.pinkslip'))).toBe(true);
            const frame = page.locator('#dialogue');
            await expect(frame).toBeVisible();
            for (let i = 0; i < 8 && !(await page.locator('.dlg-choice').count()); i++)
                await page.keyboard.press('Enter');
            await page.keyboard.press('Digit1');
            for (let i = 0; i < 8 && (await frame.isVisible()); i++) await page.keyboard.press('Enter');
            await expect(frame).toBeHidden();
            await expect(page.locator('#hud-mission-timer')).toBeVisible();
            await page.evaluate(() => {
                document.getElementById('mission-text').textContent =
                    'STEAL THE PINK HELLCRAB GTS BEHIND THE VELVET LOUNGE AND BRING IT TO THE HARBOR YARD';
            });

            // State A, resting with a job: district sign + radio readout (mini after 2.5 s) alongside the job strip.
            await page.evaluate(() => {
                window.__gl.hud.showRadio('crash');
                if (window.innerHeight > window.innerWidth && document.body.classList.contains('touch-ui'))
                    document.getElementById('rotate-hint').hidden = false;
            });
            await page.waitForTimeout(2900); // radio folds to mini after 2.5 s; on phones the job strip returns then
            await page.evaluate(() => window.__gl.hud.onDistrict(0)); // the sign stays up 2.5 s
            await shown(page, ['#district-label', '#hud-mission-timer']);
            const busy = await measure(page);
            if (process.env.LAYOUT_SHOTS) await page.screenshot({ path: test.info().outputPath('job.png') });
            // State B, an incoming page (the job strip steps aside while paging).
            await page.evaluate(() => {
                window.__gl.hud.showPager(
                    'PAYPHONES ARE RINGING. FOLLOW THE CYAN ARROW TO A PHONE BOOTH AND PICK UP BEFORE THE COPS DO!'
                );
                window.__gl.hud.onDistrict(3);
            });
            await shown(page, ['#pager-box', '#district-label']);
            const paging = await measure(page);
            if (process.env.LAYOUT_SHOTS) await page.screenshot({ path: test.info().outputPath('paging.png') });

            for (const [state, report, must] of [
                ['job', busy, ['.st-status', '.st-right', '#radar', '#hud-mission-timer', '#district-label']],
                ['paging', paging, ['.st-status', '.st-right', '#radar', '#pager-box', '#district-label']]
            ]) {
                for (const sel of must) expect(report.visible, `${state}: ${sel} on screen`).toContain(sel);
                expect(report.overlaps, `${state}: overlapping HUD pieces`).toEqual([]);
                expect(report.offscreen, `${state}: HUD pieces off screen`).toEqual([]);
            }
        });
    });
}

/**
 * Waits until every selector is fully faded in and its slide-in has settled. Frame-paced, not a fixed sleep: software GL
 * on CI can take a second per frame at 1920x1080, so a timed wait races the transitions.
 */
async function shown(page, selectors) {
    await page.waitForFunction(
        (sels) =>
            sels.every((s) => {
                const el = document.querySelector(s);
                if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
                const cs = getComputedStyle(el);
                return cs.opacity === '1' && (cs.transform === 'none' || cs.transform === 'matrix(1, 0, 0, 1, 0, 0)');
            }),
        selectors,
        { timeout: 15_000, polling: 'raf' }
    );
}

/** Visible HUD piece rects, pairwise overlaps (>1px both ways) and anything leaving the viewport. */
function measure(page) {
    return page.evaluate((selectors) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const boxes = [];
        for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 1 || r.height < 1) continue;
            boxes.push({ sel, l: r.left, t: r.top, r: r.right, b: r.bottom });
        }
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++)
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i];
                const b = boxes[j];
                const x = Math.min(a.r, b.r) - Math.max(a.l, b.l);
                const y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
                if (x > 1 && y > 1) overlaps.push(`${a.sel} x ${b.sel} (${Math.round(x)}x${Math.round(y)}px)`);
            }
        const offscreen = boxes
            .filter((b) => b.l < -1 || b.t < -1 || b.r > vw + 1 || b.b > vh + 1)
            .map((b) => `${b.sel} [${Math.round(b.l)},${Math.round(b.t)} → ${Math.round(b.r)},${Math.round(b.b)}]`);
        return { visible: boxes.map((b) => b.sel), overlaps, offscreen };
    }, PIECES);
}
