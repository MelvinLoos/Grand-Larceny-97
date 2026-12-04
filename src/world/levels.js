// --- STACKED LEVELS (garage decks, overpasses) ---
// Level 0 is the ground plane: everything river.surfaceAt() already models (roads, bridge decks, ramps, the barge).
// Levels 1+ are flat decks and ramps registered here as a side table. Like the barge, nothing in this table touches
// mapGrid / bldgMeta / zProfile, so the road graph, the walk graph and the seeded city hash keep their exact shape.
// With no decks registered every query below returns at its first line, so the legacy single-plane sim is untouched.
//
// A deck is an axis-aligned rect [x0, x1) x [y0, y1) at `level`. Its height is `z0` at the low edge of `axis` and `z1`
// at the high edge (z0 === z1 for a flat floor; a ramp climbs from the level below to the deck it belongs to).
// Decks on the same level never overlap, so the first match is the only match. `kind` is 'floor' (flat), 'ramp'
// (sloped) or 'kicker' (a launch lip: river.surfaceAt reports it as a ramp so stunts.js launches off its edge);
// `garage` names the structure it belongs to (world/garages.js).

import { MAP_SIZE, TILE } from '../config.js';

export const MAX_LEVEL = 7;
export const STEP_UP = 6; // px: a grounded body this close below a higher level's surface drives / walks onto it

/** @typedef {{x0:number,y0:number,x1:number,y1:number,level:number,z0:number,z1:number,axis:'x'|'y',kind:string,garage:string|null}} Deck */
/** @type {Deck[]} */
export const decks = [];

// Per-tile index (tile -> decks touching it), built by finalizeDecks(). Until then every query scans the whole table.
const tileDecks = new Map();
const NONE = /** @type {Deck[]} */ ([]);
let indexed = false;

export function addDeck({ x0, y0, x1, y1, level, z = 0, z0 = z, z1 = z0, axis = 'x', kind, garage = null }) {
    if (!(level >= 1 && level <= MAX_LEVEL)) throw new Error(`deck level must be 1..${MAX_LEVEL}`);
    const d = { x0, y0, x1, y1, level, z0, z1, axis, kind: kind ?? (z0 === z1 ? 'floor' : 'ramp'), garage };
    decks.push(d);
    indexed = false;
    return d;
}

export function resetDecks() {
    decks.length = 0;
    tileDecks.clear();
    indexed = false;
}

// Bucket every deck into the tiles it touches, so a point query only walks the handful that can cover it
export function finalizeDecks() {
    tileDecks.clear();
    for (const d of decks) {
        const tx1 = Math.floor((d.x1 - 1e-6) / TILE);
        const ty1 = Math.floor((d.y1 - 1e-6) / TILE);
        for (let ty = Math.floor(d.y0 / TILE); ty <= ty1; ty++)
            for (let tx = Math.floor(d.x0 / TILE); tx <= tx1; tx++) {
                const k = ty * MAP_SIZE + tx;
                const list = tileDecks.get(k);
                if (list) list.push(d);
                else tileDecks.set(k, [d]);
            }
    }
    indexed = true;
}

export const hasDecks = () => decks.length > 0;

const near = (wx, wy) => {
    if (!indexed) return decks;
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return NONE;
    return tileDecks.get(ty * MAP_SIZE + tx) ?? NONE;
};

// The `level` deck (or ramp) covering a world point, or null
export function deckAt(wx, wy, level) {
    const list = near(wx, wy);
    for (let i = 0; i < list.length; i++) {
        const d = list[i];
        if (d.level === level && wx >= d.x0 && wx < d.x1 && wy >= d.y0 && wy < d.y1) return d;
    }
    return null;
}

// Height of a deck at a point it covers
export function deckHeight(d, wx, wy) {
    if (d.z0 === d.z1) return d.z0;
    const t = d.axis === 'x' ? (wx - d.x0) / (d.x1 - d.x0) : (wy - d.y0) / (d.y1 - d.y0);
    return d.z0 + (d.z1 - d.z0) * t;
}

// Height of the `level` deck (or ramp) covering a world point, or -1 when that level has no surface here
export function deckZAt(wx, wy, level) {
    const d = deckAt(wx, wy, level);
    return d ? deckHeight(d, wx, wy) : -1;
}

// Highest registered level at a point (0 when no deck covers it)
export function topLevelAt(wx, wy) {
    let top = 0;
    const list = near(wx, wy);
    for (let i = 0; i < list.length; i++) {
        const d = list[i];
        if (d.level > top && wx >= d.x0 && wx < d.x1 && wy >= d.y0 && wy < d.y1) top = d.level;
    }
    return top;
}
