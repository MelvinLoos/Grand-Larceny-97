import { TILE, T_ALLEY, T_BAY, T_BLDG, T_GRASS, T_PAVEMENT } from '../config.js';
import { isOnScreen, isRoadCell, isRoadTileType, tileAtWorld } from '../city.js';
import { MAX_EID } from '../ecs/refs.js';
import { isBridgeTile } from '../river.js';
import { cars, peds, player } from '../state.js';
import { PF, particles } from '../world/pools.js';
import { audio } from './audio.js';
import { weather } from './weather.js';

// --- WET-ROAD TYRE SPRAY & CURBSIDE PUDDLES (PR 16) ---
// Pure street feedback driven by weather.wet01, which stays high through the rain and for ~2 minutes while the
// asphalt dries. Nothing here draws from the gameplay RNG: a private LCG keeps the golden run's stream untouched,
// and every entry point is gated on wet01 so a dry boot spawns not one particle.
const SPRAY_MIN_SPEED = 90; // px/s: below this nothing kicks up
const SPRAY_WET_MIN = 0.18; // rain, or a street that is still drying
const PUDDLE_WET_MIN = 0.45; // gutters only hold standing water once the road is properly soaked
const PUDDLE_MIN_SPEED = 155; // px/s to throw a fan of water across the kerb
const STARTLE_R = 55; // px: a pedestrian this close to the splash jumps back

const C_NEAR = '#d8ecff'; // blue-white mist
const C_FAR = '#9cc2e6';

// Per-car fractional spray accumulator, indexed by entity id (never a JS property on the ECS wrapper)
export const sprayAcc = new Float32Array(MAX_EID);
let seed = 0x9e3779b9;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
let splashCd = 0;

export function resetSpray() {
    seed = 0x9e3779b9;
    sprayAcc.fill(0);
    splashCd = 0;
}

const HARD = new Set([T_BAY, T_ALLEY]);
// Tyre water needs a hard, wet surface: asphalt, a bridge deck or a concrete apron (never grass or pavement)
function hardGround(wx, wy) {
    const t = tileAtWorld(wx, wy);
    if (isRoadTileType(t) || HARD.has(t)) return true;
    return isBridgeTile(Math.floor(wx / TILE), Math.floor(wy / TILE));
}

// Four wheel contact points. The fan spreads with speed and sideways slip.
export function updateTireSpray(dt) {
    const wet = weather.wet01;
    if (!(wet > SPRAY_WET_MIN)) return;
    let budget = 24; // hard cap per tick: a whole street of traffic still leaves the particle pool room
    for (const c of cars) {
        const eid = c.eid;
        if (!eid) continue;
        if (c.airborne || c.sink > 0 || !c.driver || c.speed < SPRAY_MIN_SPEED || !hardGround(c.x, c.y)) {
            sprayAcc[eid] = 0;
            continue;
        }
        if (!isOnScreen(c.x, c.y, 160)) continue;
        const rate = Math.min(34, 6 + 26 * (c.speed / 540)) * wet;
        const acc = sprayAcc[eid] + rate * dt;
        let n = Math.floor(acc);
        sprayAcc[eid] = acc - n;
        if (n <= 0) continue;
        if (n > budget) n = budget;
        budget -= n;
        const fx = Math.cos(c.angle);
        const fy = Math.sin(c.angle);
        const rx = -fy;
        const ry = fx;
        const ah = c.spec.l * 0.34;
        const aw = c.spec.w * 0.36;
        const spread = 18 + 60 * Math.min(1, (c.slip || 0) / 120) + (c.handbrake ? 26 : 0);
        for (let k = 0; k < n; k++) {
            const side = k & 1 ? 1 : -1;
            const axle = k & 2 ? 1 : -1;
            particles.spawn(
                c.x + fx * ah * axle + rx * aw * side,
                c.y + fy * ah * axle + ry * aw * side,
                c.vx * 0.22 + (rnd() - 0.5) * spread,
                c.vy * 0.22 + (rnd() - 0.5) * spread,
                2 + Math.floor(rnd() * 2),
                rnd() < 0.5 ? C_NEAR : C_FAR,
                0.25 + rnd() * 0.2,
                0.45,
                PF.SQUARE
            );
        }
    }
}

// --- PUDDLES: a pure hash of the tile, so the renderer and the splash trigger agree without any shared state ---
// Only gutter tiles (a road cell touching pavement, grass or a building) can hold water.
export function puddleAt(tx, ty) {
    if (!isRoadCell(tx, ty)) return 0;
    let gutter = false;
    for (let d = 0; d < 4; d++) {
        const nx = tx + (d === 0 ? 1 : d === 2 ? -1 : 0);
        const ny = ty + (d === 1 ? 1 : d === 3 ? -1 : 0);
        const t = tileAtWorld((nx + 0.5) * TILE, (ny + 0.5) * TILE);
        if (t === T_PAVEMENT || t === T_BLDG || t === T_GRASS) {
            gutter = true;
            break;
        }
    }
    if (!gutter) return 0;
    return (((tx * 73856093) ^ (ty * 19349663)) >>> 0) % 100 < 42 ? 1 : 0;
}

// Deterministic in-tile spot for the renderer's puddle sprite (no allocation)
export function puddleSpot(tx, ty, out) {
    const h = ((tx * 83492791) ^ Math.imul(ty, 2654435761)) >>> 0;
    out.x = tx * TILE + 26 + (h % 92);
    out.y = ty * TILE + 26 + ((h >>> 8) % 92);
    out.r = 9 + ((h >>> 16) % 11);
    return out;
}

// A player car hammering through a gutter puddle: a water fan, a soft hiss, and a startled step back from the kerb.
// Zero damage and zero heat: this is street theatre, not an attack.
export function updatePuddleSplash(dt) {
    if (splashCd > 0) splashCd = Math.max(0, splashCd - dt);
    const pc = player.inCar;
    if (!pc || splashCd > 0) return;
    if (weather.wet01 <= PUDDLE_WET_MIN || pc.speed < PUDDLE_MIN_SPEED || pc.airborne || pc.sink > 0) return;
    if (!hardGround(pc.x, pc.y)) return;
    if (!puddleAt(Math.floor(pc.x / TILE), Math.floor(pc.y / TILE))) return;
    splashCd = 0.25;
    audio.puddleSplash(pc.x, pc.y);
    const fx = Math.cos(pc.angle);
    const fy = Math.sin(pc.angle);
    for (let i = 0; i < 10; i++) {
        const a = Math.atan2(fy, fx) + (rnd() - 0.5) * 1.5;
        const sp = 90 + rnd() * 150;
        particles.spawn(
            pc.x + fx * pc.spec.l * 0.4,
            pc.y + fy * pc.spec.l * 0.4,
            Math.cos(a) * sp,
            Math.sin(a) * sp,
            2 + Math.floor(rnd() * 2),
            rnd() < 0.5 ? C_NEAR : '#f2f8f6',
            0.3 + rnd() * 0.2,
            0.4,
            PF.SQUARE
        );
    }
    for (const p of peds) {
        if (p.hp <= 0) continue;
        const dx = p.x - pc.x;
        const dy = p.y - pc.y;
        if (dx * dx + dy * dy > STARTLE_R * STARTLE_R) continue;
        p.panicTimer = Math.max(p.panicTimer, 1.8);
        const l = Math.hypot(dx, dy) || 1;
        p.kbx = (dx / l) * 90;
        p.kby = (dy / l) * 90;
    }
}
