import {
    APPROACH_LEN,
    BARGE_L,
    BARGE_W,
    BARGE_Z,
    BASCULE_LIFT_SEC,
    BASCULE_LOWER_SEC,
    BASCULE_OPEN_SEC,
    BASCULE_WARN_SEC,
    CHANNEL_X0,
    CHANNEL_X1,
    CONTAINER_DY,
    CONTAINER_L,
    CONTAINER_W,
    CONTAINER_Z,
    MAP_SIZE,
    TILE
} from '../config.js';
import { addBarrier, linkBarriers } from '../world/barriers.js';
import { audio } from './audio.js';
import { simClock } from './clock.js';

// --- SCHEDULED RIVER CARGO BARGE & WORKING BASCULE DRAWBRIDGES (PR 16) ---
// A rideable flat deck shuttles between a North Downtown quay and a South Harbor quay on a simClock timetable. It
// holds ~170 px short of every intact bridge (y = 14, 30, 50), asks for that one bridge to lift, then sails under it.
// Only ONE of the three may be non-CLOSED at a time, so two bridges always carry the city's traffic. Nothing here
// touches mapGrid / bldgMeta / zProfile: the quays, the deck and the bascule leaves exist purely in
// river.surfaceAt(), which is why roadGraph, walkGraph and the seeded city hash stay identical.

export const BRIDGE_PHASE = { CLOSED: 0, WARNING: 1, LIFTING: 2, OPEN: 3, LOWERING: 4 };
export const PHASE_NAME = ['CLOSED', 'WARNING', 'LIFTING', 'OPEN', 'LOWERING'];

// Timetable (seconds of sim time from boot). The first departure is past the 10 s golden run and the 25 s
// weather-free window, so nothing moves, sounds or spawns while the golden snapshot is taken.
export const FIRST_DEPART = 22;
export const BARGE_SPEED = 130; // px/s
// One leg is one full channel crossing. The slot has to cover the sailing time (which scales with the map) plus the
// moored loading window plus the bascule holds on the way, so derive it from the berth rows instead of a literal.
export const QUAY_ROW_N = 5;
export const QUAY_ROW_S = MAP_SIZE >= 80 ? 91 : 54; // the south berth sits near the far coast
const LEG_SPAN = (QUAY_ROW_S - QUAY_ROW_N) * TILE; // px between the two berths
export const LEG_SLOT = Math.round(LEG_SPAN / BARGE_SPEED) + 34; // sail + load + up to three bridge holds
const ACCEL = 40;
const DECEL = 60;
const HL = BARGE_L / 2; // 190
const HW = BARGE_W / 2; // 66
export const HOLD_GAP = 170; // bow-to-bridge gap while waiting for the leaves
const REQUEST_DIST = 780; // bow-to-bridge gap at which the bridge is asked to lift
const CLEAR_MARGIN = 180; // stern must be this far past the far edge before the leaves may come down
const HELD_ROUTE_COST = 400; // a bridge held up on purpose: police route round it (finite, so the flow field never strands them)
export const BRIDGE_OPEN_COST = 45; // extra flow-field cost per tile of the opening bridge
const HORN_EVERY = 6;
const BERTH_SNAP = 6; // px: the exponential brake asymptotes ~4 px short, so the berth "arrival" is a small disc

export const smooth01 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// --- QUAYS: two PERMANENT concrete Ro-Ro piers, their heads staggered to leave a clear barge channel ---
// Each pier fills a seawall cut in one channel column, straddles the block-row/avenue boundary above its berth row, and
// reaches PIER_REACH px into the channel; the two heads therefore leave a 140 px slot through which the 132 px barge
// sails with 4 px to spare. When she is made fast the pier deck extends the last 4 px over the lip to her hull. Cars may
// drive out onto a pier at any time; a head gate stops them at the water when the barge is away.
const PIER_REACH = 146; // px from the bank seawall to the pier head
const PIER_ADVANCE = 100; // px from the berth row's top edge to the pier band's north edge
const PIER_H = 88; // pier band height
const BERTH_CHANNEL_X = ((CHANNEL_X0 + CHANNEL_X1 + 1) / 2) * TILE; // channel centreline

