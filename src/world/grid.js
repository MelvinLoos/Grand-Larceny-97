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
export const CURB = { NONE: 0, ER: 1, POOL: 2, FIRE: 3 };
export const curb = new Uint8Array(N);
export const curbSide = new Uint8Array(N);

// Purpose-built lot art on the compound aprons (PR 13b): the ER forecourt and the precinct impound yard. Purely
// cosmetic - the tile type is untouched, so walkGraph, ped spawns and the golden run keep their exact shape.
// `apronSide` is the DIR_VECS index of the flush drive-out edge (the side with no kerb / sidewalk rim).
export const APRON = {
    NONE: 0,
    PLAZA: 1, // clean plaza at a RESPAWN entrance (no tarmac)
    ER_BAY: 2, // red/white ER ambulance box under PARKED_CAR
    ER_LANE: 3, // red cross drop-off lane in front of the ER wing
    ER_DRIVE: 4, // ambulance drive-in to the avenue
    IMPOUND_SLOT: 5, // stall box under IMPOUND_SLOT
    IMPOUND_BAY: 6, // stall box under the police cruiser
    IMPOUND_LANE: 7, // yard lane: hazard hatching, IMPOUND stencil
    FIRE_APRON: 8, // firehouse forecourt: KEEP CLEAR / FD diagonal hatching, drive-out pad
    FIRE_BAY: 9, // firehouse firetruck stall box, open to the street
    LOT_DOWNTOWN: 10, // PR 22 open-air surface lot: painted asphalt + white stalls
    LOT_PARKSIDE: 11,
    LOT_MIDTOWN: 12,
    LOT_HARBOR: 13,
    HWY_PASS: 14, // beltway passing lane: asphalt + dashed markings under a T_ALLEY tile (player-only, never walked)
    HWY_REFUGE: 15 // beltway median refuge: hatched pedestrian crossing / player shortcut between the two tracks
};
export const apron = new Uint8Array(N);
export const apronSide = new Uint8Array(N);
// Beltway mask (1 = a highway track, pass lane or deck tile). Written by the city generator, read by speed tables,
// signals, the minimap road class and the renderer; empty until the beltway is stamped.
export const highway = new Uint8Array(N);
export const isHighwayTile = (tx, ty) =>
    tx >= 0 && ty >= 0 && tx < MAP_SIZE && ty < MAP_SIZE && highway[ty * MAP_SIZE + tx] === 1;
// Lots are painted per tile but read as one pad: adjacent tiles of the same group share a seamless edge (no concrete
// cross cutting through the middle of a 2x2 yard). PLAZA belongs to no group - it is pavement, not tarmac.
export const apronGroup = (v) =>
    v >= APRON.ER_BAY && v <= APRON.ER_DRIVE
        ? 1
        : v >= APRON.IMPOUND_SLOT && v <= APRON.IMPOUND_LANE
          ? 2
          : v >= APRON.FIRE_APRON && v <= APRON.FIRE_BAY
            ? 3
            : v >= APRON.LOT_DOWNTOWN && v <= APRON.LOT_HARBOR
              ? 4 + (v - APRON.LOT_DOWNTOWN) // one seamless group per district lot
              : 0;
export const isParkingApron = (v) => v >= APRON.LOT_DOWNTOWN && v <= APRON.LOT_HARBOR;

export const mapGrid = Array.from({ length: MAP_SIZE }, (_, y) => tileType.subarray(y * MAP_SIZE, (y + 1) * MAP_SIZE));
export const bldgMeta = Array.from({ length: MAP_SIZE }, () => new Array(MAP_SIZE).fill(null));

// World-rule scars (src/sim/consequences/patches.js): tiles whose type changed after the build, and the decal each shows.
// `version` moves on every change; the ground pages, roof cache and the radar/map bake poll it. Empty in a new game.
export const tileDirty = { version: 0, tiles: new Set() };
export const worldOverlay = new Map(); // tile index -> 'scorch' | 'rubble' | 'tape' | 'hoarding'

// Everything back to open sea
export function resetGrid() {
    tileDirty.tiles.clear();
    worldOverlay.clear();
    tileType.fill(T_WATER);
    buildingId.fill(0);
    zProfile.fill(Z.FLAT);
    curb.fill(CURB.NONE);
    curbSide.fill(0);
    apron.fill(APRON.NONE);
    apronSide.fill(0);
    highway.fill(0);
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
    if (
        meta.kind === 'building' ||
        meta.kind === 'container' ||
        meta.kind === 'hospital' ||
        meta.kind === 'precinct' ||
        meta.kind === 'firehouse' ||
        meta.kind === 'gun_shop' ||
        meta.kind === 'store' ||
        meta.kind === 'mall' ||
        meta.kind === 'bank'
    )
        buildingId[i] = addBuilding(meta, tx, ty);
    else if (meta.kind === 'bridge') zProfile[i] = Z.DECK;
    else if (meta.kind === 'ramp') zProfile[i] = meta.west ? Z.RAMP_W : Z.RAMP_E;
    else if (meta.kind === 'gap') zProfile[i] = Z.GAP;
}
