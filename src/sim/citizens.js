import { isOnScreen } from '../city.js';
import { newPed } from '../ecs/peds.js';
import { HAIR_COLORS, SHIRT_COLORS, SKIN_TONES } from '../palette.js';
import { peds, player } from '../state.js';
import { TIER } from '../world/chunks.js';
import { colorId, colorStr } from '../world/colors.js';
import { walkEdges, walkNodeAt, walkNodes } from '../world/roadgraph.js';
import { TILE, MAP_SIZE } from '../config.js';
import { simClock } from './clock.js';
import { getState } from './rng.js';
import { temperOf } from './human.js';
import { tierOf } from './tiers.js';
import { weather } from './weather.js';
import { worldClock } from './worldclock.js';

// --- CITIZEN TABLE (spec §4.3): the whole city's ambient people as rows, simulated at the tier they are in ---
// ACTIVE rows are real peds (hydrated). WARM rows (10 Hz) and MACRO rows (1 Hz, sliced) walk the sidewalk graph on
// a schedule with no physics. All of it uses a private RNG, so it never disturbs the gameplay random stream.
export const CAP = 8192;
export const CF = { ALIVE: 1, HYDRATED: 2 };
export const life = { enabled: false }; // the browser turns it on; the golden harness leaves the old spawner alone

export const citizens = {
    count: 0,
    x: new Float32Array(CAP),
    y: new Float32Array(CAP),
    node: new Uint16Array(CAP), // walk node the citizen is heading for / standing on
    home: new Uint16Array(CAP),
    work: new Uint16Array(CAP),
    hangout: new Uint16Array(CAP),
    shirt: new Uint8Array(CAP),
    hair: new Uint8Array(CAP),
    skin: new Uint8Array(CAP),
    flags: new Uint8Array(CAP),
    tier: new Uint8Array(CAP),
    seed: new Uint32Array(CAP),
    reviveT: new Float32Array(CAP) // seconds until a dead citizen is replaced by a new one at home
};
const pedOf = new Array(CAP).fill(null); // hydrated ped per row (cold)
// Schedule: 07:00-17:00 -> work, 17:00-23:00 -> hangout, 23:00-07:00 -> home (real WorldClock time)
const WORK_FROM = 7;
const HANGOUT_FROM = 17;
const HOME_FROM = 23;
const HURRY = 1.3; // "out of the rain" pace for un-panicked walkers
let phase = 0; // 0 home, 1 work, 2 hangout (refreshed once per tick)
const WALK = 46;
const SLICE = Math.ceil(CAP / 60); // rows scanned per tick, so the table is covered once a second
export const SLICE_ROWS = SLICE;

