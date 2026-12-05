import { describe, expect, it } from 'vitest';
import { TV_TIERS, resolveDpr, tvTierStep } from '../src/platform/display.js';

const g = (over = {}) => ({
    dprCap: 2,
    renderMax: null,
    frameEma: 16,
    tierSlow: 0,
    warnSlow: 0,
    warned: false,
    ...over
});

describe('resolveDpr', () => {
    it('is exactly min(devicePixelRatio, dprCap) without a render ceiling', () => {
        expect(resolveDpr(3, g({ dprCap: 1.5 }), 1280, 720)).toBe(1.5);
        expect(resolveDpr(1, g(), 1280, 720)).toBe(1);
        expect(resolveDpr(undefined, g(), 1280, 720)).toBe(1);
    });
    it('Cast mode caps to 1x (or 1.25)', () => {
        expect(resolveDpr(3, g({ dprCap: 1 }), 900, 400)).toBe(1);
        expect(resolveDpr(3, g({ dprCap: 1.25 }), 900, 400)).toBe(1.25);
    });
    it('a 4K TV (3840x2160 CSS px) renders internally at 1080p, 720p after the step down', () => {
        const tv = g({ dprCap: 1, renderMax: { ...TV_TIERS[0] } });
        expect(resolveDpr(1, tv, 3840, 2160)).toBe(0.5);
        tv.renderMax = { ...TV_TIERS[1] };
        expect(resolveDpr(1, tv, 3840, 2160)).toBeCloseTo(1280 / 3840, 10);
    });
    it('a 1080p TV is untouched at 1x; the ceiling never raises the ratio', () => {
        const tv = g({ dprCap: 1, renderMax: { ...TV_TIERS[0] } });
        expect(resolveDpr(1, tv, 1920, 1080)).toBe(1);
        expect(resolveDpr(1, tv, 1280, 720)).toBe(1);
    });
    it('keeps whole device pixels after rounding (what Pixi does)', () => {
        const tv = g({ dprCap: 1, renderMax: { ...TV_TIERS[1] } });
        const dpr = resolveDpr(1, tv, 3840, 2160);
        expect(Math.round(3840 * dpr)).toBe(1280);
        expect(Math.round(2160 * dpr)).toBe(720);
    });
    it('ignores a zero-size view', () => {
        expect(resolveDpr(1, g({ dprCap: 1, renderMax: { ...TV_TIERS[0] } }), 0, 0)).toBe(1);
    });
});

describe('tvTierStep', () => {
    const run = (game, ema, seconds) => {
        game.frameEma = ema;
        let out = null;
        for (let t = 0; t < seconds * 60; t++) out = tvTierStep(game, 1 / 60) ?? out;
        return out;
    };
    it('does nothing off TV layouts', () => {
        expect(run(g(), 100, 30)).toBe(null);
    });
    it('steps 1080p -> 720p after 3 s under 35 FPS, not before', () => {
        const game = g({ renderMax: { ...TV_TIERS[0] } });
        expect(run(game, 40, 2.5)).toBe(null);
        expect(run(game, 40, 1)).toBe('down');
        expect(game.renderMax).toEqual(TV_TIERS[1]);
        expect(game.frameEma).toBe(16); // restarts the measurement at the new tier
    });
    it('a recovery resets the slow timer', () => {
        const game = g({ renderMax: { ...TV_TIERS[0] } });
        run(game, 40, 2.5);
        run(game, 20, 0.1);
        expect(run(game, 40, 2.5)).toBe(null);
    });
    it('at 720p warns exactly once after 8 s under 22 FPS', () => {
        const game = g({ renderMax: { ...TV_TIERS[1] } });
        expect(run(game, 60, 7)).toBe(null);
        expect(run(game, 60, 2)).toBe('warn');
        expect(run(game, 60, 20)).toBe(null);
    });
    it('does not warn at a steady 30 FPS', () => {
        expect(run(g({ renderMax: { ...TV_TIERS[1] } }), 33, 30)).toBe(null);
    });
});

describe('castInstructions', () => {
    it('gives AirPlay steps on iOS (incl. iPadOS posing as a Mac), cast steps on Android, generic elsewhere', async () => {
        const { castInstructions } = await import('../src/platform/display.js');
        expect(castInstructions('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)').platform).toBe('ios');
        expect(castInstructions('Mozilla/5.0 (Macintosh; Intel Mac OS X) Mobile/15E148').platform).toBe('ios');
        expect(castInstructions('Mozilla/5.0 (Linux; Android 14; Pixel 8)').platform).toBe('android');
        expect(castInstructions('Mozilla/5.0 (X11; Linux x86_64)').platform).toBe('other');
        expect(castInstructions('').steps).toMatch(/Cast/);
        expect(castInstructions('Mozilla/5.0 (iPhone)').steps).toMatch(/Screen Mirroring/);
    });
});