function makeQuay(id, row, bank) {
    const y0 = row * TILE + PIER_ADVANCE;
    const y1 = y0 + PIER_H;
    const berthY = (row + 1) * TILE; // the avenue row the berth opens onto
    const west = bank === 'west';
    const bankPx = west ? CHANNEL_X0 * TILE : (CHANNEL_X1 + 1) * TILE;
    const headX = west ? bankPx + PIER_REACH : bankPx - PIER_REACH;
    return {
        id,
        berthX: BERTH_CHANNEL_X,
        berthY,
        tiles: [
            [west ? CHANNEL_X0 : CHANNEL_X1, row],
            [west ? CHANNEL_X0 : CHANNEL_X1, row + 1]
        ],
        pier: { x0: west ? bankPx : headX, x1: west ? headX : bankPx, y0, y1 },
        bank,
        headX,
        gapX: west ? headX + 4 : headX - 4 // the barge's near hull edge when made fast
    };
}

export const QUAYS = [makeQuay('north', QUAY_ROW_N, 'west'), makeQuay('south', QUAY_ROW_S, 'east')];
const NORTH = QUAYS[0];
const SOUTH = QUAYS[1];

// The seawall segments a berth opens. river.carveRiver() skips exactly these walls / bollards, nothing else changes.
export function isQuayMouth(tx, ty, d) {
    for (const q of QUAYS) {
        // the bank-side edge of the berth tiles is the Ro-Ro mouth (west bank -> d 2, east bank -> d 0)
        const want = q.bank === 'west' ? 2 : 0;
        if (d !== want || tx !== q.tiles[0][0]) continue;
        if (ty === q.tiles[0][1] || ty === q.tiles[1][1]) return true;
    }
    return false;
}

// --- STATE ---
export const barge = {
    x: NORTH.berthX,
    y: NORTH.berthY,
    dx: 0,
    dy: 0,
    speed: 0,
    dir: 1, // +1 southbound, -1 northbound
    leg: 0,
    state: 'DOCKED', // DOCKED | SAIL | HOLD
    moored: 'north', // 'north' | 'south' | null
    holdRow: 0,
    hornT: 0,
    px0: 0, // interpolation stamps (sim/interp.js)
    py0: 0
};

export const BRIDGES = [];
let bridgeByRow = new Array(MAP_SIZE).fill(null);
const liftAtRow = new Float32Array(MAP_SIZE); // O(1) lookup for the hot surfaceAt path
const routeCost = new Float32Array(MAP_SIZE); // per-row flow-field surcharge while that bridge is open
let river = null;
let northArm = [];
let southArm = [];
let ready = false;

export const bargeIsReady = () => ready;
export const bridgeByRowAt = (row) => (row >= 0 && row < MAP_SIZE ? bridgeByRow[row] : null);
export const bridgeLiftAt = (row) => (row >= 0 && row < MAP_SIZE ? liftAtRow[row] : 0);
const spanX0 = () => (river ? river.x0 : CHANNEL_X0);
const spanX1 = () => (river ? river.x1 : CHANNEL_X1);

// Called from river.carveRiver() once the city grid exists
export function initBarge(riverConfig) {
    river = riverConfig;
    BRIDGES.length = 0;
    for (const row of river.bridges)
        BRIDGES.push({
            row,
            phase: BRIDGE_PHASE.CLOSED,
            timer: 0,
            lift01: 0,
            gates: [],
            x: river.center,
            y: (row + 0.5) * TILE
        });
    bridgeByRow = new Array(MAP_SIZE).fill(null);
    for (const b of BRIDGES) bridgeByRow[b.row] = b;
    ready = true;
}
// --- BARRIERS: permanent pier side parapets + head gates (open only while made fast there) and six crossing arms ---
export function carveQuays() {
    const place = (q) => {
        const p = q.pier;
        const midY = q.tiles[1][1] * TILE; // tile-row boundary between the two berth tiles
        const rowN = q.tiles[0][1]; // north row
        const rowS = q.tiles[1][1]; // south row
        const colPier = Math.floor((p.x0 + p.x1) / 2 / TILE); // the pier's own (bank) column
        const colHead = Math.floor(q.headX / TILE); // head sits in the centre channel column (28)
        const railT = 8;
        // side parapets so a car cannot roll off the pier into the river
        addBarrier(colPier, rowN, p.x0, p.y0, p.x1, p.y0 + railT, 'wall', 14, { d: 3 });
        addBarrier(colPier, rowS, p.x0, p.y1 - railT, p.x1, p.y1, 'wall', 14, { d: 1 });
        // head safety gate: two row halves, linked, filed under the centre channel tile the front bumper reaches
        const gN = addBarrier(colHead, rowN, q.headX - 2, p.y0, q.headX + 16, midY, 'gate', 14, { breakable: false });
        const gS = addBarrier(colHead, rowS, q.headX - 2, midY, q.headX + 16, p.y1, 'gate', 14, { breakable: false });
        linkBarriers(gN, gS);
        return [gN, gS];
    };
    northArm = place(NORTH);
    southArm = place(SOUTH);
}

