import { CF, CHUNKS_X, CHUNKS_Y, CHUNK_PX, chunkOf, chunks } from './chunks.js';
import { colorId } from './colors.js';

// DecalRing: persistent ground marks (skidmarks, rim scrapes, blood, scorch craters, corpses), one fixed ring of
// 256 eight-byte records per chunk. A full ring overwrites its oldest record (FIFO), which replaces the old global
// 420-decal cap with a per-chunk budget, so marks stay put where the action was instead of being pushed out by
// activity on the other side of the city. The records are the source of truth: later PRs bake them into GPU pages.
export const RING = 256;
export const DT = { NONE: 0, SKID: 1, SCRAPE: 2, BLOOD: 3, CRATER: 4, CORPSE: 5, CORPSE_HEAD: 6 };
const TYPE_ID = { skid: DT.SKID, scrape: DT.SCRAPE, blood: DT.BLOOD, crater: DT.CRATER };
export const ANGLE_STEP = (Math.PI * 2) / 256;

const N = CHUNKS_X * CHUNKS_Y;
export const ring = {
    lx: new Int16Array(N * RING), // chunk-local px (Int16 so a mark just off the map edge still lands in its clamped chunk)
    ly: new Int16Array(N * RING),
    type: new Uint8Array(N * RING),
    angle: new Uint8Array(N * RING), // 0..255 = 0..2pi
    size: new Uint8Array(N * RING), // radius / half length px; the variant (0..2) for a corpse
    color: new Uint8Array(N * RING), // ColorTable id; the shirt for a corpse, the head colour for CORPSE_HEAD
    writes: new Uint32Array(N) // records ever written per chunk; (writes % RING) is the next slot
};

function write(c, type, x, y, angle, size, color) {
    const n = ring.writes[c]++;
    const i = c * RING + (n % RING);
    const ox = (c % CHUNKS_X) * CHUNK_PX;
    const oy = Math.floor(c / CHUNKS_X) * CHUNK_PX;
    ring.lx[i] = Math.round(x - ox);
    ring.ly[i] = Math.round(y - oy);
    ring.type[i] = type;
    ring.angle[i] = Math.round((((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / ANGLE_STEP) & 255;
    ring.size[i] = Math.max(0, Math.min(255, Math.round(size)));
    ring.color[i] = colorId(color);
    chunks.decalHead[c] = ring.writes[c] % RING;
    chunks.decalCount[c] = Math.min(RING, ring.writes[c]);
    chunks.dirty[c] |= CF.DECAL_BAKE | CF.SAVE;
    return n;
}

export function addDecalMark(kind, x, y, angle = 0, size = 10, color = 'rgba(0,0,0,0.45)') {
    write(chunkOf(x, y), TYPE_ID[kind], x, y, angle, size, color);
}

// A body: two records (shirt + head). Returns a handle the paramedics can use to take the corpse away again.
export function addCorpse(x, y, angle, variant, shirt, head) {
    const c = chunkOf(x, y);
    const n = write(c, DT.CORPSE, x, y, angle, variant, shirt);
    write(c, DT.CORPSE_HEAD, x, y, 0, 0, head);
    return { c, n };
}

// Removes a corpse (both records) unless its ring has already overwritten it. True if something was removed.
export function removeCorpse(h) {
    if (!h) return false;
    const w = ring.writes[h.c];
    if (w - h.n > RING) return false; // overwritten long ago
    const i = h.c * RING + (h.n % RING);
    if (ring.type[i] !== DT.CORPSE) return false;
    ring.type[i] = DT.NONE;
    if (w - (h.n + 1) <= RING) {
        const j = h.c * RING + ((h.n + 1) % RING);
        if (ring.type[j] === DT.CORPSE_HEAD) ring.type[j] = DT.NONE;
    }
    chunks.dirty[h.c] |= CF.DECAL_BAKE | CF.SAVE;
    return true;
}

// Oldest-first slot range of a chunk's ring: slots (start + k) % RING for k < count
export const ringStart = (c) => (chunks.decalCount[c] < RING ? 0 : ring.writes[c] % RING);

// Marks currently on the ground (a corpse counts once)
export function decalCount() {
    let n = 0;
    for (let c = 0; c < N; c++)
        for (let k = 0, e = chunks.decalCount[c]; k < e; k++) {
            const t = ring.type[c * RING + k];
            if (t !== DT.NONE && t !== DT.CORPSE_HEAD) n++;
        }
    return n;
}

export function clearDecals() {
    ring.type.fill(DT.NONE);
    ring.writes.fill(0);
    chunks.decalHead.fill(0);
    chunks.decalCount.fill(0);
}
