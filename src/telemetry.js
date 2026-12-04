import { camera, cars, firePools, peds } from './state.js';

// --- F3 DEV TELEMETRY (PR 24) ----------------------------------------------------------------
// A lightweight run-time readout for profiling: frame pacing, live entity counts, how many cars are
// stuck, camera zoom and the renderer's draw-call count. Hidden by default and desktop-only (F3).
//
// Cost when hidden is one boolean test per frame. The DOM node is not even created until the first
// toggle, and while visible the whole readout lives in ONE text node written at 4 Hz, so there is no
// innerHTML churn, no per-frame node allocation and no layout thrash.

/** Cars that have been blocked long enough to count as stuck (matches the PR 22 impatience threshold). */
const STUCK_T = 1.8;
const REFRESH_MS = 250; // 4 Hz: fast enough to read, slow enough to cost nothing

let el = null; // created on first toggle
let on = false;
let acc = REFRESH_MS; // force an immediate paint when shown
let ema = 16.7; // smoothed frame time, ms

function createEl() {
    const node = document.createElement('div');
    node.id = 'dev-telemetry';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'off');
    // Inline so no stylesheet, selector match or extra request is involved.
    //
    // NOTE: do NOT add `contain: strict` (or `contain: size`) here. `strict` implies SIZE containment,
    // which makes the element lay out as if it had no contents — the box collapses to 0x0 plus padding
    // and the readout is invisible. `position: fixed` is all that is needed to keep it out of the flow.
    node.style.cssText =
        'position:fixed;top:8px;right:8px;z-index:9999;pointer-events:none;display:none;' +
        'padding:7px 10px;border-radius:5px;border:1px solid rgba(154,230,180,.35);' +
        'background:rgba(8,10,9,.93);color:#9ae6b4;' +
        'font:600 12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre;' +
        'text-align:left;text-shadow:0 1px 2px rgba(0,0,0,.9);box-shadow:0 2px 10px rgba(0,0,0,.5);';
    document.body.appendChild(node);
    return node;
}

/** Show/hide the readout. Builds the node on first use; never touches the DOM again while hidden. */
export function toggleTelemetry() {
    if (!el) el = createEl();
    on = !on;
    el.style.display = on ? 'block' : 'none';
    el.textContent = ''; // never leave a stale reading behind a hidden overlay
    acc = REFRESH_MS; // paint on the very next frame
}

/** True while the overlay is visible (exposed for the e2e smoke test). */
export const telemetryVisible = () => on;

/**
 * Per-frame hook from the game loop. `rawMs` is the wall-clock delta the loop already computed — this must
 * never call performance.now() itself, and must cost nothing when the overlay is off.
 */
export function tickTelemetry(rawMs) {
    if (!on) return;
    if (rawMs > 0 && rawMs < 1000) ema += (rawMs - ema) * 0.1; // ignore tab-switch spikes
    acc += rawMs;
    if (acc < REFRESH_MS) return;
    acc = 0;

    let stuck = 0;
    for (let i = 0; i < cars.length; i++) if (cars[i].stuckT > STUCK_T) stuck++;

    // Published by src/render/pixi.js; absent on the Canvas fallback or in a production build (the
    // draw-call counter patches three WebGL methods, so it is DEV-only by design).
    const st = typeof window !== 'undefined' ? window.__pixiStats : null;
    const draw = st && st.calls ? st.calls : 'n/a';
    const api = st && st.renderer ? st.renderer : 'webgl';

    el.textContent =
        `fps  ${(1000 / ema).toFixed(0).padStart(3)}   ${ema.toFixed(1)} ms\n` +
        `cars ${cars.length}   peds ${peds.length}   fire ${firePools.length}\n` +
        `stuck ${stuck}   zoom ${camera.zoom.toFixed(2)}\n` +
        `draw ${draw}   ${api}`;
}
