import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Headlight cut toggle (PR 14): one Gadgets bit, one accessor, reset whenever an AI takes the wheel.
describe('headlights', () => {
    it('shares the Gadgets byte with the siren and lights-only flags', async () => {
        const sim = await boot(1997, { populate: false });
        const e = await import('../src/ecs/cars.js');
        const c = sim.entities.createCar('blitz', 500, 600, 0, 'player');
        expect(e.GF.HEADLIGHTS_OFF).toBe(4);
        expect(c.headlightsOff).toBe(false);

        c.headlightsOff = true;
        expect(e.Gadgets.flags[c.eid]).toBe(e.GF.HEADLIGHTS_OFF);
        c.sirenOn = true;
        c.lightsOnly = true;
        c.headlightsOff = false;
        expect(e.Gadgets.flags[c.eid]).toBe(e.GF.SIREN_ON | e.GF.LIGHTS_ONLY);
        c.headlightsOff = true;
        expect(e.Gadgets.flags[c.eid]).toBe(e.GF.SIREN_ON | e.GF.LIGHTS_ONLY | e.GF.HEADLIGHTS_OFF);
        c.sirenOn = c.lightsOnly = c.headlightsOff = false;
        expect(e.Gadgets.flags[c.eid]).toBe(0);
    });

    it('is reset by initCar and whenever an AI driver takes over', async () => {
        const sim = await boot(1997, { populate: false });
        const e = await import('../src/ecs/cars.js');
        const c = sim.entities.createCar('cabbie', 500, 600, 0, 'player');
        c.headlightsOff = true;

        sim.entities.initCar(c, 'van', 900, 950, 1.5708, 'traffic'); // recycled into AI traffic
        expect(c.headlightsOff).toBe(false);
        expect(e.headlightsLit(c)).toBe(true);

        c.headlightsOff = true;
        sim.heat.startPursuit(c); // a patrol car picks the player up
        expect(c.headlightsOff).toBe(false);

        c.headlightsOff = true;
        c.pursuit = false;
        sim.heat.releasePursuer(c); // back on traffic duty
        expect(c.headlightsOff).toBe(false);
    });

    it('headlightsLit only lights a car that is actually driven', async () => {
        const sim = await boot(1997, { populate: false });
        const e = await import('../src/ecs/cars.js');
        const c = sim.entities.createCar('blitz', 500, 600, 0, 'parked');
        expect(e.headlightsLit(c)).toBe(false); // parked, no driver
        c.driver = true;
        expect(e.headlightsLit(c)).toBe(true);
        c.headlightsOff = true;
        expect(e.headlightsLit(c)).toBe(false);
    });
});
