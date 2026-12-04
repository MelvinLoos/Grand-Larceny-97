// --- MULTI-STORY PARKING GARAGES (stacked levels over the PR 22 surface lots) ---
// Two garages retrofit the downtown-financial and harbor-yard lots, plus the Plaza Skydeck: a low landing roof across
// the avenue from the Financial Garage that its rooftop kicker jumps to. Everything lives in the world/levels.js deck
// table and the barrier table (barriers carry a `level`); nothing here touches mapGrid, bldgMeta, apron or LANDMARKS,
// so the seeded city hash, the road / walk graphs and the PR 22 lot data are exactly what they were. No simRand().
//
// Footprint (432 x 432, local coordinates x right / y down, before any mirroring):
//
//        0         110     232                    432
//     0  +-----K-----+       |   L2 roof z 80 (kicker K: 92 at the north lip)
//        |  roof     |       |   R1 climbs L1 -> roof, eastbound, y 250..340, x 110..330
//    90  |           |  R0 --+   R0 drops L1 -> street, westbound-in: foot at the east edge, y 90..180
//   180  |   L1 floor z 40       street floor (the lot) under the slab: ground level 0
//   432  +-------------------+
//
// A car enters from the east avenue, climbs R0 to L1 (arriving westbound), loops round the west end to R1's foot,
// climbs R1 eastbound to the roof, and runs the roof north to the kicker. The Harbor Garage is the same template
// mirrored east-west (its entrance faces the west avenue) without the kicker.

import { WIDX } from '../config.js';
import { addBarrier } from './barriers.js';
import { addDeck, deckAt, decks, finalizeDecks, resetDecks } from './levels.js';

const S = 432; // lot footprint
const TILE_PX = 144;
export const L1_Z = 40;
export const L2_Z = 80;
export const KICKER_Z = 92; // roof lip height
export const SKY_Z = 48; // Plaza Skydeck floor
export const SLAB_T = 14; // visual slab thickness: a deck's underside is SLAB_T below its surface
export const PARAPET_H = 12; // a deck-edge barrier stands this far above its floor
const RAIL_T = 12; // barrier thickness: thicker than a fast car's 10 px physics sub-step, so it can never tunnel through

/**
 * @typedef {{ x: number, y: number, level: number }} NavNode
 * @typedef {{
 *   id: string, name: string, lotId: string | null, level0: number, top: number,
 *   x0: number, y0: number, x1: number, y1: number,
 *   nav: NavNode[], navEnd: number[], cars: any[], pickups: any[], lamps: {x:number,y:number,level:number}[],
 *   entry?: { x: number, y: number, dx: number, y0: number, y1: number }
 * }} Garage
 */
/** @type {Garage[]} */
export const GARAGES = [];

// Points spread over every deck footprint at 56 px, which foliage.plantFoliage() keeps its trunks and bushes away from
// (a tree canopy would otherwise draw straight through a slab). Positions only: no draw from any random stream.
/** @type {{ x: number, y: number }[]} */
export const GARAGE_CLEAR = [];

// Pole signs that lead the way to a garage's entrance (world/garages.js builds them with the garage). Static props:
// drawn by render/garages.js, never collided with, never in LANDMARKS. `angle` is the way the arrow points.
/** @type {{ garage: string, label: string, x: number, y: number, angle: number }[]} */
export const GARAGE_SIGNS = [];

export const garageById = (id) => GARAGES.find((g) => g.id === id) ?? null;
// Lots owned by a garage: the PR 22 ambient parking life (pull-in / pull-out) stays out of them, because its straight
// lines from stall to mouth run through the ramp walls.
export const isGarageLot = (lotId) => lotId != null && GARAGES.some((g) => g.lotId === lotId);

// The garage whose footprint (grown by `margin`) holds a point, or null
export function garageAt(x, y, margin = 0) {
    for (const g of GARAGES)
        if (x >= g.x0 - margin && x < g.x1 + margin && y >= g.y0 - margin && y < g.y1 + margin) return g;
    return null;
}

// Rect helpers (local coordinates) ------------------------------------------------------------------------------

