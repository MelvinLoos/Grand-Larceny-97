import { MAP_SIZE } from '../config.js';

// BarrierTable: low barriers (seawalls, ladders, bollards, bridge rails, sawhorses) as typed columns, indexed per
// tile by a CSR (tileStart / order). Callers still get a barrier object with the old field names: a cached handle
// whose getters read the columns, so `b.broken = true` writes the flag bit.
export const BKIND = [
    'wall',
    'ladder',
    'bollard',
    'rail',
    'sawhorse',
    'fence',
    'gate',
    'glass',
    'counter',
    'atrium',
    'vault_door',
    'signal', // PR 22.4 breakable road-side traffic-signal post: one bold beacon, standing art drawn in the scene pass
    'wheelstop', // concrete lot wheel stop: low, solid, not breakable
    'parapet' // garage deck edge / ramp rail / under-ramp wall (world/garages.js): concrete, solid, not breakable
];
export const F_BREAKABLE = 1;
export const F_CLIMB = 2;
export const F_BROKEN = 4;
export const F_OPEN = 8; // a dynamic gate retracted out of the way (NOT smashed: heals nowhere, never re-baked by updateRiver)
const NO_DIR = 255;
const MAX = 12288; // ~2.6x the 60-tile city: signals dominate the count
export const BARRIER_MAX = MAX; // capacity of the table (world.js asserts it is never reached)

export const barrierTable = {
    x0: new Float32Array(MAX),
    y0: new Float32Array(MAX),
    x1: new Float32Array(MAX),
    y1: new Float32Array(MAX),
    kind: new Uint8Array(MAX),
    top: new Uint8Array(MAX), // height in px
    dir: new Uint8Array(MAX), // side of the tile facing the water, NO_DIR when n/a
    flags: new Uint8Array(MAX),
    tile: new Uint16Array(MAX),
    link: new Uint16Array(MAX), // partner id + 1 (0 = none): a two-tile gate smashes and heals as one
    level: new Uint8Array(MAX), // stacked floor it stands on (world/levels.js): 0 = the ground plane
    count: 0,
    tileStart: new Uint16Array(MAP_SIZE * MAP_SIZE + 1),
    order: new Uint16Array(MAX) // barrier ids grouped by tile
};
const T = barrierTable;

// Tiles whose baked ground page must be re-drawn because a barrier broke (or healed): the renderer drains this,
// which is why the gate disappears from the asphalt the frame it is smashed without any per-frame draw cost.
const DIRTY_MAX = 64;
export const barrierDirty = { tiles: new Uint16Array(DIRTY_MAX), n: 0, version: 0 };
function markDirty(tile) {
    if (barrierDirty.n < DIRTY_MAX) barrierDirty.tiles[barrierDirty.n++] = tile; // drained every frame
    barrierDirty.version++;
}

// Public form for callers that change baked ground art without touching a barrier (a shop's steel shutter rolling
// down/up). Same dirty list / version handshake the Pixi ground pass already drains.
export function markDirtyTile(tile) {
    markDirty(tile);
}

class Barrier {
    constructor(id) {
        this.id = id;
    }
    get x0() {
        return T.x0[this.id];
    }
    get y0() {
        return T.y0[this.id];
    }
    get x1() {
        return T.x1[this.id];
    }
    get y1() {
        return T.y1[this.id];
    }
    get kind() {
        return BKIND[T.kind[this.id]];
    }
    get top() {
        return T.top[this.id];
    }
    get level() {
        return T.level[this.id];
    }
    get d() {
        const d = T.dir[this.id];
        return d === NO_DIR ? undefined : d;
    }
    get tx() {
        return T.tile[this.id] % MAP_SIZE;
    }
    get ty() {
        return (T.tile[this.id] / MAP_SIZE) | 0;
    }
    get breakable() {
        return (T.flags[this.id] & F_BREAKABLE) !== 0;
    }
    get climb() {
        return (T.flags[this.id] & F_CLIMB) !== 0;
    }
    get broken() {
        return (T.flags[this.id] & F_BROKEN) !== 0;
    }
    // A gate that is merely retracted (bascule crossing arm, Ro-Ro berth arm). Passable exactly like a smashed
    // barrier, but it is not `broken`: updateRiver never heals it and audio.crash/score never treat it as a smash.
    get open() {
        return (T.flags[this.id] & F_OPEN) !== 0;
    }
    set open(v) {
        const id = this.id;
        if (v) {
            if (T.flags[id] & F_OPEN) return;
            T.flags[id] |= F_OPEN;
        } else {
            if (!(T.flags[id] & F_OPEN)) return;
            T.flags[id] &= ~F_OPEN;
        }
        markDirty(T.tile[id]);
    }
    // Linked halves (a two-tile gate) always share their state, so smashing either end opens the whole mouth and the
    // distance heal cannot resurrect half a gate. Both tiles go to the dirty list for the ground-page re-bake.
    set broken(v) {
        const id = this.id;
        if (v) {
            if (T.flags[id] & F_BROKEN) return;
            T.flags[id] |= F_BROKEN;
            markDirty(T.tile[id]);
            const p = T.link[id];
            if (p) handles[p - 1].broken = true;
        } else {
            if (!(T.flags[id] & F_BROKEN)) return;
            T.flags[id] &= ~F_BROKEN;
            markDirty(T.tile[id]);
            const p = T.link[id];
            if (p) handles[p - 1].broken = false;
        }
    }
}

