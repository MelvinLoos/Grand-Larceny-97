import { MAP_SIZE } from '../config.js';

// Allocation-free min-heap for the flow-field Dijkstra: parallel typed arrays instead of an array of [cost, cell]
// pairs. Same sift rules as the old heap, so pop order and the resulting distances are identical.
export class MinHeap {
    constructor(cap = MAP_SIZE * MAP_SIZE * 4) {
        this.cost = new Float32Array(cap);
        this.cell = new Int32Array(cap);
        this.size = 0;
        this.popCost = 0; // cost of the entry returned by the last pop()
    }
    clear() {
        this.size = 0;
    }
    push(cost, cell) {
        if (this.size === this.cost.length) this.grow();
        const c = this.cost;
        const n = this.cell;
        let i = this.size++;
        c[i] = cost;
        n[i] = cell;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (c[p] <= c[i]) break;
            const tc = c[p];
            c[p] = c[i];
            c[i] = tc;
            const tn = n[p];
            n[p] = n[i];
            n[i] = tn;
            i = p;
        }
    }
    // Returns the cell of the cheapest entry (its cost is in popCost)
    pop() {
        const c = this.cost;
        const n = this.cell;
        const topCell = n[0];
        this.popCost = c[0];
        const last = --this.size;
        if (last > 0) {
            c[0] = c[last];
            n[0] = n[last];
            let i = 0;
            for (;;) {
                const l = i * 2 + 1;
                const r = l + 1;
                let m = i;
                if (l < last && c[l] < c[m]) m = l;
                if (r < last && c[r] < c[m]) m = r;
                if (m === i) break;
                const tc = c[m];
                c[m] = c[i];
                c[i] = tc;
                const tn = n[m];
                n[m] = n[i];
                n[i] = tn;
                i = m;
            }
        }
        return topCell;
    }
    grow() {
        const c = new Float32Array(this.cost.length * 2);
        c.set(this.cost);
        this.cost = c;
        const n = new Int32Array(this.cell.length * 2);
        n.set(this.cell);
        this.cell = n;
    }
}

// FlowFieldPool: a fixed set of MAP_SIZE x MAP_SIZE cost fields in one buffer. Slot 0 is the police field for good;
// the rest are leased to rescue vehicles and handed back when the job ends. A field is its row views
// (field[ty][tx]), so every existing reader works unchanged.
const SLOTS = 6;
const buf = new Float32Array(SLOTS * MAP_SIZE * MAP_SIZE).fill(9999);
const fields = Array.from({ length: SLOTS }, (_, s) =>
    Array.from({ length: MAP_SIZE }, (_, y) =>
        buf.subarray((s * MAP_SIZE + y) * MAP_SIZE, (s * MAP_SIZE + y + 1) * MAP_SIZE)
    )
);
const owners = new Array(SLOTS).fill(null);
let reaper = null;

export const policeFlowDist = fields[0];

// stillHeld(owner, field) -> true while the owner really still uses its field; lets a lease lost without an explicit
// release (car sunk, hijacked, world restarted) be reclaimed
export function setFieldReaper(fn) {
    reaper = fn;
}

export function acquireField(owner) {
    for (let s = 1; s < SLOTS; s++) {
        if (owners[s] && reaper && !reaper(owners[s], fields[s])) owners[s] = null;
        if (!owners[s]) {
            owners[s] = owner;
            return fields[s];
        }
    }
    return null;
}

export function releaseField(field) {
    const s = fields.indexOf(field);
    if (s > 0) owners[s] = null;
}

export function leasedFields() {
    return owners.filter(Boolean).length;
}
export const FIELD_SLOTS = SLOTS;
