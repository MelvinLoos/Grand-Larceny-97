import {
    APPROACH_LEN,
    BASCULE_LIP_Z,
    CHANNEL_COL,
    CHANNEL_X0,
    CHANNEL_X1,
    DECK_Z,
    MAP_SIZE,
    RAMP_Z,
    TILE,
    T_ALLEY,
    T_RAMP,
    T_ROAD_H,
    T_WATER
} from './config.js';
import { bldgMeta, mapGrid, player } from './state.js';
import {
    bargeSurfaceAt,
    bridgeByRowAt,
    bridgeLiftAt,
    carveBridgeGates,
    carveQuays,
    hullAt,
    initBarge,
    isQuayMouth,
    resetBarge
} from './sim/barge.js';
import { addBarrier, allBarriers, barriersAt, finalizeBarriers, resetBarriers } from './world/barriers.js';
import { setMeta } from './world/grid.js';
import { MAX_LEVEL, STEP_UP, deckAt, deckHeight, deckZAt, decks, resetDecks, topLevelAt } from './world/levels.js';

// --- THE NEON BAY RIVER ---
// The channel swallows ONE WHOLE BLOCK COLUMN (three tiles) between two avenues, so every avenue on both banks stays a
// continuous road and the road graph never sees a severed arm. `col` is that block column; every other number here is
// derived from it, which is what lets the city grow without touching the bascule, barge or stunt geometry.
//
// Three bascule bridges keep the avenues connected (they stay T_ROAD_H, so traffic and the police flow-field treat them
// as ordinary roads); `fixed` rows are extra crossings with a permanent deck and no machinery at all (surfaceAt reports
// DECK_Z whenever bridgeLiftAt(row) is 0); the broken drawbridge is two stunt ramps with a 2-tile gap between the lips.
export const RIVER = {
    col: CHANNEL_COL,
    x0: CHANNEL_X0, // first water tile
    x1: CHANNEL_X1, // last water tile
    bridges: [22, 70], // bascule rows; keep <= 3: the barge HOLD budget
    fixed: [33, 35, 65, 67, 78, 90], // permanent-deck crossings (no lift, no queue)
    broken: 58,
    slips: [MAP_SIZE - 18, MAP_SIZE - 10], // south seawall gaps (tile x) where cars and swimmers can enter / leave the sea
    star: { x: 0, y: 0 }, // drawbridge centre, for the map icon
    gap: { x0: 0, x1: 0, y0: 0, y1: 0 }, // world rect of open water between the two lips
    // derived at module load; the renderer and the crossing-arm gates read these instead of literal pixels
    hingeW: 0,
    hingeE: 0,
    center: 0
};
// Every row that carries a road across the channel, bascule or fixed
RIVER.decks = [...RIVER.bridges, ...RIVER.fixed];
// The Beltway's passing-lane rows: deck tiles of their own (T_ALLEY under the HWY_PASS apron), flanked by the track decks at
// rows 33 / 35 and 65 / 67 so each crossing is one continuous three-lane span. Not road cells, so no road-graph edge.
RIVER.passRows = [34, 66];
const deckRows = () => [...RIVER.decks, ...RIVER.passRows];
// Is this tile part of the channel proper (as opposed to the perimeter sea)? Used for water tint and coast art.
export const isChannel = (tx, ty) => tx >= RIVER.x0 && tx <= RIVER.x1 && ty > 0 && ty < MAP_SIZE - 1;
const BANK_W = 16; // seawall parapet thickness (inside the water tile)
const WALL_TOP = 14;
const RAIL_TOP = 38;
const LIP = TILE / 2; // ramp stub length inside its tile
// Bascule hinge lines: the outer APPROACH_LEN px of each outer bridge tile is a fixed approach deck, so the leaves hinge
// one APPROACH_LEN in from each bank. A leaf is a full TILE long, so the two leaves meet exactly at the centreline when
// CLOSED and foreshorten to TILE*(1-0.62u) when open. That only closes if the open span is exactly 2 * TILE:
RIVER.hingeW = RIVER.x0 * TILE + APPROACH_LEN;
RIVER.hingeE = (RIVER.x1 + 1) * TILE - APPROACH_LEN;
RIVER.center = (RIVER.x0 + 1.5) * TILE;
if (RIVER.hingeE - RIVER.hingeW !== 2 * TILE)
    throw new Error(
        `river: ${RIVER.x1 - RIVER.x0 + 1}-tile channel with APPROACH_LEN ${APPROACH_LEN} leaves a ` +
            `${RIVER.hingeE - RIVER.hingeW} px span; the two ${TILE} px leaves need exactly 2 * TILE`
    );
