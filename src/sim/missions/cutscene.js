import { WIDX } from '../../config.js';
import { isOnScreen } from '../../city.js';
import { driveZoomTarget, footZoomTarget } from '../../camera-zoom.js';
import { boardCar, triggerExplosion } from '../../combat.js';
import { freeCar } from '../../ecs/cars.js';
import { freePed } from '../../ecs/peds.js';
import { camera, cars, cutscene, mission, particles, peds, player, view } from '../../state.js';
import { audio } from '../audio.js';
import { OP, emit } from '../events.js';
import { hash01 } from '../human.js';
import { applyEffects } from './dialogue.js';
import { cameraAt, compileCutscene, poseOf } from './cutscene-math.js';
import { resolveLocation } from './spots.js';

// --- CUTSCENE RUNTIME (Phase 7) ---
// Drives one `cutscene` step: a scripted camera, timed beats, kinematic actors (rails) and the hand-off back to the player.
// Rules this module keeps (tests/cutscene.test.js and the skip-parity test enforce them):
//   - ZERO simRand draws: scripted blasts and gunfire use hash01 streams seeded from "<mission>:<step>:<beat>"; this file may not
//     import rng.js (eslint). A watched scene and a fast-forwarded one therefore leave the same RNG state.
//   - Every actor pose is a closed-form function of the cutscene time (cutscene-math.js), so a retry tail, a skip and the
//     Studio scrub preview all agree.
//   - Inactive = no effect anywhere: every hook elsewhere is gated on `cutscene.active` / `cutscene.lock` / `c.rail` / `c.ghost`.

/** @type {null | { step: any, c: any, keys: any[], fired: number, starts: Record<string, any>, fires: any[], captionUntil: number, ghostXY: any, mid: string }} */
let run = null;

const idSeed = (s) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
};
/** A deterministic [0,1) stream for one beat (never the gameplay RNG). */
const streamFor = (beatIdx) => {
    const seed = idSeed(`${run?.mid}:${run?.step.id}:${beatIdx}`);
    let n = 0;
    return () => hash01(seed, n++);
};

const cache = new WeakMap();
const compiled = (step) => {
    let c = cache.get(step);
    if (!c) cache.set(step, (c = compileCutscene(step)));
    return c;
};

/** An anchor -> { x, y }: "player", a spawn handle, a LocationRef, or a bare { x, y } (a chained scene's start). */
function resolveAnchor(a) {
    if (a == null) return null;
    if (a === 'player') return { x: player.x, y: player.y };
    if (typeof a === 'string') {
        const e = mission.entities[a];
        return e ? { x: e.x, y: e.y } : null;
    }
    if (a.type) return resolveLocation(a);
    return Number.isFinite(a.x) ? { x: a.x, y: a.y } : null;
}

const autoZoom = () => {
    const car = player.inCar;
    return car ? driveZoomTarget(view.short, car.speed) : footZoomTarget(view.short, camera.footSpeed, false);
};

function readCamera(t) {
    if (!run?.keys.length) return null;
    return cameraAt(run.keys, t, resolveAnchor, { auto: autoZoom(), fallback: { x: player.x, y: player.y } });
}

// ---- state changes shared by a live beat and a retry tail ----
function seatPlayer(car) {
    if (!car || car.hp <= 0 || !car.spec || player.inCar === car) return;
    const old = player.inCar;
    if (old) {
        // car-to-car: leave the old one parked and empty before taking the new wheel
        old.aiMode = 'parked';
        old.driver = false;
        old.rail = false;
        old.vx = old.vy = old.speed = 0;
        player.inCar = null;
        // the same handle respawned (a retry): the stale copy of the getaway car must not linger beside the fresh one
        if (old.missionCar && old.missionTag && old.missionTag === car.missionTag) {
            const i = cars.indexOf(old);
            if (i >= 0) freeCar(cars.splice(i, 1)[0]);
        }
    }
    boardCar(car);
    player.x = car.x;
    player.y = car.y;
    player.angle = car.angle;
}

