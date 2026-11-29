import { describe, expect, it } from 'vitest';
import { BLAST_CAP, BLAST_LIFE, blasts } from '../src/sim/blasts.js';
import { simClock } from '../src/sim/clock.js';
import { boot } from './harness.js';

describe('blast ring', () => {
    it('ages with the sim clock, expires after BLAST_LIFE, and overwrites the oldest', () => {
        blasts.reset();
        simClock.reset();
        for (let i = 0; i < BLAST_CAP; i++) expect(blasts.age(i)).toBe(-1);
        blasts.add(10, 20, 125, 1);
        expect(blasts.age(0)).toBe(0);
        simClock.advance(0.2);
        expect(blasts.age(0)).toBeCloseTo(0.2);
        simClock.advance(BLAST_LIFE);
        expect(blasts.age(0)).toBe(-1);
        blasts.reset();
        for (let i = 0; i < BLAST_CAP + 1; i++) blasts.add(i, 0, 100);
        expect(blasts.x[0]).toBe(BLAST_CAP); // the 5th blast replaced the 1st
        blasts.reset();
        simClock.reset();
    });

    it('every explosion in the sim records a blast with its radius and a stronger one for bombs', async () => {
        const sim = await boot(1997, { populate: false });
        const { blasts: b } = await import('../src/sim/blasts.js');
        b.reset();
        sim.combat.triggerExplosion(500, 600, 125, true, 1);
        expect([b.x[0], b.y[0], b.radius[0], b.power[0]]).toEqual([500, 600, 125, 1]);
        sim.combat.triggerExplosion(700, 800, 200, true, 2);
        expect(b.power[1]).toBeGreaterThan(1);
        expect(b.radius[1]).toBe(200);
    });
});
