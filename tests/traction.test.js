import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// A fresh sim, the player in a car at the start of a long straight road, wetness pinned
async function onRoad(wet) {
    const sim = await boot(1997, { populate: false });
    const { weather } = await import('../src/sim/weather.js');
    const { T_ROAD_H, T_ROAD_X, TILE, MAP_SIZE } = sim.config;
    const road = (t) => t === T_ROAD_H || t === T_ROAD_X;
    const { mapGrid, player, keys } = sim.state;
    let found = null;
    for (let ty = 0; ty < MAP_SIZE && !found; ty++)
        for (let tx = 0; tx < MAP_SIZE - 7; tx++) {
            let n = 0;
            while (n < 7 && road(mapGrid[ty][tx + n])) n++;
            if (n === 7) {
                found = { x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE };
                break;
            }
        }
    expect(found).not.toBeNull();
    const c = sim.entities.createCar('cabbie', found.x, found.y, 0, 'player');
    sim.entities.addCar(c);
    c.driver = true;
    player.inCar = c;
    player.x = c.x;
    player.y = c.y;
    c.vx = 300;
    weather.override = 0;
    weather.wet01 = wet;
    for (const k of Object.keys(keys)) delete keys[k];
    keys['KeyS'] = true; // brake / reverse
    return { sim, c, weather, found, start: c.x };
}

// How far the car travels before it has slowed to a crawl
async function stoppingDistance(wet) {
    const { sim, c, weather, start } = await onRoad(wet);
    let i = 0;
    for (; i < 600 && Math.hypot(c.vx, c.vy) > 8; i++) {
        weather.wet01 = wet; // keep the pinned wetness (update() dries it slowly)
        sim.tick(1);
    }
    expect(i).toBeLessThan(600);
    return c.x - start;
}

describe('wet roads', () => {
    it('traction is 1 off the road and when dry, 0.55 on a soaked road', async () => {
        const sim = await boot(1997, { populate: false });
        const { tractionAt, slideGrip } = await import('../src/sim/traction.js');
        const { weather } = await import('../src/sim/weather.js');
        const { isBridgeTile } = await import('../src/river.js');
        const { T_ROAD_H, T_GRASS, TILE, MAP_SIZE } = sim.config;
        const find = (t) => {
            for (let ty = 0; ty < MAP_SIZE; ty++)
                for (let tx = 0; tx < MAP_SIZE; tx++)
                    if (sim.state.mapGrid[ty][tx] === t && !(t === T_ROAD_H && isBridgeTile(tx, ty)))
                        return [(tx + 0.5) * TILE, (ty + 0.5) * TILE];
        };
        const [rx, ry] = find(T_ROAD_H);
        const [gx, gy] = find(T_GRASS);
        weather.wet01 = 0;
        expect(tractionAt(rx, ry)).toBe(1);
        weather.wet01 = 1;
        expect(tractionAt(rx, ry)).toBeCloseTo(0.55);
        expect(tractionAt(gx, gy)).toBe(1);
        expect(slideGrip(0.91, 1)).toBe(0.91);
        expect(slideGrip(0.91, 0.55)).toBeLessThan(0.86);
        weather.wet01 = 0;
    });

    it('soaked steel bridge decks lose 58% grip (0.42), slicker than asphalt', async () => {
        const sim = await boot(1997, { populate: false });
        const { tractionAt, WET_BRIDGE_GRIP_LOSS } = await import('../src/sim/traction.js');
        const { isBridgeTile } = await import('../src/river.js');
        const { weather } = await import('../src/sim/weather.js');
        const { TILE, MAP_SIZE } = sim.config;
        let spot = null;
        for (let ty = 0; ty < MAP_SIZE && !spot; ty++)
            for (let tx = 0; tx < MAP_SIZE; tx++)
                if (isBridgeTile(tx, ty)) {
                    spot = [(tx + 0.5) * TILE, (ty + 0.5) * TILE];
                    break;
                }
        expect(spot).not.toBeNull();
        expect(WET_BRIDGE_GRIP_LOSS).toBe(0.58);
        weather.wet01 = 0;
        expect(tractionAt(spot[0], spot[1])).toBe(1);
        weather.wet01 = 1;
        expect(tractionAt(spot[0], spot[1])).toBeCloseTo(0.42);
        weather.wet01 = 0.5;
        expect(tractionAt(spot[0], spot[1])).toBeCloseTo(1 - 0.58 * 0.5);
        weather.wet01 = 0;
    });

    it('the player needs at least 1.6x the distance to stop on a soaked road', async () => {
        const dry = await stoppingDistance(0);
        const wet = await stoppingDistance(1);
        expect(dry).toBeGreaterThan(20);
        expect(wet / dry).toBeGreaterThan(1.6);
        expect(wet / dry).toBeLessThan(2.1);
    });

    it('a partly wet road is in between', async () => {
        const dry = await stoppingDistance(0);
        const half = await stoppingDistance(0.5);
        const wet = await stoppingDistance(1);
        expect(half).toBeGreaterThan(dry * 1.15);
        expect(half).toBeLessThan(wet);
    });

    it('AI cars also brake later and slide more on a soaked road, and are unchanged when dry', async () => {
        const speedAfter = async (wet) => {
            const { c, weather } = await onRoad(wet);
            const { driveAICarToward } = await import('../src/ai.js');
            for (let i = 0; i < 25; i++) {
                weather.wet01 = wet;
                driveAICarToward(c, c.x + 1000, c.y, 0, 1 / 60); // asked to stop
            }
            return Math.hypot(c.vx, c.vy);
        };
        const dry = await speedAfter(0);
        const wet = await speedAfter(1);
        expect(wet).toBeGreaterThan(dry * 1.15);
    });
});