const LEAF_FOLD = 0.62; // horizontal foreshortening of a leaf at full lift

// Low barriers (seawalls, bollards, ladders, bridge rails, sawhorses) live in world/barriers.js
let breakables = [];
let healTimer = 0;

const isBridgeRow = (ty) => deckRows().includes(ty);
export const isBridgeTile = (tx, ty) => bldgMeta[ty]?.[tx]?.kind === 'bridge';

export function carveRiver() {
    resetBarriers();
    resetDecks();
    const T = TILE;
    initBarge(RIVER); // bridge rows + span for the quays, the bascule gates and the live surfaceAt tables

    // 1. Terrain
    for (let y = 1; y < MAP_SIZE - 1; y++) {
        for (let x = RIVER.x0; x <= RIVER.x1; x++) {
            if (isBridgeRow(y)) {
                mapGrid[y][x] = RIVER.passRows.includes(y) ? T_ALLEY : T_ROAD_H;
                setMeta(x, y, { kind: 'bridge' });
            } else if (y === RIVER.broken && x !== Math.floor((RIVER.x0 + RIVER.x1) / 2)) {
                mapGrid[y][x] = T_RAMP;
                setMeta(x, y, { kind: 'ramp', west: x === RIVER.x0 });
            } else {
                mapGrid[y][x] = T_WATER;
                setMeta(x, y, y === RIVER.broken ? { kind: 'gap' } : null);
            }
        }
    }
    RIVER.star = { x: RIVER.center, y: (RIVER.broken + 0.5) * T };
    RIVER.gap = {
        x0: (RIVER.x0 + 0.5) * T,
        x1: (RIVER.x1 + 0.5) * T,
        y0: RIVER.broken * T,
        y1: (RIVER.broken + 1) * T
    };

    // 2. Seawalls on every water edge that faces land (the perimeter sea included), with ladders and bollards
    const ladderRow = (ty) => ty % 4 === 0 || [...deckRows(), RIVER.broken].some((b) => Math.abs(ty - b) === 1);
    const DIRS = [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1]
    ];
    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            if (mapGrid[ty][tx] !== T_WATER) continue;
            const x = tx * T;
            const y = ty * T;
            for (let d = 0; d < 4; d++) {
                const nx = tx + DIRS[d][0];
                const ny = ty + DIRS[d][1];
                if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
                const nt = mapGrid[ny][nx];
                if (nt === T_WATER || nt === T_RAMP || isBridgeTile(nx, ny)) continue;
                if (d === 3 && ty === MAP_SIZE - 1 && RIVER.slips.includes(tx)) continue; // open slipway
                if (isQuayMouth(tx, ty, d)) continue; // Ro-Ro berth mouth: a crossing arm guards it instead
                const horiz = d === 0 || d === 2; // east / west edge of a river tile
                let r;
                if (d === 0) r = [x + T - BANK_W, y, x + T, y + T];
                else if (d === 2) r = [x, y, x + BANK_W, y + T];
                else if (d === 1) r = [x, y + T - BANK_W, x + T, y + T];
                else r = [x, y, x + T, y + BANK_W];
                // Midtown / Harbor avenues end in breakable bollards: knocked cars can still go for a swim
                if (horiz && ty % 4 === 2 && ty >= 30) {
                    addBarrier(tx, ty, r[0], y + 8, r[2], y + T - 8, 'bollard', WALL_TOP, { breakable: true, d });
                } else if (horiz && ladderRow(ty)) {
                    const m = y + T / 2;
                    addBarrier(tx, ty, r[0], y, r[2], m - 22, 'wall', WALL_TOP, { d });
                    addBarrier(tx, ty, r[0], m - 22, r[2], m + 22, 'ladder', WALL_TOP, { climb: true, d });
                    addBarrier(tx, ty, r[0], m + 22, r[2], y + T, 'wall', WALL_TOP, { d });
                } else {
                    addBarrier(tx, ty, r[0], r[1], r[2], r[3], 'wall', WALL_TOP, { d });
                }
            }
        }

    // 3. Bridge guardrails (steel, car-height clear only when airborne) and the drawbridge stubs
    // (a rail goes only on a deck edge that faces water: a lane that touches the next lane of the same span has none)
    for (const row of deckRows())
        for (let tx = RIVER.x0; tx <= RIVER.x1; tx++) {
            const x = tx * T;
            const y = row * T;
            if (!isBridgeRow(row - 1)) addBarrier(tx, row, x, y, x + T, y + 8, 'rail', RAIL_TOP);
            if (!isBridgeRow(row + 1)) addBarrier(tx, row, x, y + T - 8, x + T, y + T, 'rail', RAIL_TOP);
        }
    const br = RIVER.broken;
    for (const tx of [RIVER.x0, RIVER.x1]) {
        const west = tx === RIVER.x0;
        const sx0 = west ? tx * T : tx * T + LIP;
        const sx1 = west ? tx * T + LIP : (tx + 1) * T;
        addBarrier(tx, br, sx0, br * T, sx1, br * T + 8, 'rail', RAIL_TOP);
        addBarrier(tx, br, sx0, (br + 1) * T - 8, sx1, (br + 1) * T, 'rail', RAIL_TOP);
        // orange-and-white detour sawhorses across the outer edge: smash through them to reach the jump
        const ox = west ? tx * T : (tx + 1) * T - 10;
        addBarrier(tx, br, ox, br * T + 10, ox + 10, (br + 1) * T - 10, 'sawhorse', WALL_TOP, { breakable: true });
    }

    // 4. The four Ro-Ro berth arms and the six bascule crossing arms. All are dynamic barriers: `open` toggles them
    // without ever touching the tile data, so the road / walk graphs and the seeded city hash keep their exact shape.
    carveQuays();
    carveBridgeGates();
    resetBarge();
}

