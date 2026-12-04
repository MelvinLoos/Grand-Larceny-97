// --- STACKED LEVELS (garage decks, overpasses) ---
// Level 0 is the ground plane: everything river.surfaceAt() already models (roads, bridge decks, ramps, the barge).
// Levels 1+ are flat decks and ramps registered here as a side table. Like the barge, nothing in this table touches
// mapGrid / bldgMeta / zProfile, so the road graph, the walk graph and the seeded city hash keep their exact shape.
// With no decks registered every query below returns at its first line, so the legacy single-plane sim is untouched.
//
// A deck is an axis-aligned rect [x0, x1) x [y0, y1) at `level`. Its height is `z0` at the low edge of `axis` and `z1`
// at the high edge (z0 === z1 for a flat floor; a ramp climbs from the level below to the deck it belongs to).

export const MAX_LEVEL = 7;
export const STEP_UP = 6; // px: a grounded body this close below a higher level's surface drives / walks onto it

/** @type {{x0:number,y0:number,x1:number,y1:number,level:number,z0:number,z1:number,axis:'x'|'y'}[]} */
export const decks = [];

export function addDeck({ x0, y0, x1, y1, level, z = 0, z0 = z, z1 = z0, axis = 'x' }) {
    if (!(level >= 1 && level <= MAX_LEVEL)) throw new Error(`deck level must be 1..${MAX_LEVEL}`);
    const d = { x0, y0, x1, y1, level, z0, z1, axis };
    decks.push(d);
    return d;
}

export function resetDecks() {
    decks.length = 0;
}

export const hasDecks = () => decks.length > 0;

// Height of the `level` deck (or ramp) covering a world point, or -1 when that level has no surface here
export function deckZAt(wx, wy, level) {
    for (let i = 0; i < decks.length; i++) {
        const d = decks[i];
        if (d.level !== level || wx < d.x0 || wx >= d.x1 || wy < d.y0 || wy >= d.y1) continue;
        if (d.z0 === d.z1) return d.z0;
        const t = d.axis === 'x' ? (wx - d.x0) / (d.x1 - d.x0) : (wy - d.y0) / (d.y1 - d.y0);
        return d.z0 + (d.z1 - d.z0) * t;
    }
    return -1;
}

// Highest registered level at a point (0 when no deck covers it)
export function topLevelAt(wx, wy) {
    let top = 0;
    for (let i = 0; i < decks.length; i++) {
        const d = decks[i];
        if (d.level > top && wx >= d.x0 && wx < d.x1 && wy >= d.y0 && wy < d.y1) top = d.level;
    }
    return top;
}