// `rect` minus `hole`, as up to four non-overlapping rects
function carve(rect, hole) {
    const [x0, y0, x1, y1] = rect;
    const [hx0, hy0, hx1, hy1] = hole;
    if (hx0 >= x1 || hx1 <= x0 || hy0 >= y1 || hy1 <= y0) return [rect];
    const out = [];
    if (hy0 > y0) out.push([x0, y0, x1, hy0]);
    if (hy1 < y1) out.push([x0, hy1, x1, y1]);
    const my0 = Math.max(y0, hy0);
    const my1 = Math.min(y1, hy1);
    if (hx0 > x0) out.push([x0, my0, hx0, my1]);
    if (hx1 < x1) out.push([hx1, my0, x1, my1]);
    return out;
}
const carveAll = (rects, hole) => rects.flatMap((r) => carve(r, hole));

// A barrier box is registered per tile it touches (barriers are looked up by the tile of the probed point)
function addBox(level, x0, y0, x1, y1, top) {
    const tx1 = Math.floor((x1 - 1e-6) / TILE_PX);
    const ty1 = Math.floor((y1 - 1e-6) / TILE_PX);
    for (let ty = Math.floor(y0 / TILE_PX); ty <= ty1; ty++)
        for (let tx = Math.floor(x0 / TILE_PX); tx <= tx1; tx++) {
            const bx0 = Math.max(x0, tx * TILE_PX);
            const by0 = Math.max(y0, ty * TILE_PX);
            const bx1 = Math.min(x1, (tx + 1) * TILE_PX);
            const by1 = Math.min(y1, (ty + 1) * TILE_PX);
            if (bx1 > bx0 && by1 > by0) addBarrier(tx, ty, bx0, by0, bx1, by1, 'parapet', top, { level });
        }
}