// mulberry32 as a pure function of (seed, step): a row's choices never depend on the order rows are visited
function hash(seed, step) {
    let t = (seed + Math.imul(step | 0, 0x9e3779b9)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const nodeX = (n) => (walkNodes.tx[n] + 0.5) * TILE;
const nodeY = (n) => (walkNodes.ty[n] + 0.5) * TILE;

function randomNodeNear(seed, step, from, radiusTiles) {
    for (let k = 0; k < 24; k++) {
        const n = Math.floor(hash(seed, step + k) * walkNodes.count);
        if (
            Math.abs(walkNodes.tx[n] - walkNodes.tx[from]) + Math.abs(walkNodes.ty[n] - walkNodes.ty[from]) <=
            radiusTiles
        )
            return n;
    }
    return from;
}

let cursor = 0;
let ticks = 0;
let wakeCursor = 0;
let wakeCredit = 0; // deterministic spawn throttle credit (no RNG draws)

function fillRow(i, seed) {
    const c = citizens;
    c.seed[i] = seed;
    c.home[i] = Math.floor(hash(seed, 1) * walkNodes.count);
    c.work[i] = randomNodeNear(seed, 10, c.home[i], 28);
    c.hangout[i] = randomNodeNear(seed, 40, c.home[i], 20);
    c.node[i] = c.home[i];
    c.x[i] = nodeX(c.home[i]);
    c.y[i] = nodeY(c.home[i]);
    c.shirt[i] = colorId(SHIRT_COLORS[Math.floor(hash(seed, 70) * SHIRT_COLORS.length)]);
    c.hair[i] = colorId(HAIR_COLORS[Math.floor(hash(seed, 71) * HAIR_COLORS.length)]);
    c.skin[i] = colorId(SKIN_TONES[Math.floor(hash(seed, 72) * SKIN_TONES.length)]);
    c.flags[i] = CF.ALIVE;
    c.tier[i] = TIER.MACRO;
    c.reviveT[i] = 0;
    pedOf[i] = null;
}

// Fills the table (a fixed function of the run's seed; no draws from the sim RNG)
export function initCitizens(n = 1500) {
    cursor = ticks = wakeCursor = 0;
    wakeCredit = 0;
    phase = phaseAt(worldClock.tod());
    citizens.count = walkNodes.count ? Math.min(n, CAP) : 0;
    const base = getState();
    for (let i = 0; i < citizens.count; i++) fillRow(i, (base + Math.imul(i + 1, 0x9e3779b1)) >>> 0);
}

// Time-of-day schedule leg: 0 home, 1 work, 2 hangout
export function phaseAt(tod) {
    return tod >= WORK_FROM && tod < HANGOUT_FROM ? 1 : tod >= HANGOUT_FROM && tod < HOME_FROM ? 2 : 0;
}

const dest = (i) => (phase === 1 ? citizens.work[i] : phase === 2 ? citizens.hangout[i] : citizens.home[i]);

// Ambient density: streets thin out late at night and in heavy rain (deterministic, no RNG draw)
export function citizenDensity() {
    const td = worldClock.tod();
    const late = td >= HOME_FROM || td < WORK_FROM;
    return (late ? 0.55 : 1) * (weather.rain01 > 0.35 ? 0.6 : 1);
}

// Spawn throttle: accumulated credit lets exactly `citizenDensity()` of the requested spawns through
export function ambientWakeAllowed() {
    wakeCredit += citizenDensity();
    if (wakeCredit < 1) return false;
    wakeCredit -= 1;
    return true;
}

// Next node for a walker standing on `n` heading to `d`: the neighbour closest to it, else a deterministic wander
function nextNode(n, d, seed, step) {
    let best = -1;
    let bestD = Infinity;
    const s = walkNodes.start[n];
    const e = walkNodes.start[n + 1];
    for (let k = s; k < e; k++) {
        const to = walkEdges.to[k];
        const dist = Math.abs(walkNodes.tx[to] - walkNodes.tx[d]) + Math.abs(walkNodes.ty[to] - walkNodes.ty[d]);
        if (dist < bestD) {
            bestD = dist;
            best = to;
        }
    }
    const here = Math.abs(walkNodes.tx[n] - walkNodes.tx[d]) + Math.abs(walkNodes.ty[n] - walkNodes.ty[d]);
    if (best < 0) return n;
    if (bestD >= here && e > s) return walkEdges.to[s + Math.floor(hash(seed, step) * (e - s))];
    return best;
}

// Walks a row `dt` seconds toward its destination (straight lines between adjacent nodes)
function walk(i, dt) {
    const c = citizens;
    // everyone un-panicked hurries out of heavy rain (hydrated peds do the same in update.js)
    let left = WALK * (weather.rain01 > 0.35 ? HURRY : 1) * dt;
    const d = dest(i);
    for (let hop = 0; hop < 8 && left > 0; hop++) {
        const tx = nodeX(c.node[i]);
        const ty = nodeY(c.node[i]);
        const dx = tx - c.x[i];
        const dy = ty - c.y[i];
        const dist = Math.hypot(dx, dy);
        if (dist > left) {
            c.x[i] += (dx / dist) * left;
            c.y[i] += (dy / dist) * left;
            return;
        }
        c.x[i] = tx;
        c.y[i] = ty;
        left -= dist;
        if (c.node[i] === d) return;
        c.node[i] = nextNode(c.node[i], d, c.seed[i], Math.floor(simClock.now));
    }
}

function settle(i) {
    // a hydrated ped went away: dehydrate (alive) or mourn (dead)
    const p = pedOf[i];
    const c = citizens;
    pedOf[i] = null;
    c.flags[i] &= ~CF.HYDRATED;
    if (p.hp <= 0) {
        c.flags[i] &= ~CF.ALIVE;
        c.reviveT[i] = 60;
        return;
    }
    c.x[i] = p.x;
    c.y[i] = p.y;
    const tn = walkNodeAt[Math.floor(p.y / TILE) * MAP_SIZE + Math.floor(p.x / TILE)];
    if (tn >= 0) c.node[i] = tn;
}

// One tick of the A-Life: a slice of rows is classified and moved. WARM rows move every 6th tick at 10 Hz, MACRO
// rows once a second as the slice reaches them; fixed work per tick (SLICE rows), so it is deterministic.
export function updateCitizens() {
    const c = citizens;
    if (!c.count) return;
    ticks++;
    phase = phaseAt(worldClock.tod()); // one clock read per tick
    for (let k = 0; k < SLICE; k++) {
        const i = cursor;
        cursor = (cursor + 1) % c.count;
        if (!(c.flags[i] & CF.ALIVE)) {
            if ((c.reviveT[i] -= 1) <= 0) fillRow(i, (c.seed[i] + 0x1234567) >>> 0);
            continue;
        }
        if (c.flags[i] & CF.HYDRATED) {
            const p = pedOf[i];
            if (p.eid === 0) settle(i);
            else {
                c.x[i] = p.x;
                c.y[i] = p.y;
            }
        }
        c.tier[i] = tierOf(c.x[i], c.y[i], c.tier[i]);
        if (c.flags[i] & CF.HYDRATED) continue;
        if (c.tier[i] === TIER.MACRO) walk(i, 1);
    }
    if (ticks % 6 === 0)
        for (let i = 0; i < c.count; i++)
            if (c.tier[i] !== TIER.MACRO && (c.flags[i] & (CF.ALIVE | CF.HYDRATED)) === CF.ALIVE) walk(i, 0.1);
}

// An ambient civilian steps into the world: the nearest-in-table citizen that is in the active bubble, 520..900 px
// from the player and off screen. Null when there is none (the caller falls back to the old random spawner).
export function wakeCitizen() {
    const c = citizens;
    for (let k = 0; k < c.count; k++) {
        const i = (wakeCursor + k) % c.count;
        if ((c.flags[i] & (CF.ALIVE | CF.HYDRATED)) !== CF.ALIVE || c.tier[i] !== TIER.ACTIVE) continue;
        const d = Math.hypot(c.x[i] - player.x, c.y[i] - player.y);
        if (d < 520 || d > 900 || isOnScreen(c.x[i], c.y[i], 120)) continue;
        wakeCursor = (i + 1) % c.count;
        const p = newPed({
            x: c.x[i],
            y: c.y[i],
            angle: Math.floor(hash(c.seed[i], 90) * 4) * (Math.PI * 0.5),
            speed: WALK,
            color: colorStr[c.shirt[i]],
            role: 'civilian',
            hair: colorStr[c.hair[i]],
            skin: colorStr[c.skin[i]],
            hp: 25,
            panicTimer: 0,
            shootTimer: 0.6
        });
        // The same citizen keeps the same temperament every time it hydrates: the row's own seed decides (PR 15),
        // overwriting the temporary one allocPed() derived from the entity id.
        p.traitSeed = c.seed[i];
        p.temper = temperOf(c.seed[i]);
        peds.push(p);
        pedOf[i] = p;
        c.flags[i] |= CF.HYDRATED;
        return p;
    }
    return null;
}
export const citizenCounts = () => {
    const t = [0, 0, 0];
    let hydrated = 0;
    let dead = 0;
    for (let i = 0; i < citizens.count; i++) {
        if (!(citizens.flags[i] & CF.ALIVE)) dead++;
        else if (citizens.flags[i] & CF.HYDRATED) hydrated++;
        else t[citizens.tier[i]]++;
    }
    return { active: t[0], warm: t[1], macro: t[2], hydrated, dead };
};
