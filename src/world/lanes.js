import { EXPRESSWAY_ROW, MAP_SIZE, TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
import { mapGrid } from './grid.js';

// Road lane geometry shared by the traffic AI, the road graph and the city generator.
export const LANE_OFFSET = 31; // Centers vehicles inside each 62px asphalt lane (between 10px curb and 72px divider)
// Cardinal directions: 0 = East (+X), 1 = South (+Y), 2 = West (-X), 3 = North (-Y)
export const DIR_VECS = [
    { dx: 1, dy: 0, ang: 0 },
    { dx: 0, dy: 1, ang: Math.PI * 0.5 },
    { dx: -1, dy: 0, ang: Math.PI },
    { dx: 0, dy: -1, ang: -Math.PI * 0.5 }
];

export function isRoadTileType(t) {
    return t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
}

export function isRoadCell(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return false;
    return isRoadTileType(mapGrid[ty][tx]);
}

// One injective key per tile, for junction bookkeeping (traffic AI turn memory, the signal table). This used to be a
// hardcoded `tx * 100 + ty`, which silently capped the grid at 99 tiles; the stride form scales with MAP_SIZE.
// Callers only ever compare keys for equality, so the encoding itself is free to change.
export const junctionKey = (tx, ty) => ty * MAP_SIZE + tx;

// Ambient cruise multiplier for a road tile. The Crosstown Expressway and the coastal arterial ring are built to be
// driven: long uninterrupted links, no kerbside parking, a sparse junction rhythm. Traffic opens up there instead of
// crawling, which is what makes the fast archetypes (unicorn, streetbike) worth owning.
export function speedMulAt(tx, ty) {
    if (EXPRESSWAY_ROW >= 0 && ty === EXPRESSWAY_ROW) return 1.35;
    if (tx === 2 || tx === MAP_SIZE - 2 || ty === 2 || ty === MAP_SIZE - 2) return 1.2;
    return 1;
}

// Returns the right-hand traffic lane coordinate for a given tile & cardinal direction
export function getLaneCoord(tileIdx, dir) {
    const center = (tileIdx + 0.5) * TILE;
    if (dir === 0) return center + LANE_OFFSET; // Eastbound -> South half of road
    if (dir === 2) return center - LANE_OFFSET; // Westbound -> North half of road
    if (dir === 1) return center - LANE_OFFSET; // Southbound -> West half of road
    return center + LANE_OFFSET; // Northbound -> East half of road
}