function wreckCar(e, rng) {
    if (!e?.spec || e.hp <= 0) return;
    e.hp = 0;
    e.color = '#27272a';
    e.burnT = 20 + rng() * 10;
}

function despawn(handle) {
    const e = mission.entities[handle];
    if (!e) return;
    if (e.spec) {
        if (player.inCar === e) return;
        const i = cars.indexOf(e);
        if (i >= 0) freeCar(cars.splice(i, 1)[0]);
    } else {
        const i = peds.indexOf(e);
        if (i >= 0) freePed(peds.splice(i, 1)[0]);
    }
    delete mission.entities[handle];
}

const spawnsOnly = (effects = []) => effects.filter((e) => e.type === 'spawn_entity');

/** The "state" half of a beat: what a retry tail must rebuild for a beat that sits before the re-entry time. */
function applyStateBeat(b) {
    switch (b.type) {
        case 'seat_player':
            return seatPlayer(mission.entities[b.handle]);
        case 'despawn':
            return despawn(b.handle);
        case 'effects':
            return applyEffects(spawnsOnly(b.effects));
        case 'explode':
            if (b.wreck && typeof b.at === 'string') wreckCar(mission.entities[b.at], streamFor(b.idx));
            return;
        default:
    }
}

function fireBeat(b) {
    switch (b.type) {
        case 'caption':
            emit(OP.caption, b.speaker, b.mood || 'neutral', b.text);
            cutscene.caption = { speaker: b.speaker, mood: b.mood || 'neutral', text: b.text };
            run.captionUntil = b.atSec + (b.durationSec ?? 3);
            return;
        case 'gunfire':
            run.fires.push({
                ...b,
                end: b.atSec + (b.durationSec ?? 1.5),
                rate: b.rateHz ?? 6,
                shots: 0,
                seed: idSeed(`${run.mid}:${run.step.id}:${b.idx}`)
            });
            return;
        case 'explode': {
            const p = resolveAnchor(b.at);
            if (!p) return;
            triggerExplosion(p.x, p.y, b.radiusPx ?? 125, false, 1, 0, streamFor(b.idx), !b.damage);
            if (b.wreck && typeof b.at === 'string') wreckCar(mission.entities[b.at], streamFor(b.idx));
            return;
        }
        case 'effects':
            return applyEffects(b.effects);
        default:
            return applyStateBeat(b);
    }
}

// ---- scripted gunfire: cosmetic only (a muzzle flash, a tracer, a report); no bullets, no damage, no crime ----
function tickFires(t) {
    for (const f of run.fires) {
        if (t < f.atSec || t > f.end + 1e-9) continue;
        const due = Math.floor((t - f.atSec) * f.rate) + 1;
        while (f.shots < due) {
            const a = resolveAnchor(f.from);
            const b = resolveAnchor(f.at);
            f.shots++;
            if (!a || !b) continue;
            const jitter = (hash01(f.seed, f.shots * 2) - 0.5) * 0.12;
            const ang = Math.atan2(b.y - a.y, b.x - a.x) + jitter;
            const src = typeof f.from === 'string' ? mission.entities[f.from] : null;
            if (src && !src.spec) src.angle = ang;
            const mx = a.x + Math.cos(ang) * 14;
            const my = a.y + Math.sin(ang) * 14;
            particles.spawn(mx, my, Math.cos(ang) * 40, Math.sin(ang) * 40, 5, '#fde68a', 0.07, 0.6);
            for (let k = 1; k <= 3; k++) {
                const d = k * 38;
                particles.spawn(
                    mx + Math.cos(ang) * d,
                    my + Math.sin(ang) * d,
                    Math.cos(ang) * 700,
                    Math.sin(ang) * 700,
                    2,
                    '#fff7d6',
                    0.1,
                    0.4
                );
            }
            audio.shoot(WIDX.pistol, a.x, a.y);
        }
    }
}