// Called once the compounds have added their fences / gates / bollards: builds the per-tile CSR and the heal list.
// (carveRiver() used to finish the table itself, which would have made every later barrier invisible to barriersAt.)
export function sealBarriers() {
    finalizeBarriers();
    breakables = allBarriers.filter((b) => b.breakable);
}

// Reused result: copy fields out immediately. `level` is the stacked floor the surface belongs to (0 = ground plane);
// `upper` marks a world/levels.js deck or ramp (never a bridge deck, so onBridge / bridge audio stay ground-only).
const S = {
    z: 0,
    level: 0,
    upper: false,
    garage: null, // id of the world/garages.js structure the deck belongs to
    water: false,
    deck: false,
    ramp: false,
    gap: false,
    barge: false,
    bascule: false,
    gang: false,
    container: false
};
const smoothK = (k) => k * k * (3 - 2 * k);
// A body well off deck height on a non-bascule bridge row is beneath the span, not on it
const underFixedSpan = (ty, z) => !bridgeByRowAt(ty) && Math.abs(z - DECK_Z) > 2;
// Priority (PR 17): bounds -> the fixed bank approach deck -> closed intact deck -> a lifted bascule leaf (exactly the
// visible foreshortened leaf) -> the barge under an open span -> barge deck / container roof / permanent pier over
// water -> the broken drawbridge ramp -> plain water. The barge never wins over a CLOSED bridge or a leaf.
// `level` (default 0): the highest surface at or below that stacked floor, so a body on level 1 that rolls past the
// edge of its deck gets the ground (or a lower deck) back and falls. Level 0 is exactly the legacy single plane.
// `z` (default DECK_Z = the deck itself) is the height of the body asking. Under a FIXED span (a high-clearance
// overpass that never lifts) a grounded body at barge height (deck 10 / container roof 26) is riding the hull beneath it,
// not standing on the deck above, so it keeps the hull surface; anything at deck height still gets the deck.
export function surfaceAt(wx, wy, level = 0, z = DECK_Z) {
    if (level > 0 && decks.length) {
        for (let L = level; L >= 1; L--) {
            const d = deckAt(wx, wy, L);
            if (!d) continue;
            S.water = S.deck = S.ramp = S.gap = S.barge = S.bascule = S.gang = S.container = false;
            S.z = deckHeight(d, wx, wy);
            S.level = L;
            S.upper = true;
            S.garage = d.garage;
            S.ramp = d.kind === 'kicker'; // a launch lip: stunts.js flies off its edge like any ramp
            return S;
        }
    }
    S.z = 0;
    S.level = 0;
    S.upper = false;
    S.garage = null;
    S.water = S.deck = S.ramp = S.gap = S.barge = S.bascule = S.gang = S.container = false;
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) {
        S.water = true;
        return S;
    }
    const meta = bldgMeta[ty][tx];
    if (meta?.kind === 'bridge') {
        const u = bridgeLiftAt(ty);
        // 1. the fixed approach deck: the outer APPROACH_LEN px of each outer tile ramps from the avenue to DECK_Z
        if (wx < RIVER.hingeW || wx > RIVER.hingeE) {
            const dBank = Math.min(wx - RIVER.x0 * TILE, (RIVER.x1 + 1) * TILE - wx);
            S.deck = true;
            S.z = DECK_Z * smoothK(Math.max(0, Math.min(1, dBank / APPROACH_LEN)));
            return S;
        }
        // 2. closed (or warning): the two 144 px leaves lie flat and meet at the centreline
        if (u <= 0) {
            if (underFixedSpan(ty, z) && bargeSurfaceAt(wx, wy, S)) return S; // riding the hull beneath an overpass
            S.deck = true;
            S.z = DECK_Z;
            return S;
        }
        // 3. lifting: each leaf tilts up from its hinge and foreshortens to TILE*(1-0.62u); beyond its lip is water
        const span = TILE * (1 - LEAF_FOLD * u);
        const hinge = wx < RIVER.center ? RIVER.hingeW : RIVER.hingeE;
        const dLeaf = Math.abs(wx - hinge);
        if (dLeaf <= span) {
            const t = Math.max(0, Math.min(1, dLeaf / span)); // 0 at the hinge, 1 at the lip
            S.ramp = true;
            S.bascule = true;
            S.z = DECK_Z + (BASCULE_LIP_Z - DECK_Z) * u * t;
            return S;
        }
        // 4. the open channel: the barge wins when its hull is right underneath, else it is open water
        if (bargeSurfaceAt(wx, wy, S)) return S;
        S.water = true;
        S.bascule = true; // NOT `gap`: police must not think this is the jumpable broken drawbridge
        return S;
    }
    // the moving deck / container roof / pier over open water
    if (bargeSurfaceAt(wx, wy, S)) return S;
    const t = mapGrid[ty][tx];
    if (t === T_WATER) {
        S.water = true;
        S.gap = meta?.kind === 'gap';
    } else if (t === T_RAMP) {
        const lx = wx - tx * TILE;
        const west = tx === RIVER.x0;
        if (west ? lx < LIP : lx >= LIP) {
            S.ramp = true;
            S.z = RAMP_Z * (west ? lx / LIP : (TILE - lx) / LIP);
        } else {
            S.water = true;
            S.gap = true;
        }
    }
    return S;
}

