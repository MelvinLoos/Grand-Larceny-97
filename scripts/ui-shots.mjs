#!/usr/bin/env node
// --- UI SCREENSHOT MATRIX ---
// Boots the running dev server in headless Chromium and captures every UI-shell state the redesign touches, at the
// viewports the game ships to: title, HUD, city map, pause (GAME + GUIDE), dialogue with choices, an active mission,
// the TV & controllers menu and pairing view, plus the ?tv, ?cast and ?pad= entry modes.
//
//   npm run dev                      # in another terminal
//   node scripts/ui-shots.mjs [baseURL] [outDir]
//
// Defaults: http://localhost:5173 and .impeccable/review/shots (gitignored). Dev only; never shipped.
/* global document, window -- page.evaluate / waitForFunction callbacks run in the browser */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://localhost:5173';
const OUT = (process.argv[3] ?? '.impeccable/review/shots').replace(/\/$/, '') + '/';
mkdirSync(OUT, { recursive: true });

// Same GL flags as playwright.config.js so Pixi gets a real context headless.
const browser = await chromium.launch({
    args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--mute-audio']
});
const VIEWS = [
    ['desk', { width: 1440, height: 900 }, false],
    ['laptop', { width: 1280, height: 720 }, false],
    ['phoneP', { width: 390, height: 844 }, true],
    ['phoneL', { width: 844, height: 390 }, true],
    ['small', { width: 360, height: 640 }, true]
];
const snap = (page, name) => page.screenshot({ path: `${OUT}${name}.png` });
const ready = (page) =>
    page.waitForFunction(() => document.activeElement?.id === 'btn-start-game', null, { timeout: 90_000 });

for (const [tag, viewport, touch] of VIEWS) {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
    const p = await ctx.newPage();
    await p.goto(`${BASE}/`);
    await ready(p);
    await snap(p, `${tag}-title`);
    await p.locator('#btn-start-game').click();
    await p.waitForTimeout(2500);
    await snap(p, `${tag}-hud`);
    await p.keyboard.press('m');
    await p.waitForTimeout(600);
    await snap(p, `${tag}-map`);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(600);
    await snap(p, `${tag}-pause-game`);
    await p.locator('#tab-guide').click();
    await p.waitForTimeout(400);
    await snap(p, `${tag}-pause-guide`);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(400);
    // Dev hook, same entry point e2e/dialogue.spec.js uses.
    await p.evaluate(() => window.__gl?.missions?.startMission('act1.fifth-cut'));
    await p.waitForTimeout(1200);
    await snap(p, `${tag}-dialogue`);
    for (let i = 0; i < 8 && !(await p.locator('.dlg-choice').count()); i++) {
        await p.keyboard.press('Enter');
        await p.waitForTimeout(500);
    }
    await snap(p, `${tag}-dialogue-choices`);
    await p.keyboard.press('Digit1');
    for (let i = 0; i < 6; i++) {
        await p.keyboard.press('Enter');
        await p.waitForTimeout(300);
    }
    await p.waitForTimeout(1200);
    await snap(p, `${tag}-mission`);
    await ctx.close();
}

{
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(`${BASE}/`);
    await ready(p);
    await p.locator('#btn-tv').click();
    await p.waitForTimeout(500);
    await snap(p, 'desk-tvmenu');
    await p.locator('#tv-host').click();
    await p.waitForTimeout(800);
    await snap(p, 'desk-tvhost');
    await ctx.close();
}

for (const [tag, url, viewport, touch] of [
    ['tv', '/?tv', { width: 1920, height: 1080 }, false],
    ['cast', '/?cast', { width: 1280, height: 720 }, false],
    ['padL', '/?pad=K7M2', { width: 844, height: 390 }, true],
    ['padP', '/?pad=K7M2', { width: 390, height: 844 }, true]
]) {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
    const p = await ctx.newPage();
    await p.goto(`${BASE}${url}`);
    if (tag.startsWith('pad')) {
        await p.locator('#pad-root').waitFor({ state: 'visible' });
        await snap(p, tag);
    } else {
        await ready(p);
        await snap(p, `${tag}-title`);
        await p.locator('#btn-start-game').click();
        await p.waitForTimeout(2500);
        await snap(p, `${tag}-hud`);
    }
    await ctx.close();
}

await browser.close();
console.log(`shots written to ${OUT}`);