export function carveBridgeGates() {
    const hingeW = CHANNEL_X0 * TILE + APPROACH_LEN;
    const hingeE = (CHANNEL_X1 + 1) * TILE - APPROACH_LEN;
    for (const b of BRIDGES) {
        const y0 = b.row * TILE + 10;
        const y1 = (b.row + 1) * TILE - 10;
        // The arms sit on the fixed approach deck, a full tile clear of the N-S avenue lanes, so a stopped East/Westbound
        // car never blocks the cross avenue.
        b.gates = [
            addBarrier(CHANNEL_X0, b.row, hingeW - 6, y0, hingeW + 6, y1, 'gate', 14, { breakable: true }),
            addBarrier(CHANNEL_X1, b.row, hingeE - 6, y0, hingeE + 6, y1, 'gate', 14, { breakable: true })
        ];
    }
}

// --- RESET (boot, and every populateWorld restart) ---
export function resetBarge() {
    barge.x = NORTH.berthX;
    barge.y = NORTH.berthY;
    barge.dx = barge.dy = 0;
    barge.speed = 0;
    barge.dir = 1;
    barge.leg = 0;
    barge.state = 'DOCKED';
    barge.moored = 'north';
    barge.holdRow = 0;
    barge.hornT = 0;
    barge.px0 = barge.x;
    barge.py0 = barge.y;
    for (const b of BRIDGES) {
        b.phase = BRIDGE_PHASE.CLOSED;
        b.timer = 0;
        b.lift01 = 0;
        b.holdUntil = 0;
        b.missionForced = false;
    }
    liftAtRow.fill(0);
    routeCost.fill(0);
    for (const b of BRIDGES) for (const g of b.gates) g.open = true;
    for (const g of northArm) g.open = true; // moored north at boot
    for (const g of southArm) g.open = false;
}

export function bridgeOpenCount() {
    let n = 0;
    for (const b of BRIDGES) if (b.phase !== BRIDGE_PHASE.CLOSED) n++;
    return n;
}

// Bare hull footprint half-extents for a fast rejection before the finer probes
const inHull = (wx, wy) => Math.abs(wx - barge.x) <= HW + 2 && Math.abs(wy - barge.y) <= HL + 2;
export const hullAt = inHull;

// True when a barge-local point (dx, dy) lies over one of the two fore/aft shipping containers (centred on dy = ±DY)
export function overContainerLocal(dx, dy) {
    if (Math.abs(dx) > CONTAINER_W / 2) return false;
    const half = CONTAINER_L / 2;
    return Math.abs(dy - CONTAINER_DY) <= half || Math.abs(dy + CONTAINER_DY) <= half;
}

// The barge deck, its solid container roofs, or a permanent pier at a world point, written into S. Returns true on a hit.
// Over a container the surface is CONTAINER_Z (the rideable roof); elsewhere on the hull it is the BARGE_Z deck.
export function bargeSurfaceAt(wx, wy, S) {
    if (inHull(wx, wy)) {
        S.deck = true;
        S.barge = true;
        const dx = wx - barge.x;
        const dy = wy - barge.y;
        if (overContainerLocal(dx, dy)) {
            S.container = true;
            S.z = CONTAINER_Z;
        } else {
            S.z = BARGE_Z;
        }
        return true;
    }
    // A permanent pier deck (z ramps from the bank up to BARGE_Z); extended the last few px over the lip when made fast.
    for (const q of QUAYS) {
        const p = q.pier;
        let x0 = p.x0;
        let x1 = p.x1;
        if (barge.moored === q.id) {
            if (q.bank === 'west')
                x1 = q.gapX; // north: reach east to the hull's port side
            else x0 = q.gapX; // south: reach west to the hull's starboard side
        }
        if (wx < x0 || wx > x1 || wy < p.y0 || wy > p.y1) continue;
        const d = q.bank === 'west' ? wx - p.x0 : p.x1 - wx; // distance up the ramp from the bank edge
        S.deck = true;
        S.gang = true;
        S.z = BARGE_Z * smooth01(clamp01(d / 48));
        return true;
    }
    return false;
}

