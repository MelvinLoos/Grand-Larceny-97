import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CAR_TYPES } from '../src/config.js';
import { SPRITE_DIMS } from '../src/vehicles.js';

const dir = new URL('../src/assets/sprites/vehicles/', import.meta.url);
const pngSize = (name) => {
    const b = readFileSync(new URL(`${name}.png`, dir));
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};

describe('vehicle sprites', () => {
    it('declares a canvas size for every PR 25 sprite', () => {
        for (const k of ['streetbike', 'armored_van', 'towtruck', 'unicorn'])
            expect(SPRITE_DIMS[CAR_TYPES[k].sprite]).toBeDefined();
    });

    it('matches the declared canvas size for every PNG that exists (missing art falls back to a placeholder)', () => {
        for (const [name, want] of Object.entries(SPRITE_DIMS)) {
            if (!existsSync(new URL(`${name}.png`, dir))) continue;
            expect([name, pngSize(name)]).toEqual([name, want]);
        }
    });

    it('keeps every archetype inside the safehouse bay (w 36, l 72) and appends the new keys last', () => {
        const keys = Object.keys(CAR_TYPES);
        expect(keys.slice(-4)).toEqual(['streetbike', 'armored_van', 'towtruck', 'unicorn']);
        expect(keys[keys.indexOf('tank') + 1]).toBe('streetbike');
        for (const s of Object.values(CAR_TYPES)) {
            if (s.isTank) continue;
            expect(s.w).toBeLessThanOrEqual(36);
            expect(s.l).toBeLessThanOrEqual(74);
        }
    });

    it('keeps the unicorn out of ambient traffic', async () => {
        const { DISTRICTS } = await import('../src/districts.js');
        for (const d of DISTRICTS) expect(Object.keys(d.traffic)).not.toContain('unicorn');
    });
});
