// Decal pages (spec §6.3): the ground is split into 512x512 world-px pages; each page that is on screen owns a
// render texture. Pages live in two LRU pools (hi and lo LOD); a page that falls out of its pool is re-baked from the
// DecalRing records when it is needed again.
export const PAGE_PX = 512;
export const pageKey = (x, y) => Math.floor(y / PAGE_PX) * 4096 + Math.floor(x / PAGE_PX);
export const pageOrigin = (key) => ({ x: (key % 4096) * PAGE_PX, y: Math.floor(key / 4096) * PAGE_PX });

export class PageCache {
    constructor(capacity) {
        this.capacity = capacity;
        this.map = new Map(); // key -> value, in least-recently-used order
        this.evicted = [];
    }
    has(key) {
        return this.map.has(key);
    }
    // Drops one page (e.g. a baked ground page whose barrier just broke) so the next touch re-bakes it
    delete(key) {
        const v = this.map.get(key);
        if (v === undefined) return false;
        this.map.delete(key);
        v?.destroy?.(true);
        return true;
    }
    // Returns the page value, creating it with `make(key)` (and evicting the oldest page) when absent
    touch(key, make) {
        if (this.map.has(key)) {
            const v = this.map.get(key);
            this.map.delete(key);
            this.map.set(key, v);
            return v;
        }
        const v = make(key);
        this.map.set(key, v);
        while (this.map.size > this.capacity) {
            const [oldest, val] = this.map.entries().next().value;
            this.map.delete(oldest);
            this.evicted.push(oldest);
            val?.destroy?.(true); // a RenderTexture: free its GPU source too
        }
        return v;
    }
    get size() {
        return this.map.size;
    }
}

// Pages overlapped by a world rect, for stamping a decal that straddles an edge
export function pagesFor(x, y, r) {
    const out = new Set();
    for (const [px, py] of [
        [x - r, y - r],
        [x + r, y - r],
        [x - r, y + r],
        [x + r, y + r]
    ])
        out.add(pageKey(Math.max(0, px), Math.max(0, py)));
    return [...out];
}