/** Builds one garage from the shared template (mirror = flip east-west). */
function buildGarage({ id, name, lotId, ox, oy, mirror, kicker, cars, pickups }) {
    const R0 = [232, 90, 432, 190]; // street -> L1, a two-lane ramp whose foot is on the east edge
    const R1 = [110, 332, 330, 432]; // L1 -> roof along the south wall: foot on the west, top in the south-east corner
    const K = [300, 0, 420, 40]; // roof launch kicker (north lip), straight north of R1's exit: a 290 px run-up
    const FOOT = [0, 0, S, S];

    const rect = ([x0, y0, x1, y1]) =>
        mirror
            ? { x0: ox + S - x1, x1: ox + S - x0, y0: oy + y0, y1: oy + y1 }
            : { x0: ox + x0, x1: ox + x1, y0: oy + y0, y1: oy + y1 };
    const px = (x) => ox + (mirror ? S - x : x);
    const py = (y) => oy + y;
    // a ramp whose height runs along local x: z at the local x0 edge / local x1 edge (swapped when mirrored)
    const rampX = (level, r, zA, zB, kind) =>
        addDeck({ ...rect(r), level, z0: mirror ? zB : zA, z1: mirror ? zA : zB, axis: 'x', garage: id, kind });
    const floor = (level, r, z) => addDeck({ ...rect(r), level, z, garage: id, kind: 'floor' });
    const box = (level, r, top) => {
        const b = rect(r);
        addBox(level, b.x0, b.y0, b.x1, b.y1, top);
    };

    // --- decks ---
    for (const r of carve(FOOT, R0)) floor(1, r, L1_Z);
    rampX(1, R0, L1_Z, 0, 'ramp');
    let roof = carve(FOOT, R1);
    if (kicker) roof = carveAll(roof, K);
    for (const r of roof) floor(2, r, L2_Z);
    rampX(2, R1, L1_Z, L2_Z, 'ramp');
    if (kicker) addDeck({ ...rect(K), level: 2, z0: KICKER_Z, z1: L2_Z, axis: 'y', garage: id, kind: 'kicker' });

    // --- barriers (level, local rect, absolute top) ---
    const T = RAIL_T;
    const t1 = L1_Z + PARAPET_H;
    const t2 = L2_Z + PARAPET_H;
    // L1 perimeter, open only where R0 meets the east avenue
    box(1, [0, 0, S, T], t1);
    box(1, [0, S - T, S, S], t1);
    box(1, [0, 0, T, S], t1);
    box(1, [S - T, 0, S, R0[1]], t1);
    box(1, [S - T, R0[3], S, S], t1);
    // R0 side rails (level 1) and the matching under-ramp walls on the street floor (level 0, so a street car or
    // walker cannot cut under the slope from the side: the foot stays open between them)
    for (const lvl of [1, 0]) {
        const top = lvl ? t1 : L1_Z;
        box(lvl, [R0[0], R0[1], R0[2], R0[1] + T], top);
        box(lvl, [R0[0], R0[3] - T, R0[2], R0[3]], top);
    }
    // R1 runs along the south wall (the perimeter is its south rail): a foot-zone rail on L1 so nobody climbs on from
    // the north side, and a full-length rail on the ramp itself
    box(1, [R1[0], R1[1], R1[0] + 60, R1[1] + T], t1);
    box(2, [R1[0], R1[1], R1[2], R1[1] + T], t2);
    // roof perimeter (the kicker is a gap in the north edge)
    if (kicker) {
        box(2, [0, 0, K[0], T], t2);
        box(2, [K[2], 0, S, T], t2);
        box(2, [K[0], K[1], K[0] + T, K[3]], KICKER_Z + PARAPET_H);
        box(2, [K[2] - T, K[1], K[2], K[3]], KICKER_Z + PARAPET_H);
    } else box(2, [0, 0, S, T], t2);
    box(2, [0, S - T, S, S], t2);
    box(2, [0, 0, T, S], t2);
    box(2, [S - T, 0, S, S], t2);

    // --- waypoints for the law (up the ramps; reversed to come down) ---
    const node = (x, y, level) => ({ x: px(x), y: py(y), level });
    const nav = [
        node(452, 140, 0), // out on the avenue, in front of the entrance
        node(340, 140, 1), // up R0
        node(200, 140, 1), // L1, clear of R0's rails
        node(56, 140, 1), // west wall
        node(56, 382, 1), // down the west side: a straight run to R1's foot, no U-turn
        node(170, 382, 2), // up R1
        node(365, 382, 2), // the roof, past R1's top
        node(385, 290, 2) // and north of R1's rail, in the open: from here a straight line to anywhere on the roof is clear
    ];
    const f0 = rect(FOOT);

    /** @type {Garage} */
    const g = {
        id,
        name,
        lotId,
        level0: 0,
        top: 2,
        x0: f0.x0,
        y0: f0.y0,
        x1: f0.x1,
        y1: f0.y1,
        nav,
        navEnd: [0, 2, 7], // last waypoint to follow when the target stands on level 0 / 1 / 2
        cars: cars.map((c) => ({
            type: c.type,
            x: px(c.x),
            y: py(c.y),
            angle: mirror ? Math.PI - c.angle : c.angle,
            level: c.level,
            z: c.level === 1 ? L1_Z : L2_Z
        })),
        pickups: pickups.map((p) => ({ ...p, x: px(p.x), y: py(p.y), z: p.level === 1 ? L1_Z : L2_Z })),
        lamps: [
            { x: px(110), y: py(40), level: 2 },
            { x: px(320), y: py(40), level: 2 },
            { x: px(110), y: py(380), level: 2 },
            { x: px(320), y: py(380), level: 2 },
            { x: px(110), y: py(40), level: 1 },
            { x: px(320), y: py(380), level: 1 }
        ]
    };
    // the entrance: the R0 foot on the avenue edge. `dx` points into the garage; `y0` / `y1` span the opening
    const ex = px(S);
    const ey = py((R0[1] + R0[3]) / 2);
    g.entry = { x: ex, y: ey, dx: mirror ? 1 : -1, y0: py(R0[1]), y1: py(R0[3]) };
    // signs stand at the avenue edge by the garage: two on each approach (a block and two away) pointing at the
    // entrance, plus one beside the opening itself pointing in
    const sx = ex + (mirror ? -12 : 12);
    for (const d of [230, 460]) {
        GARAGE_SIGNS.push({ garage: id, label: name, x: sx, y: ey - d, angle: Math.PI / 2 });
        GARAGE_SIGNS.push({ garage: id, label: name, x: sx, y: ey + d, angle: -Math.PI / 2 });
    }
    GARAGE_SIGNS.push({ garage: id, label: name, x: sx, y: ey - 80, angle: mirror ? 0 : Math.PI });
    GARAGES.push(g);
    return g;
}

