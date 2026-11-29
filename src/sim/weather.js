import { simClock } from './clock.js';
import { getState } from './rng.js';

// Coastal weather (PR 14). A deterministic, seeded front machine: CLEAR -> OVERCAST -> RAIN -> STORM -> CLEARING.
// The schedule is a pure function of sim time and a private seed taken from the gameplay RNG's *state* on reset, so
// no simRand() draw ever happens during a tick and a run replays exactly from its seed.
//
//  - the first 25 s of a fresh run are CLEAR (keeps golden and traction untouched)
//  - an OVERCAST lead of 20–25 s telegraphs every front before the first drop
//  - each wet front lasts 45–90 s; every second front is guaranteed to escalate into a STORM
//  - a STORM claps thunder every 20–32 s: lightning01 flashes the ambient, thunderCoverT masks 911 calls
//
// `wet01` is the road surface: it soaks up fast in rain and dries over about two minutes afterwards.
export const WX = { CLEAR: 0, OVERCAST: 1, RAIN: 2, STORM: 3, CLEARING: 4 };
export const FIRST_CLEAR_SEC = 25;
export const FRONT_MIN = 45;
export const FRONT_MAX = 90;
export const STORM_RAIN = 0.75; // rain01 above this counts as a storm for thunder and the HUD
export const THUNDER_COVER_SEC = 1.8;
export const LIGHTNING_DECAY_SEC = 0.15;
export const CLEARING_MIN = 10;
export const CLEARING_MAX = 16;
export const OVERCAST_LEAD_MIN = 20;
export const OVERCAST_LEAD_MAX = 25;

let frontSeed = 0x9e3779b9; // replaced by reset() from the gameplay RNG state (read, never drawn)

