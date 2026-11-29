import { MAP_SIZE, TILE, T_PAVEMENT, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
import { audio } from '../sim/audio.js';
import { mapGrid, particles } from '../state.js';

// Streetlights: every third pavement tile that touches a road gets a lamp on the kerb side. Positions are derived from
// the map (seeded and static), so nothing is stored; built on first use. Bullets and explosions break lamps: a
// broken lamp stays dark and its head goes black. No RNG is drawn here, so breaking lamps cannot shift the sim.
let lamps = null;
const isRoad = (t) => t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
const DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
];
export const LAMP_HIT = 14; // world px around the lamp a bullet has to pass to break it

export function getLamps() {
    if (lamps) return lamps;
    const xs = [];
    const ys = [];
    const byTile = new Map(); // tile index -> lamp index
    // Dense O(1) tile lookup for the illumination sweep: -1 = no lamp, otherwise the lamp index
    const byTileArr = new Int32Array(MAP_SIZE * MAP_SIZE).fill(-1);
    for (let ty = 1; ty < MAP_SIZE - 1; ty++)
        for (let tx = 1; tx < MAP_SIZE - 1; tx++) {
            if (mapGrid[ty][tx] !== T_PAVEMENT || (tx + ty) % 3 !== 0) continue;
            for (const [dx, dy] of DIRS)
                if (isRoad(mapGrid[ty + dy][tx + dx])) {
                    const key = ty * MAP_SIZE + tx;
                    byTile.set(key, xs.length);
                    byTileArr[key] = xs.length;
                    xs.push((tx + 0.5 + dx * 0.38) * TILE);
                    ys.push((ty + 0.5 + dy * 0.38) * TILE);
                    break;
                }
        }
    lamps = {
        x: Float32Array.from(xs),
        y: Float32Array.from(ys),
        count: xs.length,
        byTile,
        byTileArr,
        broken: new Uint8Array(xs.length)
    };
    return lamps;
}

// A new city (same seed or not) starts with every lamp whole
export function resetLamps() {
    lamps = null;
}

function snuff(l, i) {
    l.broken[i] = 1;
    // a fixed ring of sparks (no RNG)
    for (let k = 0; k < 6; k++) {
        const a = k * 1.047;
        particles.spawn(
            l.x[i],
            l.y[i],
            Math.cos(a) * (90 + (k % 3) * 40),
            Math.sin(a) * (90 + (k % 3) * 40),
            2,
            '#ffd86b',
            0.3,
            0.3
        );
    }
    audio.impact(l.x[i], l.y[i], 'metal');
}

// A bullet at (x, y): breaks the lamp in this tile if it passes close enough. It does not stop the bullet.
export function shootLamp(x, y) {
    const l = getLamps();
    const i = l.byTile.get(Math.floor(y / TILE) * MAP_SIZE + Math.floor(x / TILE));
    if (i === undefined || l.broken[i]) return false;
    if (Math.hypot(l.x[i] - x, l.y[i] - y) > LAMP_HIT) return false;
    snuff(l, i);
    return true;
}

// An explosion breaks every lamp inside `radius`
export function blastLamps(x, y, radius) {
    const l = getLamps();
    let n = 0;
    for (let i = 0; i < l.count; i++)
        if (!l.broken[i] && Math.hypot(l.x[i] - x, l.y[i] - y) < radius) {
            snuff(l, i);
            n++;
        }
    return n;
}
