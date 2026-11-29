import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// Night visibility (PR 14): streetlamps hold the light, shot-out lamps carve darkness pockets, and a driver who cuts
// the headlamps in an unlit spot disappears from the cops' sight range.
const night = async (wc) => {
    wc.override = 1;
    wc.update();
};
const day = async (wc) => {
    wc.override = 12;
    wc.update();
};

// A straight 7-tile road row: player at its west end, room for a cop 400 px east with a clear line
async function roadSpot(sim) {
    const { T_ROAD_H, T_ROAD_X, TILE, MAP_SIZE } = sim.config;
    const { mapGrid } = sim.state;
    const road = (t) => t === T_ROAD_H || t === T_ROAD_X;
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE - 7; tx++) {
            let n = 0;
            while (n < 7 && road(mapGrid[ty][tx + n])) n++;
            if (n === 7) return { x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE, tx, ty };
        }
    throw new Error('no long road row');
}

describe('illuminationAt', () => {
    it('is full daylight in the day and a dark pocket at night away from lamps', async () => {
        await boot(1997, { populate: false });
        const { illuminationAt, DARK_POCKET } = await import('../src/heat.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        const { getLamps, blastLamps } = await import('../src/world/lamps.js');
        weather.rain01 = 0;
        weather.overcast01 = 0;
        weather.lightning01 = 0;
        await day(worldClock);
        expect(illuminationAt(4000, 4000)).toBe(1);

        await night(worldClock);
        const l = getLamps();
        const x = l.x[7];
        const y = l.y[7];
        blastLamps(x, y, 600); // every lamp around is out
        expect(illuminationAt(x, y)).toBeCloseTo(DARK_POCKET);
        expect(DARK_POCKET).toBeLessThanOrEqual(0.05);
        worldClock.override = null;
    });

    it('a working streetlamp lights a car even with the headlights cut; shooting it out makes the car dark', async () => {
        const sim = await boot(1997, { populate: false });
        const { illuminationAt } = await import('../src/heat.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        const { getLamps, shootLamp } = await import('../src/world/lamps.js');
        weather.rain01 = 0;
        weather.overcast01 = 0;
        weather.lightning01 = 0;
        await night(worldClock);

        const l = getLamps();
        const i = 11;
        l.broken[i] = 0;
        const x = l.x[i];
        const y = l.y[i];
        const car = sim.entities.createCar('blitz', x, y, 0, 'player');
        sim.entities.addCar(car);
        car.driver = true;
        car.headlightsOff = true;
        sim.state.player.inCar = car;

        // under the lamp: still lit, however dark the lamps are
        expect(illuminationAt(x, y)).toBeGreaterThan(0.5);
        // shoot it out: the same spot becomes a pocket
        expect(shootLamp(x, y)).toBe(true);
        expect(illuminationAt(x, y)).toBeLessThanOrEqual(0.05);

        // the siren (or turning the lamps back on) floods the car with light again
        car.sirenOn = true;
        expect(illuminationAt(x, y)).toBeGreaterThanOrEqual(0.85);
        car.sirenOn = false;
        car.headlightsOff = false;
        expect(illuminationAt(x, y)).toBeGreaterThanOrEqual(0.85);
        worldClock.override = null;
    });

    it('only the car pool within 240 px gets the self-light, not a crime across the street', async () => {
        const sim = await boot(1997, { populate: false });
        const { illuminationAt, CAR_LIGHT_REACH } = await import('../src/heat.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        const { blastLamps } = await import('../src/world/lamps.js');
        weather.rain01 = 0;
        weather.overcast01 = 0;
        await night(worldClock);
        const spot = await roadSpot(sim);
        blastLamps(spot.x, spot.y, 800);
        const car = sim.entities.createCar('blitz', spot.x, spot.y, 0, 'player');
        sim.entities.addCar(car);
        car.driver = true;
        sim.state.player.inCar = car;
        expect(illuminationAt(spot.x, spot.y)).toBeGreaterThanOrEqual(0.85);
        expect(illuminationAt(spot.x + CAR_LIGHT_REACH + 40, spot.y)).toBeLessThanOrEqual(0.05);
        worldClock.override = null;
    });
});

describe('police sight, stealth cooldown and 911 cover', () => {
    async function nightSetup() {
        const sim = await boot(1997, { populate: false });
        const heat = await import('../src/heat.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        const { blastLamps } = await import('../src/world/lamps.js');
        const spot = await roadSpot(sim);
        const { player, peds, heat: hs } = sim.state;
        weather.rain01 = 0;
        weather.overcast01 = 0;
        weather.lightning01 = 0;
        player.x = spot.x;
        player.y = spot.y;
        player.wanted = 0.5;
        const car = sim.entities.createCar('blitz', spot.x, spot.y, 0, 'player');
        sim.entities.addCar(car);
        car.driver = true;
        car.headlightsOff = true;
        player.inCar = car;
        blastLamps(spot.x, spot.y, 900); // the whole block is dark
        await night(worldClock);
        hs.losTimer = 0;
        return { sim, heat, worldClock, weather, spot, peds, player, hs };
    }

    it('shrinks police sight from 600 px to ~260 px in a dark pocket', async () => {
        const { sim, heat, worldClock, spot, peds, hs } = await nightSetup();
        const { newPed } = await import('../src/ecs/peds.js');
        const cop = (dx) => {
            peds.length = 0;
            peds.push(newPed({ x: spot.x + dx, y: spot.y, angle: 0, speed: 0, role: 'cop', hp: 100, panicTimer: 0 }));
        };

        cop(400);
        hs.losTimer = 0;
        heat.updateHeat(1 / 60);
        expect(hs.seen).toBe(false);
        expect(hs.illum).toBeLessThanOrEqual(0.05);
        expect(hs.vis).toBeCloseTo(0.42 + 0.58 * 0.02, 5);

        cop(200); // inside the shortened range
        hs.losTimer = 0;
        heat.updateHeat(1 / 60);
        expect(hs.seen).toBe(true);

        // daylight: the same 400 px cop has a clear 600 px sight line
        await day(worldClock);
        cop(400);
        hs.losTimer = 0;
        heat.updateHeat(1 / 60);
        expect(hs.illum).toBe(1);
        expect(hs.seen).toBe(true);
        worldClock.override = null;
        peds.length = 0;
        void sim;
    });

    it('runs the unseen timer 1.6x faster in night darkness than in daylight', async () => {
        const { heat, worldClock, peds, player, hs } = await nightSetup();
        peds.length = 0;
        player.wanted = 0.5;
        player.unseenTimer = 0;
        for (let i = 0; i < 60; i++) heat.updateHeat(1 / 60);
        expect(hs.seen).toBe(false);
        expect(player.unseenTimer).toBeGreaterThan(1.5);
        expect(player.unseenTimer).toBeLessThan(1.7);

        await day(worldClock);
        player.unseenTimer = 0;
        hs.losTimer = 0;
        for (let i = 0; i < 60; i++) heat.updateHeat(1 / 60);
        expect(player.unseenTimer).toBeGreaterThan(0.95);
        expect(player.unseenTimer).toBeLessThan(1.05);
        worldClock.override = null;
    });

    it('thunder cover silences 911 calls; rain and the small hours halve them', async () => {
        const sim = await boot(1997, { populate: false });
        const { p911Chance, addCrime } = await import('../src/heat.js');
        const { worldClock } = await import('../src/sim/worldclock.js');
        const { weather } = await import('../src/sim/weather.js');
        const spot = await roadSpot(sim);
        const wreck = { p911: 0.5 };
        weather.rain01 = 0;
        weather.thunderCoverT = 0;
        worldClock.override = 12;
        expect(p911Chance(wreck)).toBe(0.5);
        weather.rain01 = 0.6;
        expect(p911Chance(wreck)).toBeCloseTo(0.275);
        weather.rain01 = 0;
        worldClock.override = 2; // 02:00
        expect(p911Chance(wreck)).toBeCloseTo(0.275);
        weather.thunderCoverT = 1.8; // thunder masks the noise entirely
        expect(p911Chance(wreck)).toBe(0);

        // a wreck in the open under thunder cover draws no heat at all
        worldClock.override = 12;
        sim.state.player.wanted = 0;
        sim.state.heat.cooldowns.wreck = 0;
        addCrime('wreck', { x: spot.x, y: spot.y });
        expect(sim.state.player.wanted).toBe(0);
        weather.thunderCoverT = 0;
        worldClock.override = null;
    });
});