// The surface under a grounded body on `level` at height z: the next level's deck or ramp once its surface is within
// STEP_UP of the wheels / feet (the foot of a garage ramp), else surfaceAt(level). Legacy surfaceAt with no decks.
// A deck is floor only when its surface is within a step of the feet; a higher one is a CEILING over this spot (the roof
// slab beyond the foot of a ramp, a floor above a car park), so a body coming down a ramp drops to the floor below
// instead of stepping up onto the roof. Looked at from the floor above `level` down to the first one that qualifies.
export function groundSurfaceAt(wx, wy, level, z) {
    if (decks.length) {
        for (let L = Math.min(level + 1, MAX_LEVEL); L >= 1; L--) {
            const dz = deckZAt(wx, wy, L);
            if (dz >= 0 && dz <= z + STEP_UP) return surfaceAt(wx, wy, L);
        }
        return surfaceAt(wx, wy, 0, z);
    }
    return surfaceAt(wx, wy, level, z);
}

// What a falling body that was at height z meets first: the highest deck whose top is at or below z, else the ground
// plane. This is how a jump picks "landed on the next garage roof" versus "fell to the street".
export function surfaceBelow(wx, wy, z) {
    if (decks.length) {
        for (let L = topLevelAt(wx, wy); L >= 1; L--) {
            const dz = deckZAt(wx, wy, L);
            if (dz >= 0 && dz <= z + 0.001) return surfaceAt(wx, wy, L);
        }
    }
    return surfaceAt(wx, wy);
}