// The Plaza Skydeck: a flat level-1 roof over the open pavement south of the Financial Plaza, across the row-18 avenue
// from the Financial Garage's kicker, with a ramp down to the plaza on its north side. Clear of the payphone, the
// armor pickup and the boss anchor (all west of x 2160).
function buildSkydeck() {
    const X0 = 15 * TILE_PX;
    const X1 = 18 * TILE_PX;
    const Y0 = 16 * TILE_PX;
    const Y1 = 18 * TILE_PX;
    const RX0 = 2395;
    const RX1 = 2485;
    const RY0 = Y0 - TILE_PX; // the ramp runs north across row 15's pavement
    const id = 'skydeck';
    addDeck({ x0: X0, y0: Y0, x1: X1, y1: Y1, level: 1, z: SKY_Z, garage: id, kind: 'floor' });
    addDeck({ x0: RX0, y0: RY0, x1: RX1, y1: Y0, level: 1, z0: 0, z1: SKY_Z, axis: 'y', garage: id, kind: 'ramp' });
    const t = SKY_Z + PARAPET_H;
    addBox(1, X0, Y1 - RAIL_T, X1, Y1, t);
    addBox(1, X0, Y0, X0 + RAIL_T, Y1, t);
    addBox(1, X1 - RAIL_T, Y0, X1, Y1, t);
    addBox(1, X0, Y0, RX0, Y0 + RAIL_T, t);
    addBox(1, RX1, Y0, X1, Y0 + RAIL_T, t);
    for (const lvl of [1, 0]) {
        const top = lvl ? t : SKY_Z;
        addBox(lvl, RX0, RY0, RX0 + RAIL_T, Y0, top);
        addBox(lvl, RX1 - RAIL_T, RY0, RX1, Y0, top);
    }
    const cx = (RX0 + RX1) / 2;
    GARAGE_SIGNS.push({ garage: id, label: 'PLAZA SKYDECK', x: RX0 - 18, y: Y0 - 70, angle: Math.PI / 2 });
    GARAGES.push({
        id,
        name: 'PLAZA SKYDECK',
        lotId: null,
        level0: 0,
        top: 1,
        x0: X0,
        y0: Y0,
        x1: X1,
        y1: Y1,
        nav: [
            { x: cx, y: RY0 - 36, level: 0 }, // plaza pavement north of the ramp foot
            { x: cx, y: RY0 + 70, level: 1 }, // up the ramp
            { x: cx, y: Y0 + 50, level: 1 } // on the deck, past the rails
        ],
        navEnd: [0, 2],
        cars: [],
        pickups: [{ kind: 'bribe', color: '#ffd400', x: (X0 + X1) / 2, y: Y0 + 190, level: 1, z: SKY_Z, seed: 2.1 }],
        lamps: [
            { x: X0 + 60, y: Y0 + 40, level: 1 },
            { x: X1 - 60, y: Y0 + 40, level: 1 },
            { x: X0 + 60, y: Y1 - 40, level: 1 },
            { x: X1 - 60, y: Y1 - 40, level: 1 }
        ]
    });
}

/**
 * Registers every garage's decks and barriers. Called from buildCity() after the PR 22 lots are stamped and BEFORE
 * sealBarriers() (so the barriers land in the finalised per-tile table). carveRiver() already reset the deck table and
 * the barrier table for this build.
 * @param {{ id: string, world: { x0: number, y0: number } }[]} lots LANDMARKS.parkingLots
 */
export function stampGarages(lots) {
    resetDecks();
    GARAGES.length = 0;
    GARAGE_SIGNS.length = 0;
    const lot = (id) => lots.find((l) => l.id === id);
    const fin = lot('downtown-financial');
    const har = lot('harbor-yard');
    if (fin)
        buildGarage({
            id: 'financial',
            name: 'FINANCIAL GARAGE',
            lotId: fin.id,
            ox: fin.world.x0,
            oy: fin.world.y0,
            mirror: false,
            kicker: true,
            cars: [
                { type: 'cabbie', x: 330, y: 230, angle: Math.PI, level: 1 },
                { type: 'blitz', x: 80, y: 120, angle: 0, level: 2 }
            ],
            pickups: [
                { kind: 'armor', color: '#5a8fd6', x: 60, y: 60, level: 2, seed: 0.7 },
                {
                    kind: 'weapon',
                    slot: WIDX.grenade,
                    amount: 2,
                    color: '#7ea24f',
                    x: 60,
                    y: 390,
                    level: 2,
                    seed: 1.9,
                    respawn: 120,
                    stash: true
                }
            ]
        });
    if (har)
        buildGarage({
            id: 'harbor',
            name: 'HARBOR GARAGE',
            lotId: har.id,
            ox: har.world.x0,
            oy: har.world.y0,
            mirror: true,
            kicker: false,
            cars: [
                { type: 'van', x: 330, y: 230, angle: Math.PI, level: 1 },
                { type: 'hauler', x: 80, y: 120, angle: 0, level: 2 }
            ],
            pickups: [{ kind: 'health', color: '#3fbf5f', x: 60, y: 60, level: 2, seed: 3.3 }]
        });
    buildSkydeck();
    finalizeDecks();
    GARAGE_CLEAR.length = 0;
    for (const d of decks)
        for (let y = d.y0 + 28; y < d.y1 + 28; y += 56)
            for (let x = d.x0 + 28; x < d.x1 + 28; x += 56)
                GARAGE_CLEAR.push({ x: Math.min(x, d.x1 - 1), y: Math.min(y, d.y1 - 1) });
}