const handles = [];
const tileLists = new Map(); // tile index -> cached array of handles (built once after finalize)

export function resetBarriers() {
    T.count = 0;
    handles.length = 0;
    tileLists.clear();
    T.tileStart.fill(0);
    T.link.fill(0);
    barrierDirty.n = 0;
    barrierDirty.version = 0;
}

// Binds two barriers (the halves of one gate) so breaking/healing either one does the same to the other
export function linkBarriers(a, b) {
    T.link[a.id] = b.id + 1;
    T.link[b.id] = a.id + 1;
}

/**
 * Adds one collision barrier. `d` names the facing direction and `dirs` carries every approach a merged
 * signal housing serves (annotation only — no geometry, nothing the physics reads).
 *
 * @param {number} tx
 * @param {number} ty
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {string} kind
 * @param {number} top
 * @param {{ breakable?: boolean, climb?: boolean, d?: number, dirs?: number[], level?: number }} [opts]
 */
export function addBarrier(
    tx,
    ty,
    x0,
    y0,
    x1,
    y1,
    kind,
    top,
    { breakable = false, climb = false, d, dirs, level = 0 } = {}
) {
    const id = T.count++;
    if (id >= MAX) throw new Error('BarrierTable full');
    T.x0[id] = x0;
    T.y0[id] = y0;
    T.x1[id] = x1;
    T.y1[id] = y1;
    T.kind[id] = BKIND.indexOf(kind);
    T.top[id] = top;
    T.dir[id] = d === undefined ? NO_DIR : d;
    T.flags[id] = (breakable ? F_BREAKABLE : 0) | (climb ? F_CLIMB : 0);
    T.tile[id] = ty * MAP_SIZE + tx;
    T.level[id] = level;
    handles.push(new Barrier(id));
    const h = handles[id];
    // PR 22.5: a merged signal housing serves every approach whose lens shares that corner, so it carries the list
    // (annotation only: no geometry, no flags, nothing the physics reads)
    if (dirs) h.dirs = dirs;
    return h;
}

// Counting sort of barrier ids by tile, once all barriers are added
export function finalizeBarriers() {
    const ts = T.tileStart;
    ts.fill(0);
    for (let id = 0; id < T.count; id++) ts[T.tile[id] + 1]++;
    for (let i = 0; i < ts.length - 1; i++) ts[i + 1] += ts[i];
    const next = ts.slice(0, ts.length - 1);
    for (let id = 0; id < T.count; id++) T.order[next[T.tile[id]]++] = id;
    tileLists.clear();
}

// Barriers lying in a tile (cached array of handles, insertion order), or null
export function barriersAt(tx, ty) {
    const tile = ty * MAP_SIZE + tx;
    let list = tileLists.get(tile);
    if (list === undefined) {
        const a = T.tileStart[tile];
        const b = T.tileStart[tile + 1];
        list = null;
        if (b > a) {
            list = [];
            for (let k = a; k < b; k++) list.push(handles[T.order[k]]);
        }
        tileLists.set(tile, list);
    }
    return list;
}

export const allBarriers = handles;