// True over the drawbridge's open water, where a cop at speed can still make the jump
export function isGapWater(wx, wy) {
    return surfaceAt(wx, wy).gap;
}

// The intact low barrier covering a point that stops something at height z, or null.
// mode 'walk' lets climbable ladders through. Only barriers of the same stacked `level` count (a barrier without a
// `level` stands on the ground plane, as every legacy one does); `top` is an absolute height either way.
export function lowBarrierAt(px, py, z, walk = false, level = 0) {
    const tx = Math.floor(px / TILE);
    const ty = Math.floor(py / TILE);
    const list = barriersAt(tx, ty);
    if (!list) return null;
    for (const b of list) {
        // A smashed barrier is gone. `walk` = on foot: a climbable segment is an opening (seawall ladder, the impound
        // pedestrian wicket), while a chain-link fence, a gate arm, a bollard or a sawhorse stops walkers exactly like
        // cars do - so nobody phases through the yard fence, only through the wicket or a broken gate.
        if (b.broken || b.open || z >= b.top || (walk && b.climb) || (b.level ?? 0) !== level) continue;
        // A road-side signal post is a thin street fixture: walkers brush past it (a 32 px sidewalk leaves no room to
        // squeeze by), while cars still smash it on impact in update.js.
        if (walk && b.kind === 'signal') continue;
        // Bridge guardrails stand on the elevated deck, not down in the river or on the barge hull passing beneath: a
        // swimmer (open or just-closed span) and a car riding the hull under the bridge both slip underneath at z < deck.
        // Cars and dry walkers ON the deck still hit the rail.
        if (b.kind === 'rail') {
            const s = surfaceAt(px, py);
            if ((walk && player.swimming) || s.water || s.barge) continue;
            // riding the hull under an overpass (a walker only while the player is the one aboard: walkers on the deck above stay railed)
            if ((!walk || player.onBarge) && hullAt(px, py) && underFixedSpan(Math.floor(py / TILE), z)) continue;
        }
        if (px >= b.x0 && px < b.x1 && py >= b.y0 && py < b.y1) return b;
    }
    return null;
}

// Broken barriers are rebuilt once the player has wandered off
export function updateRiver(dt) {
    healTimer -= dt;
    if (healTimer > 0) return;
    healTimer = 1;
    for (const b of breakables) {
        if (!b.broken) continue;
        const cx = (b.x0 + b.x1) / 2;
        const cy = (b.y0 + b.y1) / 2;
        if (Math.hypot(cx - player.x, cy - player.y) > 1800) b.broken = false;
    }
}
