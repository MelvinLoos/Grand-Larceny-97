import {
    MAP_SIZE,
    TILE_PROPS,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_ROAD_H,
    T_ROAD_V,
    T_ROAD_X,
    T_WATER
} from '../../src/config.js';
import { DISTRICTS, districtAtTile } from '../../src/districts.js';
import { buildCity } from '../../src/city.js';
import { seed } from '../../src/sim/rng.js';
import { baselineOf } from '../../src/sim/consequences/patches.js';
import { consequenceWorld as buildConsequenceWorld, setBaselineReader } from '../../src/world/services.js';
import { isRoadTileType } from '../../src/world/lanes.js';
import { highway, mapGrid } from '../../src/world/grid.js';

// --- THE DETERMINISTIC WORLD, FOR NODE ---
// The one place a plain-Node process builds the game's city: the same `seed(1997); buildCity()` the Studio canvas runs in
// the browser, so a tile here is the tile the player sees. Used by the validator's placement warnings (scripts/missions-
// graph.mjs, the Vite plugin, the MCP server). Lazy: nothing is built until a tile is first asked for.

export const WORLD_SEED = 1997;
let built = false;
export function ensureCity() {
    if (built) return;
    seed(WORLD_SEED);
    buildCity();
    built = true;
}

const TERRAIN = {
    [T_WATER]: 'water',
    [T_GRASS]: 'grass',
    [T_PAVEMENT]: 'pavement',
    [T_ROAD_H]: 'road',
    [T_ROAD_V]: 'road',
    [T_ROAD_X]: 'intersection',
    [T_BLDG]: 'building',
    [T_ALLEY]: 'alley',
    [T_BAY]: 'bay',
    [T_RAMP]: 'ramp'
};

export const inMap = (tx, ty) =>
    Number.isInteger(tx) && Number.isInteger(ty) && tx >= 0 && ty >= 0 && tx < MAP_SIZE && ty < MAP_SIZE;
export const boroughAt = (tx, ty) => DISTRICTS[districtAtTile(tx, ty)].id;

/**
 * What a tile is, or null off the map.
 *   solid    water or building: nothing stands or drives here
 *   walkable on foot (any non-solid tile)
 *   drivable the player can take a car there (TILE_PROPS.drivableByPlayer: roads, lots, alleys, bays, ramps, grass...)
 *   road     an AI traffic lane (roads and intersections only): not the same as drivable
 */
export function tileInfo(tx, ty) {
    if (!inMap(tx, ty)) return null;
    ensureCity();
    const t = mapGrid[ty][tx];
    const p = TILE_PROPS[t];
    return {
        tx,
        ty,
        terrain: TERRAIN[t] ?? `t${t}`,
        solid: p.solid,
        walkable: !p.solid,
        drivable: !p.solid && p.drivableByPlayer,
        road: isRoadTileType(t),
        highway: highway[ty * MAP_SIZE + tx] === 1,
        borough: boroughAt(tx, ty)
    };
}

/** The `world.tileAt` the validator takes: only the booleans it reasons about. */
export function tileAt(tx, ty) {
    const i = tileInfo(tx, ty);
    return i && { solid: i.solid, walkable: i.walkable, drivable: i.drivable, road: i.road };
}

/** What the world / favor rule checks need to know about the built city (services, compounds, tile facts...). */
export function consequenceWorld() {
    ensureCity();
    setBaselineReader(baselineOf); // geometry checks always see the unpatched city, even under a Simulate Flags preview
    return buildConsequenceWorld();
}
