import { MAP_SIZE, TILE } from '../config.js';

// Uniform-grid spatial hash over a list of {x, y} things, rebuilt each tick by counting sort (no allocation).
// Replaces the O(n^2) all-pairs scans: a query only visits the cells its box touches.
//
// Items are bucketed by their position AT BUILD TIME and things drift a little before the next rebuild, so callers
// pass a query radius with some slack over the true interaction range (the car loop uses +48 px). Results come back
// in ascending list index, which keeps every "first match wins" loop and every order-dependent collision resolution
// exactly as it was with the plain all-pairs loops.
//
// --- WHY THE CELL IS TILE (and must stay TILE) ------------------------------------------------
// The cell is 144 px, the same as a city tile, and cells tile WORLD_SIZE exactly (60 x 60).
// Changing it is NOT result-neutral, which is counter-intuitive, so the reason is written down here:
// `query` enumerates the cells overlapping [x +- r, y +- r], so a coarser grid hands back extra candidates that
// sit outside r but inside a touched cell. Several callers filter with a radius LARGER than the radius they query
// with (the car/car pass queries 110 px but resolves overlaps out to (w1 + w2) * 0.78, which is bigger for the
// heavies), so those "extra" candidates are load-bearing: dropping them changes real collisions.
// A measured 128 px grid moved the 600-tick golden run from 49 peds / rng 1273009674 to 41 peds / rng 2002422538.
// If a finer grid is ever wanted, fix the under-sized query radii first and re-baseline tests/golden.test.js.snap
// in the same commit.
//
// Buffers are Int32Array rather than Uint16Array: same zero-allocation reuse, but no 65 535-item ceiling.

export class SpatialHash {
    constructor(cell = TILE, cols = MAP_SIZE, rows = MAP_SIZE, cap = 1024) {
        this.cell = cell;
        this.cols = cols;
        this.rows = rows;
        this.cellStart = new Int32Array(cols * rows + 1);
        this.items = new Int32Array(cap);
        this.cellOf = new Int32Array(cap);
        this.out = new Int32Array(cap);
        this.count = 0; // items bucketed by the last build()
        this.list = null;
    }

    cellIndex(x, y) {
        let cx = Math.floor(x / this.cell);
        let cy = Math.floor(y / this.cell);
        cx = cx < 0 ? 0 : cx >= this.cols ? this.cols - 1 : cx;
        cy = cy < 0 ? 0 : cy >= this.rows ? this.rows - 1 : cy;
        return cy * this.cols + cx;
    }

    build(list) {
        const n = list.length;
        if (n > this.items.length) {
            const cap = Math.max(n, this.items.length * 2);
            this.items = new Int32Array(cap);
            this.cellOf = new Int32Array(cap);
            this.out = new Int32Array(cap);
        }
        const start = this.cellStart;
        start.fill(0);
        for (let i = 0; i < n; i++) {
            const c = this.cellIndex(list[i].x, list[i].y);
            this.cellOf[i] = c;
            start[c + 1]++;
        }
        for (let c = 0; c < start.length - 1; c++) start[c + 1] += start[c];
        // second pass fills each cell in ascending item order; start[c] is used as the write cursor, then restored
        for (let i = 0; i < n; i++) this.items[start[this.cellOf[i]]++] = i;
        for (let c = start.length - 1; c > 0; c--) start[c] = start[c - 1];
        start[0] = 0;
        this.count = n;
        this.list = list;
    }

    // Rebinds to `list` and rebuilds only when the source array was replaced or resized since the last build
    // (two comparisons in the steady state). This makes a hash safe to query from outside the fixed-timestep tick:
    // tests, timer callbacks (a deferred chain explosion) and the pre-build sections of update(). A never-built
    // hash has list === null, so it rebuilds on the first query instead of silently returning nothing.
    sync(list) {
        if (this.list !== list || this.count !== list.length) this.build(list);
        return this;
    }

    // Collects the bucketed items whose cell touches the box (x +- r, y +- r) into `out`, sorted ascending by list
    // index, keeping only indices > after (pass -1 for all). Returns how many were found.
    query(x, y, r, after = -1) {
        let cx0 = Math.floor((x - r) / this.cell);
        let cy0 = Math.floor((y - r) / this.cell);
        let cx1 = Math.floor((x + r) / this.cell);
        let cy1 = Math.floor((y + r) / this.cell);
        // off-map boxes clamp the same way off-map items do, so they still meet the items parked in the edge cells
        const maxX = this.cols - 1;
        const maxY = this.rows - 1;
        cx0 = cx0 < 0 ? 0 : cx0 > maxX ? maxX : cx0;
        cy0 = cy0 < 0 ? 0 : cy0 > maxY ? maxY : cy0;
        cx1 = cx1 < 0 ? 0 : cx1 > maxX ? maxX : cx1;
        cy1 = cy1 < 0 ? 0 : cy1 > maxY ? maxY : cy1;
        const listLen = this.list ? this.list.length : this.count;
        if (listLen > this.out.length) {
            const bigger = new Int32Array(Math.max(listLen, this.out.length * 2));
            bigger.set(this.out);
            this.out = bigger;
        }
        const out = this.out;
        let n = 0;
        for (let cy = cy0; cy <= cy1; cy++)
            for (let cx = cx0; cx <= cx1; cx++) {
                const c = cy * this.cols + cx;
                for (let k = this.cellStart[c], e = this.cellStart[c + 1]; k < e; k++) {
                    const id = this.items[k];
                    if (id <= after || id >= listLen) continue;
                    // insertion sort: result sets are a handful of items
                    let j = n++;
                    while (j > 0 && out[j - 1] > id) {
                        out[j] = out[j - 1];
                        j--;
                    }
                    out[j] = id;
                }
            }
        // things appended to the list after the last build() are not bucketed yet: always offer them (they sort last)
        for (let id = Math.max(this.count, after + 1); id < listLen; id++) out[n++] = id;
        return n;
    }
}

export const carHash = new SpatialHash();
export const pedHash = new SpatialHash();
