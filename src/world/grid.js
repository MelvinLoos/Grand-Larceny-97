import { DISTRICT_SPLIT, MAP_SIZE, T_WATER } from '../config.js';
import { addBuilding, removeBuilding, resetBuildings } from './buildings.js';

// Flat, cache-friendly per-tile storage (row-major i = ty * MAP_SIZE + tx). The legacy 2D accessors stay valid:
// mapGrid[ty][tx] reads and writes straight through typed row views, bldgMeta[ty][tx] is a facade over the
// BuildingRegistry (plus the tiny bridge / ramp / gap markers).
const N = MAP_SIZE * MAP_SIZE;

export const tileType = new Uint8Array(N); // T_* tile type
export const district = new Uint8Array(N); // district id (0 downtown, 1 parkside, 2 midtown, 3 harbor)
export const buildingId = new Uint16Array(N); // BuildingRegistry row, 0 = none
export const zProfile = new Uint8Array(N); // how surfaceAt shapes the tile height
export const Z = { FLAT: 0, DECK: 1, RAMP_W: 2, RAMP_E: 3, GAP: 4 };

// Kerb paint on pavement tiles: which stripe scheme, and which tile edge it sits on (DIR_VECS: 0 E, 1 S, 2 W, 3 N).
// Written by buildCity for the hospital / precinct aprons; the ground bake reads it, nothing else does.
export const CURB = { NONE: 0, ER: 1, POOL: 2 };
export const curb = new Uint8Array(N);
export const curbSide = new Uint8Array(N);

export const mapGrid = Array.from({ length: MAP_SIZE }, (_, y) => tileType.subarray(y * MAP_SIZE, (y + 1) * MAP_SIZE));
export const bldgMeta = Array.from({ length: MAP_SIZE }, () => new Array(MAP_SIZE).fill(null));

// Everything back to open sea
export function resetGrid() {
    tileType.fill(T_WATER);
    buildingId.fill(0);
    zProfile.fill(Z.FLAT);
    curb.fill(CURB.NONE);
    curbSide.fill(0);
    resetBuildings();
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            bldgMeta[ty][tx] = null;
            district[ty * MAP_SIZE + tx] = (tx >= DISTRICT_SPLIT ? 1 : 0) + (ty >= DISTRICT_SPLIT ? 2 : 0);
        }
}

// Sets (or clears, with null) what stands on a tile. Buildings and containers become registry rows; bridge, ramp and
// gap markers become a zProfile value. The facade keeps handing out the very same meta object.
export function setMeta(tx, ty, meta) {
    const i = ty * MAP_SIZE + tx;
    removeBuilding(buildingId[i]);
    buildingId[i] = 0;
    zProfile[i] = Z.FLAT;
    bldgMeta[ty][tx] = meta;
    if (!meta) return;
    if (meta.kind === 'building' || meta.kind === 'container' || meta.kind === 'hospital' || meta.kind === 'precinct')
        buildingId[i] = addBuilding(meta, tx, ty);
    else if (meta.kind === 'bridge') zProfile[i] = Z.DECK;
    else if (meta.kind === 'ramp') zProfile[i] = meta.west ? Z.RAMP_W : Z.RAMP_E;
    else if (meta.kind === 'gap') zProfile[i] = Z.GAP;
}