// True while a point sits on a permanent pier (so a coaming / kerb clamp must not squeeze a car off it)
export function onPier(wx, wy) {
    for (const q of QUAYS) {
        const p = q.pier;
        const x1 = barge.moored === q.id && q.bank === 'west' ? q.gapX : p.x1;
        const x0 = barge.moored === q.id && q.bank === 'east' ? q.gapX : p.x0;
        if (wx >= x0 && wx <= x1 && wy >= p.y0 && wy <= p.y1) return true;
    }
    return false;
}

// Push a point (car / walker with `radius`) out of the two solid container rects by the smallest axis, so nobody can
// drive or walk through a container standing on the deck. Returns true when it moved.
export function bargeContainerResolve(o, radius = 15) {
    const dx = o.x - barge.x;
    const dy = o.y - barge.y;
    const hw = CONTAINER_W / 2 + radius;
    const hl = CONTAINER_L / 2 + radius;
    for (const cy of [-CONTAINER_DY, CONTAINER_DY]) {
        const rx = dx;
        const ry = dy - cy;
        if (Math.abs(rx) >= hw || Math.abs(ry) >= hl) continue;
        const px = hw - Math.abs(rx);
        const py = hl - Math.abs(ry);
        if (px < py) o.x = barge.x + (rx >= 0 ? hw : -hw);
        else o.y = barge.y + cy + (ry >= 0 ? hl : -hl);
        return true;
    }
    return false;
}

// A point inside (or within `pad` of) a container footprint — used to keep a bailing driver out of the container box
export function bargeContainerSolid(wx, wy, pad = 0) {
    if (!inHull(wx, wy)) return false;
    const dx = wx - barge.x;
    const dy = wy - barge.y;
    if (Math.abs(dx) > CONTAINER_W / 2 + pad) return false;
    const half = CONTAINER_L / 2 + pad;
    return Math.abs(dy - CONTAINER_DY) <= half || Math.abs(dy + CONTAINER_DY) <= half;
}
// --- BASCULE PHASES ---
function setPhase(b, phase) {
    b.phase = phase;
    b.timer = 0;
    // arms are down from WARNING through LOWERING; a smashed arm comes back intact for the next lift
    if (phase === BRIDGE_PHASE.CLOSED) {
        b.lift01 = 0;
        b.holdUntil = 0;
        for (const g of b.gates) g.open = true;
    } else {
        for (const g of b.gates) {
            g.broken = false;
            g.open = false;
        }
        if (phase === BRIDGE_PHASE.WARNING) audio.bridgeBell(b.x, b.y);
    }
    liftAtRow[b.row] = b.lift01;
    routeCost[b.row] =
        phase === BRIDGE_PHASE.CLOSED ? 0 : b.holdUntil > simClock.now ? HELD_ROUTE_COST : BRIDGE_OPEN_COST;
}

/**
 * Raise a bascule on purpose (a favor, or a betrayal): the normal WARNING -> LIFTING -> OPEN sequence, then held open until
 * `holdSec` have passed. A bridge that is already up has its hold extended. Refused while another bridge is open, as for the barge.
 */
export function forceBridge(row, holdSec) {
    const b = bridgeByRow[row];
    if (!b) return false;
    const until = simClock.now + BASCULE_WARN_SEC + BASCULE_LIFT_SEC + holdSec;
    if (b.phase !== BRIDGE_PHASE.CLOSED) {
        if (b.phase === BRIDGE_PHASE.LOWERING) return false; // already coming down: ask again in a moment
        b.holdUntil = Math.max(b.holdUntil || 0, until);
        routeCost[row] = HELD_ROUTE_COST;
        return true;
    }
    if (bridgeOpenCount() > 0) return false;
    b.holdUntil = until;
    setPhase(b, BRIDGE_PHASE.WARNING);
    return true;
}

/** `lift_bridge` (a mission raised it): like forceBridge, but remembered so a failed job / retry can put the span back. */
export function forceBridgeForMission(row, holdSec) {
    const b = bridgeByRow[row];
    const wasClosed = !!b && b.phase === BRIDGE_PHASE.CLOSED;
    const ok = forceBridge(row, holdSec);
    if (ok && wasClosed) b.missionForced = true;
    return ok;
}

/**
 * Undoes every mission-raised bascule: dropped at once and closed, so a retry's hand-off always gets a fresh WARNING -> LIFTING
 * cycle instead of an open chasm or a refused forceBridge. A span the barge is crossing only loses its hold (the barge owns it).
 */
