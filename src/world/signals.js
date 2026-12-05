// @ts-check

import { EXPRESSWAY_ROW, MAP_SIZE, TILE, T_ROAD_X } from '../config.js';
import { addBarrier } from './barriers.js';
import { bldgMeta, mapGrid } from './grid.js';
import { DIR_VECS, isRoadCell, junctionKey } from './lanes.js';
import { simClock } from '../sim/clock.js';

// --- PR 22: DETERMINISTIC AVENUE SIGNAL CLOCK ---
// Every 4-way / 3-way avenue junction (T_ROAD_X with 3+ road neighbours) shares one stateless schedule:
// 6.5 s N-S green -> 1.5 s all-red -> 6.5 s E-W green -> 1.5 s all-red. The 2.35 s per-block offset is exactly the
// time a 245 px/s car needs for one 576 px block, so both avenue axes get a green wave. No RNG, no per-tick phase
// storage: signalState() is a pure function of (tile, sim time), which keeps every seeded run reproducible.
export const SIGNAL = {
    NS_GREEN: 0,
    NS_AMBER: 1,
    NS_CLEAR: 2,
    EW_GREEN: 3,
    EW_AMBER: 4,
    EW_CLEAR: 5,
    CAUTION: 6 // a pole is down: uncontrolled blinking-amber yield
};
export const SIGNAL_TIMING = {
    PERIOD: 16,
    GREEN: 6.5,
    AMBER: 1.2,
    CLEAR: 1.5,
    WAVE: 2.35
};

const AXIS_NS = 0;
export const AXIS_EW = 1;

// --- PR 22.5: MERGED DUAL-BEACON HOUSINGS ---
// A lens on EACH side of every approaching leg, set back from the stop line on the sidewalk, showing that approach's
// own colour. Two perpendicular approaches meet on the same sidewalk tile at a corner, so those lenses share ONE
// housing (a metal backboard with two round lenses side by side) and ONE breakable barrier: fewer posts to read, half
// the barrier budget, and a smashed corner degrades the junction exactly as before.
// Lateral 14 px: the road tile paints a 10 px curb band and the widest siren-shifted hull edge stops 7 px inside the
// curb, so a lens never sits in a driving lane, and 14 +- 4 stays inside the 32 px building setback (never a wall).
// Longitudinal: BEHIND the stop line (the near edge of the junction tile), so the 14 px zebra band and the junction
// box stay clear. Near/far asymmetry is what keeps the two lenses of one corner 20 px apart inside the housing.
const POLE_LAT = 14;
const POLE_BACK_NEAR = 14; // right-hand side of travel: the near-side lens a driver reaches first
const POLE_BACK_FAR = 34; // left-hand side: 20 px further back, so a merged housing holds two distinct lenses
const POLE_BACK_STEPS = [0, 4, 10, 16]; // deterministic fallbacks for future maps; this city always fits step 0
const HOUSING_PAD = 6; // barrier box margin around the lenses (nearest edge 8 px clear of the curb)
const HOUSING_PAD_MIN = 4; // fallback when the wider box would clip a wall
const HOUSING_STEP = 1000; // corner-group key stride (sidewalk tile x * 1000 + y; MAP_SIZE is 60)

const records = [];
const byKey = new Map(); // junctionKey(tx, ty) -> junction record (shared with ai.js's turn memory)
let built = false;

export function resetSignals() {
    records.length = 0;
    byKey.clear();
    built = false;
}

// Lens placement is delegated to the city: only it knows a building's setback footprint / interior shell, so it hands
// us a predicate that rejects wall points. Every lens stands on the sidewalk beside its own approach leg, never in the
// road and never inside the junction box.
/**
 * @param {(x: number, y: number, ntx: number, nty: number) => boolean} [canPlace]
 */
