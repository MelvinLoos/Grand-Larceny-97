// --- CUTSCENE MATH (pure) ---
// Closed-form evaluators for the cutscene archetype: easings, rail poses (a car or ped following a waypoint polyline) and the
// keyframed camera. Everything is a function of time alone, so the runtime, a retry tail (`fromSec`), `restoreCutsceneState`
// and the Studio's scrub preview all agree on where anything is at any `t`. No state, no DOM, no RNG (and nothing may import rng.js).

export const EASE = {
    linear: (u) => u,
    in: (u) => u * u,
    out: (u) => 1 - (1 - u) * (1 - u),
    inOut: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u))
};
const clamp01 = (u) => (u < 0 ? 0 : u > 1 ? 1 : u);
export const ease = (name, u) => (EASE[name] ?? EASE.inOut)(clamp01(u));

// ---- polylines ----
/** @param {{x:number,y:number}[]} pts */
export function makePolyline(pts) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++)
        cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return { pts, cum, len: cum[cum.length - 1] };
}

/** Position at arc length `s` (clamped below 0; extended straight along the last segment beyond the end). */
export function polylineAt(pl, s) {
    const { pts, cum } = pl;
    if (pts.length === 1) return { x: pts[0].x, y: pts[0].y };
    if (s <= 0) s = 0;
    let i = 1;
    while (i < pts.length - 1 && cum[i] < s) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const seg = cum[i] - cum[i - 1];
    const k = seg > 0 ? (s - cum[i - 1]) / seg : 0; // k may exceed 1 on the last segment: the straight extension
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

const LOOKAHEAD = 30; // px: heading is the direction of the path this far ahead, so corners turn smoothly

// ---- rails ----
/**
 * A rail: a speed profile along a polyline, evaluated at `tau` seconds after it starts.
 * @param {{x:number,y:number}[]} points start pose first, then the waypoints (px)
 * @param {{ v0?: number, v1: number, accel?: number, then?: 'stop'|'cruise'|'hold' }} o
 *   v0 -> v1 over `accel` seconds, then constant. `stop` brakes to a halt exactly on the last point, `hold` halts abruptly
 *   there (walkers) and `cruise` keeps rolling straight on.
 */
export function makeRail(points, { v0 = 0, v1, accel = 1, then = 'stop' }) {
    const pl = makePolyline(points);
    const tUp = accel > 0 ? accel : 0;
    const from = accel > 0 ? v0 : v1;
    const dUp = ((from + v1) / 2) * tUp;
    let dDown = 0;
    let tDown = 0;
    if (then === 'stop' && v1 > 0) {
        dDown = Math.min((v1 * Math.max(accel, 1)) / 2, Math.max(0, pl.len - dUp));
        tDown = dDown > 0 ? (2 * dDown) / v1 : 0;
    }
    const dCruise = Math.max(0, pl.len - dUp - dDown);
    const tCruise = v1 > 0 ? dCruise / v1 : 0;
    return { pl, v0: from, v1, tUp, dUp, dDown, tDown, tCruise, then, total: tUp + tCruise + tDown };
}

/** Distance travelled and speed after `tau` seconds on the rail. */
export function railState(r, tau) {
    if (tau <= 0) return { s: 0, speed: r.v0 };
    if (tau < r.tUp)
        return {
            s: r.v0 * tau + ((r.v1 - r.v0) * tau * tau) / (2 * r.tUp),
            speed: r.v0 + ((r.v1 - r.v0) * tau) / r.tUp
        };
    if (r.then === 'cruise') return { s: r.dUp + r.v1 * (tau - r.tUp), speed: r.v1 };
    // stop / hold: the profile ends on the last point
    if (r.then === 'hold') {
        const s = r.dUp + r.v1 * (tau - r.tUp);
        return s >= r.pl.len ? { s: r.pl.len, speed: 0 } : { s, speed: r.v1 };
    }
    const t1 = tau - r.tUp;
    if (t1 < r.tCruise) return { s: r.dUp + r.v1 * t1, speed: r.v1 };
    const u = t1 - r.tCruise;
    if (r.tDown > 0 && u < r.tDown)
        return {
            s: r.dUp + r.v1 * r.tCruise + r.v1 * u - (r.v1 * u * u) / (2 * r.tDown),
            speed: r.v1 * (1 - u / r.tDown)
        };
    return { s: Math.min(r.pl.len, r.dUp + r.v1 * r.tCruise + r.dDown), speed: 0 };
}

/** { x, y, angle, speed, vx, vy, s } at `tau` seconds after the rail started. */
export function railPose(r, tau) {
    const { s, speed } = railState(r, tau);
    const p = polylineAt(r.pl, s);
    const q = polylineAt(r.pl, s + LOOKAHEAD);
    let angle = Math.atan2(q.y - p.y, q.x - p.x);
    if (q.x === p.x && q.y === p.y) {
        // single point / zero-length path: face along the last real segment
        const pts = r.pl.pts;
        const a = pts[Math.max(0, pts.length - 2)];
        const b = pts[pts.length - 1];
        angle = Math.atan2(b.y - a.y, b.x - a.x) || 0;
    }
    return { x: p.x, y: p.y, angle, speed, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, s };
}

// ---- compile ----
/**
 * Everything the runtime and Studio need from a cutscene step, derived once. `step.beats` need not be sorted.
 * Rails are described, not built (building needs the world to resolve LocationRefs): see `poseOf`.
 */
export function compileCutscene(step) {
    const beats = (step.beats ?? [])
        .map((b, i) => ({ ...b, idx: i }))
        .sort((a, b) => a.atSec - b.atSec || a.idx - b.idx);
    const camera = [...(step.camera ?? [])].sort((a, b) => a.atSec - b.atSec);
    /** @type {Record<string, any[]>} */
    const railBeats = {};
    for (const b of beats) if (b.type === 'drive' || b.type === 'walk') (railBeats[b.handle] ??= []).push(b);
    return { dur: step.durationSec, beats, camera, railBeats };
}

/**
 * Where `handle` is at absolute cutscene time `t`, given its declarative start pose and a LocationRef resolver.
 * Rails chain: each starts from where the previous one stood at the new rail's `atSec` (so a car that was cruising keeps going).
 * @param {ReturnType<typeof compileCutscene>} c
 * @param {string} handle
 * @param {number} t
 * @param {{x:number,y:number,angle?:number}} start
 * @param {(ref:any)=>({x:number,y:number}|null)} resolve
 * @returns {{x:number,y:number,angle:number,speed:number,vx:number,vy:number,railed:boolean}}
 */
export function poseOf(c, handle, t, start, resolve) {
    let pose = { x: start.x, y: start.y, angle: start.angle ?? 0, speed: 0, vx: 0, vy: 0, railed: false };
    for (const b of c.railBeats[handle] ?? []) {
        if (b.atSec > t) break;
        const pts = [{ x: pose.x, y: pose.y }];
        for (const ref of b.path) {
            const p = resolve(ref);
            if (p) pts.push({ x: p.x, y: p.y });
        }
        if (pts.length < 2) continue;
        const walk = b.type === 'walk';
        const v1 = b.speedPx ?? (walk ? 58 : 100);
        const rail = makeRail(
            pts,
            walk
                ? { v0: v1, v1, accel: 0, then: 'hold' }
                : { v0: b.fromSpeedPx ?? 0, v1, accel: b.accelSec ?? 1, then: b.then ?? 'stop' }
        );
        // the rail that comes next starts from this rail's pose at the next beat's time
        const next = (c.railBeats[handle] ?? []).find((o) => o.atSec > b.atSec);
        const upto = Math.min(t, next ? next.atSec : t);
        const here = railPose(rail, upto - b.atSec);
        pose = { ...here, railed: true };
    }
    return pose;
}

// ---- camera ----
/**
 * The scripted camera at time `t`.
 * @param {{atSec:number,target:any,zoom?:number|'auto',ease?:string,cut?:boolean}[]} keys sorted by atSec
 * @param {number} t
 * @param {(anchor:any)=>({x:number,y:number}|null)} resolve
 * @param {{ auto?: number, fallback?: {x:number,y:number} }} [ctx] `auto` = the zoom "auto" means right now
 * @returns {{x:number,y:number,zoom:number}|null}
 */
export function cameraAt(keys, t, resolve, ctx = {}) {
    if (!keys.length) return null;
    const autoZoom = ctx.auto ?? 1;
    const zoomOf = (k, prevZoom) => (k.zoom === 'auto' ? autoZoom : (k.zoom ?? prevZoom));
    // resolve every key's zoom in order so an omitted zoom inherits the previous one
    const zooms = [];
    keys.forEach((k, i) => zooms.push(zoomOf(k, i ? zooms[i - 1] : autoZoom)));
    const posOf = (k) => resolve(k.target) ?? ctx.fallback ?? null;
    let i = 0;
    while (i < keys.length - 1 && keys[i + 1].atSec <= t) i++;
    const k0 = keys[i];
    const p0 = posOf(k0);
    if (!p0) return null;
    if (i === keys.length - 1 || t <= k0.atSec) return { x: p0.x, y: p0.y, zoom: zooms[i] };
    const k1 = keys[i + 1];
    const p1 = posOf(k1) ?? p0;
    if (k1.cut) return { x: p0.x, y: p0.y, zoom: zooms[i] }; // holds k0 until k1's time, then the next branch of the loop takes over
    const u = ease(k1.ease ?? 'inOut', (t - k0.atSec) / Math.max(1e-6, k1.atSec - k0.atSec));
    return {
        x: p0.x + (p1.x - p0.x) * u,
        y: p0.y + (p1.y - p0.y) * u,
        zoom: Math.exp(Math.log(zooms[i]) + (Math.log(zooms[i + 1]) - Math.log(zooms[i])) * u)
    };
}
