import { cameraAt, compileCutscene, poseOf } from '../../src/sim/missions/cutscene-math.js';
import { cutsceneHandleAt } from './world-refs.js';

// Where everything in a cutscene is at time `t`, in the same closed-form maths the game runs (cutscene-math.js), so the
// Studio's scrub preview shows exactly what the runtime would do. Pure: the caller supplies `toPx(LocationRef)` -> { x, y }.

/** @returns {{ actors: {handle:string,x:number,y:number,angle:number,railed:boolean}[], cam: {x:number,y:number,zoom:number}|null }} */
export function previewAt(step, t, toPx) {
    const c = compileCutscene(step);
    const at = cutsceneHandleAt(step);
    const start = (h) => {
        const p = at[h] ? toPx(at[h]) : null;
        return p ? { x: p.x, y: p.y, angle: 0 } : null;
    };
    const actors = [];
    const posOf = {};
    for (const h of Object.keys(at)) {
        const s0 = start(h);
        if (!s0) continue;
        const pose = poseOf(c, h, t, s0, toPx);
        posOf[h] = pose;
        actors.push({ handle: h, x: pose.x, y: pose.y, angle: pose.angle, railed: pose.railed });
    }
    const anchor = (a) => {
        if (a === 'player') return posOf[step.handoff?.player] ?? null;
        if (typeof a === 'string') return posOf[a] ?? null;
        return a?.type ? toPx(a) : null;
    };
    return { actors, cam: cameraAt(c.camera, t, anchor, { auto: 1 }) };
}