export function buildSignals(canPlace = () => false) {
    resetSignals();
    for (let ty = 2; ty < MAP_SIZE - 2; ty++)
        for (let tx = 2; tx < MAP_SIZE - 2; tx++) {
            if (mapGrid[ty][tx] !== T_ROAD_X) continue;
            // The Crosstown Expressway is a limited-access speedway: its carriageway carries no signals at all. Its
            // slip-ramp interchanges stay uncontrolled, which is the same branch ai.js already uses at the bridge heads.
            if (EXPRESSWAY_ROW >= 0 && ty === EXPRESSWAY_ROW) continue;
            let degree = 0;
            for (const v of DIR_VECS) if (isRoadCell(tx + v.dx, ty + v.dy)) degree++;
            if (degree < 3) continue;
            // Bridge heads keep their bascule queue: a signal here would stop cars short of the crossing arm and fight
            // the drawbridge's own hold logic, so those junctions stay uncontrolled.
            let nearBridge = false;
            for (const v of DIR_VECS) if (bldgMeta[ty + v.dy]?.[tx + v.dx]?.kind === 'bridge') nearBridge = true;
            if (nearBridge) continue;
            const bx = (tx - 2) / 4;
            const by = (ty - 2) / 4;
            const rec = {
                tx,
                ty,
                key: junctionKey(tx, ty),
                cx: (tx + 0.5) * TILE,
                cy: (ty + 0.5) * TILE,
                offset: (bx + by) * SIGNAL_TIMING.WAVE,
                dirs: 0, // bitmask of approaches that own a lens; paint is gated on top by markings.markable()
                held: [0, 0, 0, 0], // per-approach hold ramp in sim time (AI box clearance / siren preemption)
                beacons: [], // { x, y, dir, side, axis, housing }
                housings: [], // { handle, x, y, axis, dirs, beacons }
                degraded: false
            };
            // One candidate lens per approach side, grouped by the sidewalk tile it stands on. The near lens of one
            // approach and the far lens of the next meet on the same corner tile, which is exactly the merge.
            const corners = new Map();
            for (let dir = 0; dir < DIR_VECS.length; dir++) {
                const v = DIR_VECS[dir];
                if (!isRoadCell(tx + v.dx, ty + v.dy)) continue; // no leg here (3-way junction, river, ramp)
                for (const side of [1, -1]) {
                    const back0 = side > 0 ? POLE_BACK_NEAR : POLE_BACK_FAR;
                    for (const extra of POLE_BACK_STEPS) {
                        const back = back0 + extra;
                        const lat = POLE_LAT;
                        let x, y;
                        if (dir === 0) {
                            x = tx * TILE - back;
                            y = side > 0 ? (ty + 1) * TILE + lat : ty * TILE - lat;
                        } else if (dir === 2) {
                            x = (tx + 1) * TILE + back;
                            y = side > 0 ? ty * TILE - lat : (ty + 1) * TILE + lat;
                        } else if (dir === 1) {
                            x = side > 0 ? tx * TILE - lat : (tx + 1) * TILE + lat;
                            y = ty * TILE - back;
                        } else {
                            x = side > 0 ? (tx + 1) * TILE + lat : tx * TILE - lat;
                            y = (ty + 1) * TILE + back;
                        }
                        const ntx = Math.floor(x / TILE);
                        const nty = Math.floor(y / TILE);
                        if (!canPlace(x, y, ntx, nty)) continue;
                        const ck = ntx * HOUSING_STEP + nty;
                        let corner = corners.get(ck);
                        if (!corner) corners.set(ck, (corner = { ntx, nty, lenses: [] }));
                        corner.lenses.push({ x, y, dir, side, back });
                        break; // this side is placed
                    }
                }
            }
            for (const corner of corners.values()) {
                const xs = corner.lenses.map((p) => p.x);
                const ys = corner.lenses.map((p) => p.y);
                let box = housingBox(xs, ys, HOUSING_PAD);
                if (!housingFits(box, corner.ntx, corner.nty, canPlace)) {
                    box = housingBox(xs, ys, HOUSING_PAD_MIN);
                    // last resort: the bare per-lens footprint, whose centre canPlace already validated
                    if (!housingFits(box, corner.ntx, corner.nty, canPlace)) box = housingBox(xs, ys, 4);
                }
                // the lens nearest the stop line names the housing (used for the fallen-mast art direction)
                const near = corner.lenses.reduce((a, b) => (b.back < a.back ? b : a), corner.lenses[0]);
                const dirs = corner.lenses.map((p) => p.dir);
                const handle = addBarrier(corner.ntx, corner.nty, box.x0, box.y0, box.x1, box.y1, 'signal', 44, {
                    breakable: true,
                    d: near.dir,
                    dirs
                });
                // lenses side by side: their separation runs across whichever axis the corner does not sit on
                const spreadX = Math.abs(xs[0] - (xs[1] ?? xs[0]));
                const spreadY = Math.abs(ys[0] - (ys[1] ?? ys[0]));
                const housing = {
                    handle,
                    dirs,
                    x: (box.x0 + box.x1) / 2,
                    y: (box.y0 + box.y1) / 2,
                    axis: spreadX >= spreadY ? AXIS_EW : AXIS_NS,
                    beacons: []
                };
                for (const p of corner.lenses) {
                    const lens = {
                        handle,
                        x: p.x,
                        y: p.y,
                        dir: p.dir,
                        side: p.side,
                        axis: axisOfDir(p.dir),
                        housing
                    };
                    housing.beacons.push(lens);
                    rec.beacons.push(lens);
                    rec.dirs |= 1 << p.dir;
                }
                rec.housings.push(housing);
            }
            if (!rec.housings.length) continue; // no clean sidewalk anywhere: leave it uncontrolled (same rule as before)
            records.push(rec);
            byKey.set(rec.key, rec);
        }
    built = true;
    return records;
}

const housingBox = (xs, ys, pad) => ({
    x0: Math.min(...xs) - pad,
    y0: Math.min(...ys) - pad,
    x1: Math.max(...xs) + pad,
    y1: Math.max(...ys) + pad
});

// A housing is one barrier, so its box must stay inside the sidewalk tile it is filed under and clear of walls.
function housingFits(box, ntx, nty, canPlace) {
    if (box.x0 < ntx * TILE || box.x1 > (ntx + 1) * TILE) return false;
    if (box.y0 < nty * TILE || box.y1 > (nty + 1) * TILE) return false;
    return (
        canPlace(box.x0, box.y0, ntx, nty) &&
        canPlace(box.x1, box.y0, ntx, nty) &&
        canPlace(box.x0, box.y1, ntx, nty) &&
        canPlace(box.x1, box.y1, ntx, nty)
    );
}

