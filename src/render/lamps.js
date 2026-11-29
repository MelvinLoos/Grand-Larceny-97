import { MAP_SIZE, TILE, T_PAVEMENT, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
import { mapGrid } from '../state.js';

// Streetlight positions: every third pavement tile that touches a road gets a lamp on the kerb side. Derived from the
// map (seeded and static), so nothing is stored; built on first use.
let lamps = null;
const isRoad = (t) => t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
const DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
];

export function getLamps() {
    if (lamps) return lamps;
    const xs = [];
    const ys = [];
    for (let ty = 1; ty < MAP_SIZE - 1; ty++)
        for (let tx = 1; tx < MAP_SIZE - 1; tx++) {
            if (mapGrid[ty][tx] !== T_PAVEMENT || (tx + ty) % 3 !== 0) continue;
            for (const [dx, dy] of DIRS)
                if (isRoad(mapGrid[ty + dy][tx + dx])) {
                    xs.push((tx + 0.5 + dx * 0.38) * TILE);
                    ys.push((ty + 0.5 + dy * 0.38) * TILE);
                    break;
                }
        }
    lamps = { x: Float32Array.from(xs), y: Float32Array.from(ys), count: xs.length };
    return lamps;
}
