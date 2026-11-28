import { MAP_SIZE, TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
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

// Returns the right-hand traffic lane coordinate for a given tile & cardinal direction
export function getLaneCoord(tileIdx, dir) {
    const center = (tileIdx + 0.5) * TILE;
    if (dir === 0) return center + LANE_OFFSET; // Eastbound -> South half of road
    if (dir === 2) return center - LANE_OFFSET; // Westbound -> North half of road
    if (dir === 1) return center - LANE_OFFSET; // Southbound -> West half of road
    return center + LANE_OFFSET; // Northbound -> East half of road
}
