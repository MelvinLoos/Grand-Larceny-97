import { cutscene, mission } from './state.js';
import { OP_NAMES } from './sim/events.js';

// --- CUTSCENE SKIP (shell side, DOM-free so tests can drive it) ---
// A skip is a fast-forward: the remaining fixed ticks run headless, back to back, behind a black card, and the sim has no idea
// anything was skipped. That is what makes "skipped" and "watched" end in exactly the same world (clock, RNG, traffic, the
// bridge cycle, every flag). Only presentation is dropped: the sounds, captions and banners of the ticks nobody saw.

/** `armed`: the first press arms the prompt; `running`: the step id being fast-forwarded (null otherwise). */
export const skip = { armedUntil: 0, requested: false, running: null };

/** Press Space / Esc / Enter / pad A-B / tap while a scene plays. Returns 'armed' | 'skip' | 'ignored'. */
export function cutsceneKey(now = performance.now()) {
    if (!cutscene.active || !cutscene.skippable || skip.running || skip.requested) return 'ignored';
    if (now < skip.armedUntil) {
        skip.requested = true;
        return 'skip';
    }
    skip.armedUntil = now + 2000;
    return 'armed';
}
export const skipArmed = (now = performance.now()) => now < skip.armedUntil;

// What a tick nobody watches may not deliver: every audio one-shot plus the transient HUD/DOM ones.
const HUD_KEEP = new Set([
    'hudDirty',
    'dialogue',
    'dialogueClose',
    'shopPrompt',
    'radioHide',
    'breath',
    'wantedCooling',
    'district'
]);
const HUD_DROP = new Set(['pager', 'banner', 'bark', 'caption', 'captionHide', 'buzz', 'hpLoss', 'radioShow']);
const isAudioOp = (name) => !HUD_KEEP.has(name) && !HUD_DROP.has(name) && OP_NAMES.includes(name);
/** Should this op reach the shell during a fast-forward? `last`: the hand-off tick, which is shown. */
export const keepOp = (name, last) =>
    last ? name !== 'caption' && name !== 'captionHide' : !HUD_DROP.has(name) && !isAudioOp(name);

/**
 * Runs the scene's remaining ticks. `tick(dt)` = snapshotPrev + update; `drain(fn)` = events.drain; `deliver(name, args)` = the shell.
 * Stops after `budgetMs` of wall time (the next frame continues) or when the scene is over; returns true once it is.
 */
export function fastForward({ tick, drain, deliver, step = 1 / 60, budgetMs = 8, now = () => performance.now() }) {
    const id = skip.running ?? mission.step;
    skip.running = id;
    const t0 = now();
    for (;;) {
        tick(step);
        const over = !cutscene.active || mission.step !== id;
        drain((name, args) => keepOp(name, over) && deliver(name, args));
        if (over) {
            skip.running = null;
            skip.requested = false;
            skip.armedUntil = 0;
            return true;
        }
        if (now() - t0 >= budgetMs) return false;
    }
}
