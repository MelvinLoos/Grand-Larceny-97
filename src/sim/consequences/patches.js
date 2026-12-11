import { TILE, T_ALLEY, T_BLDG, T_GRASS, T_PAVEMENT, MAP_SIZE } from '../../config.js';
import { cars, peds, player } from '../../state.js';
import { bldgMeta, mapGrid, tileDirty, tileType, worldOverlay } from '../../world/grid.js';

// --- WORLD PATCHES (building scars and demolition cut-throughs) ---
// world.json `patches` (and open gates) rewrite a few interior block tiles after the city is built. Rules:
//   - only tile types, a cloned meta and a decal change: roads, water, the road graph, the walk graph and every landmark are
//     never touched, so a patch can be switched off again and the grid is byte-identical to the baseline;
//   - the first time a tile is touched its baseline (type + meta reference) is saved; every sync restores from it first;
//   - a tile turning solid again (a gate closing, a `restored` patch) waits while the player, a car or a ped stands on it.
// Nothing here draws from simRand.

/** @type {Map<number, {type:number, meta:any}>} */
const baseline = new Map();
let appliedSig = '';
let pending = false;

export const baselineOf = (/** @type {number} */ i) => baseline.get(i);
export const patchesPending = () => pending;

/** @type {Map<number,string>} */
let serviceDecals = new Map();

/**
 * Decals that mark a compromised service (not a tile change): tape on a seized safehouse, scorch on a burned one. Same
 * worldOverlay + tileDirty path as a patch, so the ground page, the radar and the fold-out map all show it.
 * @param {Map<number,string>} want tile index -> decal
 */
export function syncServiceDecals(want) {
    let changed = false;
    for (const [i] of serviceDecals) {
        if (want.has(i)) continue;
        worldOverlay.delete(i);
        tileDirty.tiles.add(i);
        changed = true;
    }
    for (const [i, d] of want) {
        if (worldOverlay.get(i) === d) continue;
        worldOverlay.set(i, d);
        tileDirty.tiles.add(i);
        changed = true;
    }
    serviceDecals = new Map(want);
    if (changed) tileDirty.version++;
}

export function resetPatches() {
    serviceDecals = new Map();
    baseline.clear();
    appliedSig = '';
    pending = false;
}

const solidBlocked = (/** @type {number} */ i) => {
    const cx = ((i % MAP_SIZE) + 0.5) * TILE;
    const cy = (Math.floor(i / MAP_SIZE) + 0.5) * TILE;
    const near = (/** @type {{x:number,y:number}} */ o, /** @type {number} */ r) =>
        Math.abs(o.x - cx) < r && Math.abs(o.y - cy) < r;
    if (near(player, TILE / 2 + 18)) return true;
    for (const c of cars) if (c.hp > 0 && near(c, TILE / 2 + 40)) return true;
    for (const p of peds) if (p.hp > 0 && near(p, TILE / 2 + 12)) return true;
    return false;
};

const rectTiles = (/** @type {{x0:number,y0:number,x1:number,y1:number}} */ r) => {
    const out = [];
    for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) out.push(y * MAP_SIZE + x);
    return out;
};

/** Which tiles are in which state for these active patches. `restored` entries go last and drop earlier ones. */
function desiredState(/** @type {any[]} */ active) {
    /** @type {Map<number, {type:number, meta:any, decal:string|null}>} */
    const want = new Map();
    const ordered = [...active.filter((p) => p.mode !== 'restored'), ...active.filter((p) => p.mode === 'restored')];
    for (const p of ordered) {
        for (const i of rectTiles(p.rect)) {
            if (p.mode === 'restored') {
                want.delete(i);
                continue;
            }
            const ty = Math.floor(i / MAP_SIZE);
            const tx = i % MAP_SIZE;
            const base = baseline.get(i) ?? { type: tileType[i], meta: bldgMeta[ty][tx] };
            const kind = base.meta?.kind;
            // defensive: the validator rejects these, the runtime simply refuses to touch them
            if (base.type !== T_BLDG && base.type !== T_GRASS && base.type !== T_PAVEMENT && base.type !== T_ALLEY)
                continue;
            if (kind && kind !== 'building' && p.mode !== 'gate_open') continue; // a gate may breach a compound wing
            const decal = p.decals?.[0] ?? null;
            if (p.mode === 'crater') want.set(i, { type: T_GRASS, meta: null, decal: decal ?? 'scorch' });
            else if (p.mode === 'rubble_alley' || p.mode === 'gate_open')
                want.set(i, { type: T_ALLEY, meta: null, decal: p.mode === 'gate_open' ? null : (decal ?? 'rubble') });
            else if (p.mode === 'construction')
                want.set(i, {
                    type: base.type,
                    meta: base.meta ? { ...base.meta, hoarding: true } : null,
                    decal: decal ?? 'hoarding'
                });
        }
    }
    return want;
}

/**
 * Make the grid show exactly these active patches. `sig` identifies the set (same sig and nothing pending = no work).
 * Returns true when any tile changed.
 * @param {{id:string, mode:string, rect:any, decals?:string[]}[]} active
 */
export function syncPatches(active, sig = active.map((p) => `${p.id}:${p.mode}`).join('|')) {
    if (sig === appliedSig && !pending) return false;
    // capture baselines for everything about to be touched
    for (const p of active) {
        for (const i of rectTiles(p.rect)) {
            if (!baseline.has(i))
                baseline.set(i, { type: tileType[i], meta: bldgMeta[Math.floor(i / MAP_SIZE)][i % MAP_SIZE] });
        }
    }
    const want = desiredState(active);
    pending = false;
    let changed = false;
    for (const [i, base] of baseline) {
        const ty = Math.floor(i / MAP_SIZE);
        const tx = i % MAP_SIZE;
        const w = want.get(i);
        const type = w ? w.type : base.type;
        const meta = w ? w.meta : base.meta;
        const decal = w ? w.decal : null;
        if (tileType[i] !== type && type === T_BLDG && solidBlocked(i)) {
            pending = true; // retry next tick; the signature is not settled until it lands
            continue;
        }
        const was = tileType[i] !== type || bldgMeta[ty][tx] !== meta || worldOverlay.get(i) !== (decal ?? undefined);
        if (!was) continue;
        mapGrid[ty][tx] = type;
        bldgMeta[ty][tx] = meta;
        if (decal) worldOverlay.set(i, decal);
        else worldOverlay.delete(i);
        tileDirty.tiles.add(i);
        changed = true;
    }
    if (!pending) appliedSig = sig;
    if (changed) tileDirty.version++;
    return changed;
}