export function resetMissionBridges() {
    for (const b of BRIDGES) {
        if (!b.missionForced) continue;
        b.missionForced = false;
        b.holdUntil = 0;
        if (b.phase === BRIDGE_PHASE.CLOSED) continue;
        if (bargeOnSpan(b)) routeCost[b.row] = BRIDGE_OPEN_COST;
        else setPhase(b, BRIDGE_PHASE.CLOSED);
    }
}

export const bridgeHeld = (row) => (bridgeByRow[row]?.holdUntil || 0) > simClock.now;

export function requestBridge(row) {
    const b = bridgeByRow[row];
    if (!b || b.phase !== BRIDGE_PHASE.CLOSED) return false;
    if (bridgeOpenCount() > 0) return false; // never two bridges open at once
    setPhase(b, BRIDGE_PHASE.WARNING);
    return true;
}

function sternCleared(b) {
    const stern = barge.y - barge.dir * HL;
    const far = barge.dir > 0 ? (b.row + 1) * TILE : b.row * TILE;
    return (stern - far) * barge.dir >= CLEAR_MARGIN;
}

// The barge's bow has reached this bridge and its stern has not cleared it: the leaves must not come down on it
function bargeOnSpan(b) {
    if (barge.state !== 'SAIL') return false;
    const bow = barge.y + barge.dir * HL;
    const near = barge.dir > 0 ? b.row * TILE : (b.row + 1) * TILE;
    return (bow - near) * barge.dir > -CLEAR_MARGIN && !sternCleared(b);
}

function stepBridges(dt) {
    for (const b of BRIDGES) {
        if (b.phase === BRIDGE_PHASE.CLOSED) continue;
        // the leaves come down the moment the barge is clear, so the next crossing is not starved
        // raised on purpose: stay up until the hold lapses (then the normal rules lower it, never onto a crossing barge)
        if (b.phase === BRIDGE_PHASE.OPEN && b.holdUntil > simClock.now) {
            b.lift01 = 0.85;
            b.timer = BASCULE_OPEN_SEC;
            liftAtRow[b.row] = b.lift01;
            continue;
        }
        if (b.phase === BRIDGE_PHASE.OPEN && sternCleared(b)) {
            setPhase(b, BRIDGE_PHASE.LOWERING);
            continue;
        }
        b.timer += dt;
        let next = b.phase;
        switch (b.phase) {
            case BRIDGE_PHASE.WARNING:
                b.lift01 = 0;
                if (b.timer >= BASCULE_WARN_SEC) next = BRIDGE_PHASE.LIFTING;
                break;
            case BRIDGE_PHASE.LIFTING:
                b.lift01 = 0.15 + 0.7 * smooth01(b.timer / BASCULE_LIFT_SEC);
                if (b.timer >= BASCULE_LIFT_SEC) next = BRIDGE_PHASE.OPEN;
                break;
            case BRIDGE_PHASE.OPEN:
                b.lift01 = 0.85;
                if (b.timer >= BASCULE_OPEN_SEC && !bargeOnSpan(b)) next = BRIDGE_PHASE.LOWERING;
                break;
            case BRIDGE_PHASE.LOWERING:
                b.lift01 = 0.85 - 0.7 * smooth01(b.timer / BASCULE_LOWER_SEC);
                if (b.timer >= BASCULE_LOWER_SEC) next = BRIDGE_PHASE.CLOSED;
                break;
        }
        if (next !== b.phase) setPhase(b, next);
        else liftAtRow[b.row] = b.lift01;
    }
}
// --- BARGE TIMETABLE & MOTION ---
const departsAt = (leg) => FIRST_DEPART + leg * LEG_SLOT;
const berthFor = (dir) => (dir > 0 ? SOUTH : NORTH);

// The next bridge ahead of the bow: distance from the bow to its near edge (negative once we are on it)
function nextBridgeAhead() {
    const bow = barge.y + barge.dir * HL;
    let best = null;
    let bestD = Infinity;
    for (const b of BRIDGES) {
        const near = barge.dir > 0 ? b.row * TILE : (b.row + 1) * TILE;
        const d = (near - bow) * barge.dir;
        if (d <= -TILE) continue; // already behind us: never let a passed bridge win the scan
        if (d < bestD) {
            bestD = d;
            best = b;
        }
    }
    return best ? { b: best, d: bestD } : null;
}

