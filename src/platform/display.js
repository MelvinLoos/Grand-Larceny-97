import { enterFullscreen, lockLandscape, wakeLock } from './caps.js';
import { CAST_KEY } from './mode.js';
import { getSmooth } from './settings.js';

// Render-resolution policy for TV layouts and Cast mode. Pure helpers + one DOM applier; none of it touches the sim.

export const TV_TIERS = [
    { w: 1920, h: 1080 },
    { w: 1280, h: 720 }
];
const STEP_DOWN_FPS = 35; // under this for 3 s: 1080p -> 720p
const WARN_FPS = 22; // under this for 8 s at 720p: tell the player this screen is struggling
export const CAST_STEER_TAU = 0.07; // seconds of steering damping against 60-120 ms of display lag

/** Device pixel ratio the renderer should use: the cap, then (TV layouts) the internal-resolution ceiling. */
export function resolveDpr(devicePixelRatio, game, w, h) {
    let dpr = Math.min(devicePixelRatio || 1, game.dprCap);
    if (game.renderMax && w > 0 && h > 0) dpr = Math.min(dpr, game.renderMax.w / w, game.renderMax.h / h);
    return dpr;
}

/**
 * Advances the TV quality ladder from the smoothed frame time. Returns 'down' when the ceiling just dropped to 720p
 * (caller must re-run handleResize), 'warn' once when even 720p stays under ~22 FPS, else null.
 */
export function tvTierStep(game, dt) {
    const cap = game.renderMax;
    if (!cap) return null;
    if (cap.w > TV_TIERS[1].w) {
        game.tierSlow = game.frameEma > 1000 / STEP_DOWN_FPS ? game.tierSlow + dt : 0;
        if (game.tierSlow <= 3) return null;
        game.renderMax = { ...TV_TIERS[1] };
        game.tierSlow = 0;
        game.frameEma = 16;
        return 'down';
    }
    game.warnSlow = game.frameEma > 1000 / WARN_FPS ? game.warnSlow + dt : 0;
    if (game.warnSlow > 8 && !game.warned) {
        game.warned = true;
        return 'warn';
    }
    return null;
}

/** Applies cast / TV layout to the page and the render caps. Safe to call again when the player toggles Cast mode. */
export function applyDisplayMode(game, { cast, tv }) {
    game.cast = cast;
    game.tv = tv;
    game.renderMax = tv ? { ...TV_TIERS[0] } : null;
    game.tierSlow = game.warnSlow = 0;
    if (cast || tv)
        game.dprCap = 1; // 1x: no 3x Retina buffer while the phone also encodes a cast stream, or on a weak TV SoC
    else if (typeof matchMedia === 'function') game.dprCap = matchMedia('(any-pointer: coarse)').matches ? 1.5 : 2;
    document.body.classList.toggle('cast', cast);
    document.body.classList.toggle('tv10ft', tv);
}

export function setCast(on) {
    try {
        if (on) localStorage.setItem(CAST_KEY, '1');
        else localStorage.removeItem(CAST_KEY);
    } catch {
        // storage blocked: Cast mode lasts this session only
    }
}

/** Fullscreen + landscape + screen wake lock for a Cast session. All best-effort. */
export async function startCastSession() {
    wakeLock.acquire();
    if (await enterFullscreen()) lockLandscape();
}
/**
 * What the player must do next: a web page cannot start screen mirroring itself, only the OS / browser can.
 * @returns {{platform: 'ios' | 'android' | 'other', steps: string}}
 */
export function castInstructions(ua = '') {
    if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua)))
        return { platform: 'ios', steps: 'Open Control Center, tap Screen Mirroring and pick your TV or Apple TV.' };
    if (/Android/i.test(ua))
        return {
            platform: 'android',
            steps: 'Pull down Quick Settings and tap Smart View / Screen cast, or open the browser menu and choose Cast. Pick your TV.'
        };
    return {
        platform: 'other',
        steps: 'Open your browser menu, choose Cast, and pick your TV. Or use your phone’s screen mirroring.'
    };
}

export const pauseCastSession = () => wakeLock.release();
export const castSteerTau = () => (getSmooth() ? CAST_STEER_TAU : 0);