export const signalAt = (tx, ty) => byKey.get(junctionKey(tx, ty)) ?? null;
export const signalKeyAt = (tx, ty) => {
    const k = junctionKey(tx, ty);
    return byKey.has(k) ? k : -1;
};
export const getSignals = () => records;
export const signalsBuilt = () => built;

// Raw schedule without the degraded override (exposed for tests/tools).
export function phaseAt(tx, ty, t = simClock.now) {
    const rec = signalAt(tx, ty);
    const offset = rec ? rec.offset : 0;
    const p = (((t + offset) % SIGNAL_TIMING.PERIOD) + SIGNAL_TIMING.PERIOD) % SIGNAL_TIMING.PERIOD;
    if (p < 5.3) return SIGNAL.NS_GREEN;
    if (p < 6.5) return SIGNAL.NS_AMBER;
    if (p < 8.0) return SIGNAL.NS_CLEAR;
    if (p < 13.3) return SIGNAL.EW_GREEN;
    if (p < 14.5) return SIGNAL.EW_AMBER;
    return SIGNAL.EW_CLEAR;
}

// The state drivers actually obey: a downed pole turns the junction into blinking-amber caution.
export function signalState(tx, ty, t = simClock.now) {
    const rec = signalAt(tx, ty);
    if (!rec) return null;
    return rec.degraded ? SIGNAL.CAUTION : phaseAt(tx, ty, t);
}

export const axisOfDir = (dir) => (dir === 1 || dir === 3 ? AXIS_NS : AXIS_EW);
export const greenStateFor = (dir) => (axisOfDir(dir) === AXIS_NS ? SIGNAL.NS_GREEN : SIGNAL.EW_GREEN);
export const amberStateFor = (dir) => (axisOfDir(dir) === AXIS_NS ? SIGNAL.NS_AMBER : SIGNAL.EW_AMBER);
export const isGreenFor = (state, dir) => state === greenStateFor(dir);
export const isAmberFor = (state, dir) => state === amberStateFor(dir);

// --- PR 22.5: what ONE lens shows ---
// A lens only ever displays the state of the leg it faces. Two perpendicular legs share a corner housing, so the pair
// side by side reads "my approach" plus "the crossing street" at a glance.
export const LAMP = { GREEN: 0, AMBER: 1, RED: 2, CAUTION: 3 };
export const LAMP_COLOR = [
    0x36e07a, // green
    0xffb000, // amber
    0xff3b2f, // red
    0xffb000 // caution: amber
];
export function stateForDir(state, dir) {
    if (state === SIGNAL.CAUTION) return LAMP.CAUTION;
    if (state === null || state === undefined) return LAMP.GREEN;
    const ns = axisOfDir(dir) === AXIS_NS;
    if (state === (ns ? SIGNAL.NS_GREEN : SIGNAL.EW_GREEN)) return LAMP.GREEN;
    if (state === (ns ? SIGNAL.NS_AMBER : SIGNAL.EW_AMBER)) return LAMP.AMBER;
    return LAMP.RED;
}
export const lampColor = (lamp) => LAMP_COLOR[lamp] ?? LAMP_COLOR[LAMP.RED];
export const beaconColor = (state, dir) => lampColor(stateForDir(state, dir));
// Caution blinks at 1 Hz: 0.5 s on / 0.5 s off. The beacon fill, its hot core and the night pool all ask this one
// function, so they can never drift apart.
export const isBeaconLit = (lamp, nowSec) => lamp !== LAMP.CAUTION || Math.floor(nowSec * 2) % 2 === 0;

// Poll the housing barriers once per tick: cheap (a few handles per junction) and the only mutable signal state.
export function updateSignals() {
    let changed = 0;
    for (const rec of records) {
        const down = rec.housings.some((h) => h.handle.broken);
        if (down !== rec.degraded) {
            rec.degraded = down;
            changed++;
        }
    }
    return changed;
}

// A civilian is legally held at the line even though its approach is green (box clearance / siren preemption). The AI
// calls this from its own hold branch; it only arms a short render ramp, so it adds no state the sim can observe.
export function signalHold(tx, ty, dir, dur = 0.15) {
    const rec = signalAt(tx, ty);
    if (rec) rec.held[dir] = simClock.now + dur;
}

export function signalStats() {
    let degraded = 0;
    let housings = 0;
    let beacons = 0;
    let dual = 0;
    let single = 0;
    for (const r of records) {
        if (r.degraded) degraded++;
        housings += r.housings.length;
        beacons += r.beacons.length;
        for (const h of r.housings) {
            if (h.beacons.length > 1) dual++;
            else single++;
        }
    }
    return { junctions: records.length, housings, beacons, dual, single, degraded };
}

// Colour of an axis, kept for tools/tests that reason in axes rather than legs.
export const axisColor = (state, axis) => beaconColor(state, axis === AXIS_NS ? 1 : 0);