// ---- ambient traffic ghosting (zero RNG: they are hidden and held, never respawned) ----
function updateGhosts() {
    const r = run?.step.suppress?.trafficRadiusPx ?? 0;
    if (cutscene.active && r > 0) {
        if (!run.ghostXY) {
            const first = run.keys.find((k) => k.target != null);
            run.ghostXY = resolveAnchor(run.step.suppress.center ?? first?.target);
        }
        const g = run.ghostXY;
        if (g) {
            for (const c of cars) {
                if (c.ghost || c.aiMode !== 'traffic' || c.missionCar || c === player.inCar || c.hp <= 0) continue;
                if (Math.hypot(c.x - g.x, c.y - g.y) >= r) continue;
                c.ghost = true;
                c.vx = c.vy = c.speed = 0;
                cutscene.ghosts.push(c);
            }
        }
        return;
    }
    if (!cutscene.ghosts.length) return;
    // after the scene each ghost returns once nobody can see it appear
    cutscene.ghosts = cutscene.ghosts.filter((c) => {
        if (cutscene.active || isOnScreen(c.x, c.y, 200)) return true;
        c.ghost = false;
        return false;
    });
}

// ---- actors ----
function startPose(handle, e) {
    return (run.starts[handle] ??= { x: e.x, y: e.y, angle: e.angle ?? 0 });
}

function applyRails(t) {
    for (const handle of Object.keys(run.c.railBeats)) {
        const e = mission.entities[handle];
        if (!e || e.hp <= 0) continue;
        const pose = poseOf(run.c, handle, t, startPose(handle, e), resolveLocation);
        if (!pose.railed) continue;
        e.x = pose.x;
        e.y = pose.y;
        e.angle = pose.angle;
        e.rail = true;
        if (e.spec) {
            e.vx = pose.vx;
            e.vy = pose.vy;
            e.speed = pose.speed;
            if (player.inCar === e) {
                player.x = pose.x;
                player.y = pose.y;
                player.angle = pose.angle;
            }
        }
    }
}

function clearRails() {
    for (const e of Object.values(mission.entities)) if (e) e.rail = false;
}

// ---- lifecycle ----
/**
 * Begins `step`. `fromSec` > 0 is a retry tail: the state half of every earlier beat is rebuilt and the clock resumes there.
 * @param {any} step @param {{ fromSec?: number }} [o]
 */
export function startCutscene(step, { fromSec = 0 } = {}) {
    const chained = cutscene.active;
    const c = compiled(step);
    let keys = c.camera;
    if (chained && keys.length && keys[0].atSec > 0)
        keys = [{ atSec: 0, target: { x: camera.x, y: camera.y }, zoom: camera.zoom }, ...keys]; // continue from the live shot
    run = { step, c, keys, fired: 0, starts: {}, fires: [], captionUntil: 0, ghostXY: null, mid: mission.id ?? '' };

    cutscene.active = true;
    cutscene.runId++;
    cutscene.stepId = step.id;
    cutscene.t = fromSec;
    cutscene.dur = step.durationSec;
    cutscene.lock = true;
    cutscene.barsOut = false;
    cutscene.relW = 0;
    cutscene.skippable = step.skippable !== false;
    cutscene.caption = null;

    // Whatever the player was doing stops dead: a car driven into a trigger at speed must not coast, unsteered, into water
    player.vx = 0;
    player.vy = 0;
    const car = player.inCar;
    if (car && !car.rail) car.vx = car.vy = car.speed = car.throttle = 0;

    // a retry tail: the earlier beats' state is rebuilt, the rest (captions, one-shot effects, blasts) never re-fires
    while (run.fired < c.beats.length && c.beats[run.fired].atSec < fromSec) applyStateBeat(c.beats[run.fired++]);
    applyRails(fromSec);

    cutscene.cam = readCamera(fromSec); // set before the first updateCamera so the entry tick never shows the old position
    if (cutscene.cam) {
        camera.x = cutscene.cam.x;
        camera.y = cutscene.cam.y;
        camera.zoom = camera.targetZoom = cutscene.cam.zoom;
    }
    updateGhosts();
}