function dock(q) {
    barge.x = q.berthX;
    barge.y = q.berthY;
    barge.speed = 0;
    barge.state = 'DOCKED';
    barge.moored = q.id;
    barge.leg++;
    for (const g of q.id === 'north' ? northArm : southArm) g.open = true;
    for (const g of q.id === 'north' ? southArm : northArm) g.open = false;
}

function stepBarge(dt) {
    const px = barge.x;
    const py = barge.y;
    if (barge.state === 'DOCKED') {
        barge.speed = 0;
        if (simClock.now >= departsAt(barge.leg)) {
            barge.state = 'SAIL';
            barge.moored = null;
            barge.dir = barge.leg % 2 === 0 ? 1 : -1;
            for (const g of northArm) g.open = false;
            for (const g of southArm) g.open = false;
        }
    } else {
        const q = berthFor(barge.dir);
        let stopDist = (q.berthY - barge.y) * barge.dir; // remaining distance to the berth

        if (barge.state === 'SAIL') {
            const nb = nextBridgeAhead();
            if (nb) {
                const b = nb.b;
                if (nb.d > 0 && nb.d <= REQUEST_DIST && b.phase === BRIDGE_PHASE.CLOSED) requestBridge(b.row);
                if (b.phase !== BRIDGE_PHASE.OPEN && nb.d > -TILE) {
                    const hold = nb.d - HOLD_GAP;
                    if (hold > 0 && hold < stopDist) stopDist = hold;
                }
            }
        }

        const want =
            stopDist <= BERTH_SNAP ? 0 : Math.min(BARGE_SPEED, Math.sqrt(2 * DECEL * Math.max(0, stopDist - 4)));
        const stopY = barge.y + barge.dir * stopDist; // the holding point or the berth
        const dv = want - barge.speed;
        barge.speed += Math.max(-DECEL * dt, Math.min(ACCEL * dt, dv));
        if (barge.speed < 0) barge.speed = 0;
        barge.y += barge.dir * barge.speed * dt;
        // a barge cannot overshoot its holding point: clamp exactly onto the line
        if ((stopY - barge.y) * barge.dir < 0) {
            barge.y = stopY;
            barge.speed = 0;
        }

        if (stopDist <= BERTH_SNAP && barge.speed < 4) {
            barge.speed = 0;
            const nb = barge.state === 'SAIL' ? nextBridgeAhead() : null;
            if (nb) {
                barge.state = 'HOLD';
                barge.holdRow = nb.b.row;
                barge.hornT = 0;
            } else dock(q);
        }

        if (barge.state === 'HOLD') {
            barge.speed = 0;
            barge.hornT -= dt;
            if (barge.hornT <= 0) {
                audio.foghorn(barge.x, barge.y + barge.dir * HL);
                barge.hornT = HORN_EVERY;
            }
            const b = bridgeByRow[barge.holdRow];
            if (b && b.phase === BRIDGE_PHASE.CLOSED) requestBridge(b.row); // a deferred request gets another go
            if (b && b.phase === BRIDGE_PHASE.OPEN) barge.state = 'SAIL';
        }
    }
    barge.dx = barge.x - px;
    barge.dy = barge.y - py;
}

// --- ONE SIM STEP (update.js, before the player controls and every vehicle) ---
export function stepRiver(dt) {
    if (!ready) return;
    stepBridges(dt);
    stepBarge(dt);
}

// Flow-field surcharge for a tile: the whole span of the bridge that is currently opening costs +45
export function bridgeTileCost(tx, ty) {
    if (ty < 0 || ty >= MAP_SIZE || tx < spanX0() || tx > spanX1()) return 0;
    return routeCost[ty];
}

// Distance (px) from a traffic car to the crossing arm it must stop behind, or -1 when nothing is in the way
const STOP_CAP = 620;
export function bridgeStopAhead(c) {
    if (c.roadDir !== 0 && c.roadDir !== 2) return -1;
    const row = Math.floor(c.y / TILE);
    if (routeCost[row] === 0) return -1;
    const east = c.roadDir === 0;
    // stop behind the crossing arm on the fixed approach deck, clear of the N-S avenue
    const gateX = east ? CHANNEL_X0 * TILE + APPROACH_LEN : (CHANNEL_X1 + 1) * TILE - APPROACH_LEN;
    const d = (gateX - c.x) * (east ? 1 : -1);
    return d > 0 && d < STOP_CAP ? d : -1;
}