// The id of the garage a deck point belongs to (a jump records where it launched from)
export function garageIdAt(x, y, level) {
    return deckAt(x, y, level)?.garage ?? null;
}

// --- Cop navigation -------------------------------------------------------------------------------------------------
// Pursuers cannot path across floors on their own, so a body below (or above) its target walks the garage's waypoint
// chain: up when the target is on a higher level, reversed when it is on a lower one. The chain ends a few waypoints
// before the floor itself (past the ramp rails), where plain direct pursuit takes over; it also times out per waypoint
// so a wedged body skips ahead instead of circling.
const navState = new WeakMap();
const NAV_STALE = 1.5; // s without a call before the cached progress is thrown away
const NAV_SKIP = 5; // s on one waypoint before it is skipped

/**
 * @param {{ x: number, y: number, level: number }} b a car or a walker
 * @param {number} tlevel the floor the target stands on
 * @param {number} px target x
 * @param {number} py target y
 * @param {number} now sim time (s)
 * @param {number} arrive waypoint arrival radius (px)
 * @returns {{ x: number, y: number } | null} the waypoint to steer for, or null for direct pursuit
 */
export function garageNav(b, tlevel, px, py, now, arrive = 56) {
    let g = null;
    let down = false;
    let st = navState.get(b);
    if (st && now - st.seen > NAV_STALE) st = undefined;
    if (b.level > tlevel) {
        g = garageAt(b.x, b.y, 24);
        down = true;
    } else if (b.level < tlevel) {
        g = garageAt(px, py, 40);
        if (g && Math.hypot(b.x - (g.x0 + g.x1) / 2, b.y - (g.y0 + g.y1) / 2) > 700) g = null;
    } else if (st && !st.down) {
        g = st.g; // already on the target's floor but still on the ramps: finish the chain, don't cut the corner
    }
    if (!g || tlevel > g.top) {
        navState.delete(b);
        return null;
    }
    const end = g.navEnd[Math.max(0, Math.min(g.navEnd.length - 1, tlevel))];
    if (!st || st.g !== g || st.down !== down) {
        let i = 0;
        let best = Infinity;
        for (let k = 0; k < g.nav.length; k++) {
            const n = g.nav[k];
            if (!down ? b.level > 0 && n.level < b.level : n.level > b.level) continue;
            const d = Math.hypot(n.x - b.x, n.y - b.y);
            if (d < best) {
                best = d;
                i = k;
            }
        }
        if (!down && b.level === 0) i = 0; // a street body always enters at the foot
        st = { g, down, i, seen: now, t: now };
        navState.set(b, st);
    }
    st.seen = now;
    for (;;) {
        const n = g.nav[st.i];
        if (!n || (!down && st.i > end)) {
            navState.delete(b);
            return null;
        }
        if (down && b.level <= tlevel) {
            navState.delete(b);
            return null;
        }
        const stalled = now - st.t > NAV_SKIP;
        if (Math.hypot(n.x - b.x, n.y - b.y) < arrive || stalled) {
            st.i += down ? -1 : 1;
            st.t = now;
            if (st.i < 0) {
                navState.delete(b);
                return null;
            }
            continue;
        }
        return n;
    }
}

// Slab fade for the cutaway: a deck above the viewer's floor turns see-through while the viewer is inside its garage
export const slabAlpha = (slabLevel, viewerLevel, inside) => (inside && slabLevel > viewerLevel ? 0.25 : 1);