/** Is `step` the scene currently running? (The runner starts a cutscene lazily, on the first tick the mission is active.) */
export const cutsceneRunning = (step) => run?.step === step;

/**
 * Rebuilds the END state of a cutscene without playing it: its onStart spawns, the state half of every beat, the actors at
 * their final rail poses (at rest). Used for a retry with `tailSec: 0` and for cutscenes earlier in the path of a resumed mission.
 * `seat` also seats the player (handoff.player / seat_player beats); `effects` also runs handoff.effects.
 * @param {any} step @param {{ seat?: boolean, effects?: boolean }} [o]
 */
export function restoreCutsceneState(step, { seat = false, effects = false } = {}) {
    const keep = run;
    run = {
        step,
        c: compiled(step),
        keys: [],
        fired: 0,
        starts: {},
        fires: [],
        captionUntil: 0,
        ghostXY: null,
        mid: mission.id ?? ''
    };
    applyEffects(spawnsOnly(step.onStart));
    for (const b of run.c.beats) if (b.type !== 'seat_player' || seat) applyStateBeat(b);
    applyRails(step.durationSec);
    for (const e of Object.values(mission.entities)) {
        if (!e?.rail) continue;
        e.rail = false;
        if (e.spec) e.vx = e.vy = e.speed = 0;
    }
    if (seat && step.handoff?.player) seatPlayer(mission.entities[step.handoff.player]);
    if (effects) applyEffects(step.handoff?.effects ?? []);
    run = keep;
}

/** Advances one fixed tick. Returns true on the tick the scene reaches its end (the runner then hands off). */
export function tickCutscene(step, dt) {
    if (!run || run.step !== step) return false;
    cutscene.t += dt;
    const t = cutscene.t;
    while (run.fired < run.c.beats.length && run.c.beats[run.fired].atSec <= t) fireBeat(run.c.beats[run.fired++]);
    applyRails(t);
    tickFires(t);
    cutscene.cam = readCamera(t);
    cutscene.barsOut = t >= cutscene.dur - 0.35;
    if (cutscene.caption && t >= run.captionUntil) {
        cutscene.caption = null;
        emit(OP.captionHide);
    }
    updateGhosts();
    return t >= cutscene.dur;
}

/**
 * The hand-off: seat the named player vehicle, release the rails (a rolling hand-off keeps the car's velocity) and run
 * `handoff.effects`. Runs on every exit path, so a watched scene, a skipped one and a retry tail all end identically.
 */
export function finishCutscene(step) {
    const h = step.handoff;
    if (h?.player) seatPlayer(mission.entities[h.player]);
    const mine = player.inCar;
    for (const e of Object.values(mission.entities)) {
        if (!e?.rail) continue;
        e.rail = false;
        if (e.spec && !(e === mine && h?.rolling !== false)) e.vx = e.vy = e.speed = 0;
    }
    applyEffects(h?.effects ?? []);
}

/** Gives the controls and the camera back (or, `chained`, keeps the letterbox up for the next scene). */
export function releaseCutscene(chained) {
    if (cutscene.caption) emit(OP.captionHide);
    cutscene.caption = null;
    if (chained) {
        run = null;
        return;
    }
    cutscene.active = false;
    cutscene.lock = false;
    cutscene.cam = null;
    cutscene.barsOut = true;
    cutscene.relW = 1;
    run = null;
}

/** The mission failed, completed or was reset mid-scene: drop everything the scene held. */
export function abortCutscene() {
    if (!cutscene.active && !run && !cutscene.ghosts.length) return;
    clearRails();
    for (const c of cutscene.ghosts) c.ghost = false;
    cutscene.ghosts = [];
    if (cutscene.caption) emit(OP.captionHide);
    cutscene.caption = null;
    cutscene.active = false;
    cutscene.lock = false;
    cutscene.cam = null;
    cutscene.relW = 0;
    cutscene.barsOut = false;
    run = null;
}

/** Per tick, whatever the step: lets ghosted traffic return once it is off screen. */
export const tickCutsceneGhosts = updateGhosts;
