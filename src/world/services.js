import {
    CAR_TYPES,
    MAP_SIZE,
    TILE,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_WATER,
    blockOrigin
} from '../config.js';
import { COMPOUNDS, PARKING_LOTS } from '../city.js';
import { districtAtTile } from '../districts.js';
import { RIVER } from '../river.js';
import { SAFEHOUSE_DEFS } from '../safehouses.js';
import { SHOP_DEFS } from '../interiors.js';
import { BOROUGHS } from '../sim/consequences/schema.js';
import { payphoneSpotId, resolveLocation } from '../sim/missions/spots.js';
import { bays, bldgMeta, mapGrid, payphones } from '../state.js';
import { highway } from './grid.js';
import { isRoadTileType } from './lanes.js';

// --- WORLD SERVICE CATALOGUE (read-only) ---
// The ids a world.json / favors.json rule may point at, and what the geometry check needs to know about a tile. All of
// it is derived from the built city on demand: nothing is added to LANDMARKS or to a bay (tests/world.test.js hashes
// both), and nothing here mutates the grid. Call it after buildCity().
//
//   safehouse:<sh-id>      the four safehouses (same ids as the `safehouse:` mission spots)
//   bay:<kind>-<borough>   Spray-B-Gone, bomb shop and the Harbor export bay
//   shop:<id>              the Ammo-Rama gun shops
//   compound:<id>          hospitals, precincts, firehouses
//   bridge:<row>           the bascule bridges
//   lot:<id>               the surface parking lots

export const boroughOf = (/** @type {number} */ tx, /** @type {number} */ ty) => BOROUGHS[districtAtTile(tx, ty)];

/** Every service a serviceRule can target. */
export function serviceCatalogue() {
    const out = [];
    for (const d of SAFEHOUSE_DEFS) {
        const [tx, ty] = d.tiles[0];
        out.push({ id: `safehouse:${d.id}`, kind: 'safehouse', borough: boroughOf(tx, ty), label: d.name, tx, ty });
    }
    for (const b of bays) {
        out.push({
            id: `bay:${b.type}-${boroughOf(b.tx, b.ty)}`,
            kind: b.type,
            borough: boroughOf(b.tx, b.ty),
            label: `${b.type} bay`,
            tx: b.tx,
            ty: b.ty
        });
    }
    for (const s of SHOP_DEFS.filter((x) => x.kind === 'gun_shop')) {
        const [tx, ty] = s.tiles[0];
        out.push({ id: `shop:${s.id}`, kind: 'gun', borough: boroughOf(tx, ty), label: s.name, tx, ty });
    }
    return out;
}

export function compoundCatalogue() {
    return COMPOUNDS.map((c) => {
        const tx = blockOrigin(c.bx);
        const ty = blockOrigin(c.by);
        return { id: c.id, kind: c.kind, label: c.name, tx, ty, borough: boroughOf(tx, ty) };
    });
}

export function bridgeCatalogue() {
    // a bridge belongs to the east bank: that is where the Harbor / Parkside blocks it serves sit
    return RIVER.bridges.map((row) => ({
        id: `bridge:${row}`,
        row,
        label: `bascule at y=${row}`,
        borough: boroughOf(50, row)
    }));
}

export function lotCatalogue() {
    return PARKING_LOTS.map((l) => ({
        id: `lot:${l.id}`,
        label: l.id,
        rect: l.tiles,
        mouth: l.mouth,
        borough: boroughOf(l.tiles[0], l.tiles[1])
    }));
}

export function payphoneCatalogue() {
    return payphones
        .map((p) => ({ id: payphoneSpotId(p), label: p.label, tx: Math.floor(p.x / TILE), ty: Math.floor(p.y / TILE) }))
        .filter((p) => p.id);
}

export const vehicleModels = () => Object.keys(CAR_TYPES);

const TERRAIN = new Map([
    [T_WATER, 'water'],
    [T_GRASS, 'grass'],
    [T_PAVEMENT, 'pavement'],
    [T_BLDG, 'bldg'],
    [T_ALLEY, 'alley'],
    [T_BAY, 'bay'],
    [T_RAMP, 'ramp']
]);

/** Reads the unpatched value of a tile while patches are applied (set by consequences/patches.js; null = grid is pristine). */
let baselineReader = /** @type {null | ((i:number) => {type:number, meta:any} | undefined)} */ (null);
export function setBaselineReader(fn) {
    baselineReader = fn;
}

// A stable small id per meta object, so "the same building mass" can be compared across tiles (0 = none).
const metaIds = new WeakMap();
let nextMetaId = 1;
const metaId = (meta) => (meta ? (metaIds.get(meta) ?? (metaIds.set(meta, nextMetaId), nextMetaId++)) : 0);

let cache = /** @type {null | {lots: Set<number>, phones: Set<number>, entrances: Map<number,string>}} */ (null);
function index() {
    if (cache) return cache;
    const lots = new Set();
    for (const l of PARKING_LOTS) {
        const [x0, y0, x1, y1] = l.tiles;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) lots.add(y * MAP_SIZE + x);
    }
    const phones = new Set(payphones.map((p) => Math.floor(p.y / TILE) * MAP_SIZE + Math.floor(p.x / TILE)));
    const entrances = new Map(serviceCatalogue().map((s) => [s.ty * MAP_SIZE + s.tx, s.id]));
    cache = { lots, phones, entrances };
    return cache;
}
/** Forget the derived index (the city was rebuilt). */
export const resetServiceIndex = () => {
    cache = null;
};

/**
 * What the patch geometry check (consequences/evaluate.js `patchTileVerdict`) needs to know about a tile. Always the
 * baseline tile: when a Simulate Flags preview has patched the grid, the saved baseline is what is described.
 * @returns {import('../sim/consequences/evaluate.js').TileFacts}
 */
export function tileFacts(/** @type {number} */ tx, /** @type {number} */ ty) {
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return { terrain: 'off' };
    const i = ty * MAP_SIZE + tx;
    const base = baselineReader?.(i);
    const t = base ? base.type : mapGrid[ty][tx];
    const meta = base ? base.meta : bldgMeta[ty][tx];
    const idx = index();
    return {
        terrain: isRoadTileType(t) ? 'road' : (TERRAIN.get(t) ?? 'water'),
        highway: highway[i] === 1,
        ring: tx <= 1 || ty <= 1 || tx >= MAP_SIZE - 2 || ty >= MAP_SIZE - 2,
        kind: meta?.kind ?? null,
        fp: !!meta?.fp,
        bid: metaId(meta),
        lot: idx.lots.has(i),
        payphone: idx.phones.has(i),
        entrance: idx.entrances.get(i) ?? null
    };
}

/** The tile a LocationRef resolves to (a rect: its centre), or null. */
export function locTile(/** @type {any} */ ref) {
    const p = resolveLocation(ref);
    return p ? { tx: Math.floor(p.x / TILE), ty: Math.floor(p.y / TILE) } : null;
}

/** Everything the validator's `world` needs for the consequence checks, plain data. */
export function consequenceWorld() {
    return {
        tileFacts,
        locTile,
        services: serviceCatalogue(),
        compounds: compoundCatalogue(),
        bridges: bridgeCatalogue(),
        lots: lotCatalogue(),
        payphones: payphoneCatalogue(),
        vehicleModels: vehicleModels()
    };
}