// mulberry32 as a pure function of (seed, step): the plan never depends on call order
function h(seed, step) {
    let t = (seed + Math.imul(step | 0, 0x9e3779b9)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const smooth = (x) => x * x * (3 - 2 * x);

const STORM_AT = 0.35; // fraction of the wet front that stays plain RAIN before it escalates
const cyc = { gap: 25, lead: 20, rain: 45, clear: 10, base: 0.6, peak: 0.9, storm: true, every: 24 };
let cycK = -1; // cache: steady-state ticks reuse the current cycle's plan

function cycleAt(k) {
    if (k === cycK) return cyc;
    const r = (j) => h(frontSeed, k * 8 + j);
    cyc.gap = k === 0 ? FIRST_CLEAR_SEC : 22 + 26 * r(0);
    cyc.lead = OVERCAST_LEAD_MIN + (OVERCAST_LEAD_MAX - OVERCAST_LEAD_MIN) * r(1);
    cyc.rain = FRONT_MIN + (FRONT_MAX - FRONT_MIN) * r(2);
    cyc.clear = CLEARING_MIN + (CLEARING_MAX - CLEARING_MIN) * r(3);
    cyc.storm = k % 2 === 0 || r(4) < 0.5; // the first front is always a storm: playtesters see one inside 3 min
    cyc.base = 0.45 + 0.27 * r(5);
    cyc.peak = 0.82 + 0.18 * r(6);
    cyc.every = 20 + 12 * r(7);
    cycK = k;
    return cyc;
}

// Cycle start times, extended lazily: one push every ~1.5 minutes, never per tick
let starts = [0];
function cycleStart(k) {
    while (starts.length <= k) {
        const prev = starts.length - 1;
        const c = cycleAt(prev);
        starts.push(starts[prev] + c.gap + c.lead + c.rain + c.clear);
    }
    return starts[k];
}
function findCycle(t) {
    while (starts[starts.length - 1] <= t) cycleStart(starts.length);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= t) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

// The schedule at sim time `t`, written into `plan` (no allocation)
const plan = { kind: WX.CLEAR, rain: 0, overcast: 0, stormT: -1, every: 24 };
export function planAt(t) {
    const k = findCycle(t);
    const c = cycleAt(k);
    const u = t - starts[k];
    const g = c.gap;
    const o = c.lead;
    const rf = c.rain;
    plan.every = c.every;
    plan.stormT = -1;
    if (u < g) {
        plan.kind = WX.CLEAR;
        plan.rain = 0;
        plan.overcast = 0;
    } else if (u < g + o) {
        plan.kind = WX.OVERCAST;
        plan.rain = 0;
        plan.overcast = smooth((u - g) / o);
    } else if (u < g + o + rf) {
        plan.overcast = 1;
        const w = (u - g - o) / rf;
        if (c.storm && w >= STORM_AT) {
            plan.kind = WX.STORM;
            plan.rain = c.peak;
            plan.stormT = u - (g + o + STORM_AT * rf);
        } else {
            plan.kind = WX.RAIN;
            plan.rain = c.storm ? Math.min(c.base, 0.62) : c.base;
        }
    } else if (u < g + o + rf + c.clear) {
        plan.kind = WX.CLEARING;
        plan.rain = 0;
        plan.overcast = 1 - smooth((u - g - o - rf) / c.clear);
    } else {
        plan.kind = WX.CLEAR;
        plan.rain = 0;
        plan.overcast = 0;
    }
    return plan;
}

// Planned rain / cloud at sim time t (pure; tests use these directly)
export const rainAt = (t) => planAt(t).rain;
export const overcastAt = (t) => planAt(t).overcast;
export const kindAt = (t) => planAt(t).kind;

export const weather = {
    override: null, // 0..1 pins the rain strength (?rain= URL parameter, screenshots)
    rain01: 0,
    wet01: 0,
    overcast01: 0, // 0..1 incoming cloud: dims the sky and telegraphs rain
    lightning01: 0, // 1 at a thunderclap, decays over LIGHTNING_DECAY_SEC
    thunderCoverT: 0, // seconds of noise cover left: 911 witnesses are masked
    kind: WX.CLEAR,
    thunder: false, // one-frame flag: update.js plays the rumble
    advisory: false, // one-frame flag: update.js pages the weather front
    advisoryCd: 0,
    stormClap: -1,

    update(dt) {
        const ov = this.override;
        let target, kindT, ovT;
        if (ov !== null) {
            // ?rain= stays a pinned value; the HUD still names the right sky
            target = ov;
            kindT = ov > STORM_RAIN ? WX.STORM : ov > 0.08 ? WX.RAIN : WX.CLEAR;
            ovT = ov > 0.08 ? 1 : 0;
        } else {
            const p = planAt(simClock.now);
            target = p.rain;
            kindT = p.kind;
            ovT = p.overcast;
        }

        if (kindT === WX.OVERCAST && this.kind !== WX.OVERCAST && this.advisoryCd <= 0) {
            this.advisory = true;
            this.advisoryCd = 45; // one advisory per front at most
        }
        this.kind = kindT;
        this.advisoryCd = Math.max(0, this.advisoryCd - dt);

        this.rain01 += (target - this.rain01) * Math.min(1, dt * 0.8);
        this.overcast01 += (ovT - this.overcast01) * Math.min(1, dt * 0.5);
        if (this.rain01 > 0.15) this.wet01 += (1 - this.wet01) * Math.min(1, dt * 0.5);
        else this.wet01 = Math.max(0, this.wet01 - dt / 120);

        this.lightning01 = Math.max(0, this.lightning01 - dt / LIGHTNING_DECAY_SEC);
        this.thunderCoverT = Math.max(0, this.thunderCoverT - dt);

        if (ov === null && kindT === WX.STORM && this.rain01 > STORM_RAIN) {
            const p = planAt(simClock.now);
            if (p.stormT >= 3) {
                const idx = Math.floor((p.stormT - 3) / p.every);
                if (idx > this.stormClap) {
                    this.stormClap = idx;
                    this.lightning01 = 1;
                    this.thunderCoverT = THUNDER_COVER_SEC;
                    this.thunder = true;
                }
            }
        } else this.stormClap = -1;
    },

    reset() {
        this.rain01 = this.wet01 = this.overcast01 = 0;
        this.lightning01 = 0;
        this.thunderCoverT = 0;
        this.kind = WX.CLEAR;
        this.thunder = false;
        this.advisory = false;
        this.advisoryCd = 0;
        this.stormClap = -1;
        frontSeed = getState() >>> 0; // read-only: no gameplay RNG draw
        cycK = -1;
        starts = [0];
    }
};
