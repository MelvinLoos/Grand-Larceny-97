import { vibrate } from './platform/caps.js';

const canVibrate = typeof navigator.vibrate === 'function' && window.matchMedia('(pointer: coarse)').matches;
let last = 0;
let rumbleTarget = null; // (strength 0..1, ms) => void, installed by input/sources.js
let phoneHaptic = null; // (pattern, kind) => void, installed by net/host.js while a phone controller is paired

export function setRumbleTarget(fn) {
    rumbleTarget = fn;
}

export function setPhoneHaptic(fn) {
    phoneHaptic = fn;
}

/** Controller rumble alone (no phone vibration): collisions, blasts, damage. */
export function rumblePulse(strength, ms = 120) {
    rumbleTarget?.(Math.max(0, Math.min(1, strength)), ms);
    phoneHaptic?.(Math.round(20 + Math.max(0, Math.min(1, strength)) * 60), 'hit');
}

// Single pulses are throttled; array patterns always go through. A buzz also rumbles the active gamepad.
export function buzz(pattern) {
    if (typeof pattern === 'number') {
        const now = performance.now();
        if (now - last < 60) return;
        last = now;
    }
    if (rumbleTarget) {
        const ms = typeof pattern === 'number' ? pattern : pattern.reduce((t, v, i) => (i % 2 === 0 ? t + v : t), 0);
        rumbleTarget(Math.min(1, 0.25 + ms / 120), Math.max(40, ms));
    }
    phoneHaptic?.(pattern, 'tick');
    if (canVibrate) vibrate(pattern);
}
