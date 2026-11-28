import { MAP_SIZE } from '../config.js';

// BarrierTable: low barriers (seawalls, ladders, bollards, bridge rails, sawhorses) as typed columns, indexed per
// tile by a CSR (tileStart / order). Callers still get a barrier object with the old field names: a cached handle
// whose getters read the columns, so `b.broken = true` writes the flag bit.
export const BKIND = ['wall', 'ladder', 'bollard', 'rail', 'sawhorse'];
export const F_BREAKABLE = 1;
export const F_CLIMB = 2;
export const F_BROKEN = 4;
const NO_DIR = 255;
const MAX = 4096;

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
    count: 0,
    tileStart: new Uint16Array(MAP_SIZE * MAP_SIZE + 1),
    order: new Uint16Array(MAX) // barrier ids grouped by tile
};
const T = barrierTable;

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
    set broken(v) {
        if (v) T.flags[this.id] |= F_BROKEN;
        else T.flags[this.id] &= ~F_BROKEN;
    }
}

const handles = [];
const tileLists = new Map(); // tile index -> cached array of handles (built once after finalize)

export function resetBarriers() {
    T.count = 0;
    handles.length = 0;
    tileLists.clear();
    T.tileStart.fill(0);
}

export function addBarrier(tx, ty, x0, y0, x1, y1, kind, top, { breakable = false, climb = false, d } = {}) {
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
    handles.push(new Barrier(id));
    return handles[id];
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
