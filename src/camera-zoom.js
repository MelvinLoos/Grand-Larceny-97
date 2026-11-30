import {
    DRIVE_IDLE_ZOOM,
    DRIVE_SPEED_REF,
    FOOT_IDLE_ZOOM,
    FOOT_INDOOR_ZOOM,
    FOOT_RUN_ZOOM,
    MIN_DRIVE_ZOOM,
    MIN_SPAN_DRIVE_IDLE,
    MIN_SPAN_DRIVE_TOP,
    MIN_SPAN_FOOT_IDLE,
    MIN_SPAN_FOOT_INDOOR,
    MIN_SPAN_FOOT_RUN,
    ZOOM_IN_HOLD,
    ZOOM_RATE_IN,
    ZOOM_RATE_OUT
} from './config.js';

// --- PURE CAMERA-ZOOM TARGETS (PR 20B) ---
// The whole point: idle framing is close, and zoom opens up proportionally to actual speed. Both axes are capped by a
// short-axis world span so a phone never sees a postage stamp (or the whole island). No DOM, no state: unit-testable.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// A walker tops out around 165 px/s on foot (95 while swimming). The camera speed is a smoothed displacement estimate.
export const FOOT_TOP_SPEED = 165;
const smoothstep = (t) => t * t * (3 - 2 * t);

// indoor: shops, gun stores and the Bank. Deliberately NOT the huge Galleria concourse (see inShopRectAt in interiors.js),
// so sprinting through the mall still pulls out to running sightlines.
export function footZoomTarget(short, speed, indoor = false) {
    const idle = Math.min(FOOT_IDLE_ZOOM, short / MIN_SPAN_FOOT_IDLE);
    const run = Math.min(FOOT_RUN_ZOOM, short / MIN_SPAN_FOOT_RUN);
    const inside = Math.min(FOOT_INDOOR_ZOOM, short / MIN_SPAN_FOOT_INDOOR);
    const t = clamp(speed / FOOT_TOP_SPEED, 0, 1);
    const e = smoothstep(t);
    return indoor ? inside + (run - inside) * e : idle + (run - idle) * e;
}

// 0 px/s starts at the parked-car framing; top speed opens out to MIN_DRIVE_ZOOM (desktop) or the long phone span.
// t^0.85 means mid-speed city cruising already gives comfortable reaction time instead of a sudden top-speed yank.
export function driveZoomTarget(short, speed) {
    const idle = Math.min(DRIVE_IDLE_ZOOM, short / MIN_SPAN_DRIVE_IDLE);
    const top = Math.min(MIN_DRIVE_ZOOM, short / MIN_SPAN_DRIVE_TOP);
    const t = clamp(Math.abs(speed) / DRIVE_SPEED_REF, 0, 1);
    const e = Math.pow(t, 0.85);
    return idle + (top - idle) * e;
}

// Asymmetric smoothing. Zoom OUT (target below current) is immediate; zoom IN holds for a beat, then eases lazily so a
// hard brake into a corner or a curb bump never makes the camera yo-yo.
export function nextZoom(current, target, dt, hold) {
    if (target <= current) {
        return { zoom: current + (target - current) * (1 - Math.exp(-ZOOM_RATE_OUT * dt)), hold: 0 };
    }
    const h = hold + dt;
    if (h < ZOOM_IN_HOLD) return { zoom: current, hold: h };
    return { zoom: current + (target - current) * (1 - Math.exp(-ZOOM_RATE_IN * dt)), hold: h };
}
