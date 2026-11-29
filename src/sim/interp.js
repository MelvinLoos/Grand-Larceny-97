import { stampBulletsPrev } from '../ecs/world.js';
import { bullets, camera, cars, peds, player } from '../state.js';
import { barge } from './barge.js';

// Render interpolation for the fixed-step sim. Before each sim step the previous pose is stamped onto every moving
// thing (px0 / py0 / pa0); just before drawing, positions are swapped for the lerp between that pose and the current
// one, and swapped back right after. Gameplay code only ever sees the true simulated values.
const TELEPORT = 200; // a jump longer than this in one step (respawn, recycle, bay glide) is not smoothed

export const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// Shortest-arc angle lerp: crossing +-PI never spins the long way round
export const lerpAngle = (prev, cur, t) => prev + wrapPi(cur - prev) * t;

const stamp = (e, withAngle) => {
    e.px0 = e.x;
    e.py0 = e.y;
    if (withAngle) e.pa0 = e.angle;
};

export function snapshotPrev() {
    for (const c of cars) stamp(c, true);
    for (const p of peds) stamp(p, true);
    stampBulletsPrev(); // bullets are ECS entities: their previous pose lives in PrevPosition
    stamp(player, true);
    stamp(camera, false);
    stamp(barge, false); // the deck lerps with the cars riding it, so riders never slide under the hull
}

const PLAYER = [player];
const CAMERA = [camera];
const BARGE = [barge];
let saved = new Float64Array(768);
let used = 0;

function swapIn(list, alpha, withAngle) {
    if (used + list.length * 3 > saved.length) {
        const bigger = new Float64Array(Math.max(saved.length * 2, used + list.length * 3));
        bigger.set(saved);
        saved = bigger;
    }
    for (const e of list) {
        saved[used++] = e.x;
        saved[used++] = e.y;
        saved[used++] = withAngle ? e.angle : 0;
        if (e.px0 === undefined || Math.abs(e.x - e.px0) > TELEPORT || Math.abs(e.y - e.py0) > TELEPORT) continue;
        e.x = e.px0 + (e.x - e.px0) * alpha;
        e.y = e.py0 + (e.y - e.py0) * alpha;
        if (withAngle && e.pa0 !== undefined) e.angle = lerpAngle(e.pa0, e.angle, alpha);
    }
}

function swapOut(list, withAngle) {
    for (const e of list) {
        e.x = saved[used++];
        e.y = saved[used++];
        const a = saved[used++];
        if (withAngle) e.angle = a;
    }
}

// useCamera: false while the title attract mode drives the camera by hand each frame
export function applyInterp(alpha, useCamera = true) {
    used = 0;
    swapIn(cars, alpha, true);
    swapIn(peds, alpha, true);
    swapIn(bullets, alpha, false);
    swapIn(PLAYER, alpha, true);
    swapIn(BARGE, alpha, false);
    if (useCamera) swapIn(CAMERA, alpha, false);
    else {
        saved[used++] = camera.x;
        saved[used++] = camera.y;
        saved[used++] = 0;
    }
}

export function restoreInterp() {
    used = 0;
    swapOut(cars, true);
    swapOut(peds, true);
    swapOut(bullets, false);
    swapOut(PLAYER, true);
    swapOut(BARGE, false);
    swapOut(CAMERA, false);
}
