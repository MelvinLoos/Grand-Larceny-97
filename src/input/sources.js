import { triggerContextAction } from '../interiors-update.js';
import { isDialogueOpen } from '../dialogue/index.js';
import { setRumbleTarget } from '../haptics.js';
import { closeCityMap, openCityMap, recenterCityMap } from '../minimap.js';
import { getPads, rumble } from '../platform/caps.js';
import { cutscene, game, pad, player } from '../state.js';
import { cutsceneKey, skip } from '../cutscene-skip.js';
import { cycleRadio, cycleWeapon, hornTap, openManual } from '../ui.js';
import { padTookOver } from '../touch.js';
import { mapGamepad } from './gamepad-map.js';
import { createPadState, mergePads, smoothSteer } from './pad-state.js';
import { activateFocused } from './spatial-nav.js';

// Polls every pad-like source once per frame (before the sim steps) and publishes the result:
//  - into `state.pad`, which the simulation's input adapter (sim/input.js) reads, and
//  - as edge actions (enter/exit, weapon, map, pause, horn, radio) fired through the same shell functions the keyboard uses.
// Outside the live game the same buttons become synthetic key presses so the title, manual, map and briefings need no
// pad-specific code.

const STEER_PREF_KEY = 'gl97-steer';
const NAV_FIRST_MS = 350;
const NAV_REPEAT_MS = 140;
const RUMBLE_CAP = 1;

let prev = createPadState().buttons;
let navDir = null;
let navNext = 0;
let lastPad = null; // the most recently used physical gamepad (rumble target)
let smoothTau = 0; // seconds; > 0 damps steering (Cast latency), set by Cast mode
let smoothed = 0;
const extraSources = new Set(); // () => PadState: Cast pedals, the remote phone

/** Registers an additional PadState producer (Cast pedals, the paired phone). Returns an unregister function. */
export function addPadSource(fn) {
    extraSources.add(fn);
    return () => extraSources.delete(fn);
}

export function setSteerSmoothing(tauSeconds) {
    smoothTau = tauSeconds > 0 ? tauSeconds : 0;
    if (!smoothTau) smoothed = 0;
}

/** Car steering model: true = relative (stick X steers, pedals), false = point-to-go (the touch-stick model). */
export function readSteerPreference() {
    try {
        const q = new URLSearchParams(location.search).get('steer');
        if (q === 'point' || q === 'relative') localStorage.setItem(STEER_PREF_KEY, q);
        return localStorage.getItem(STEER_PREF_KEY) !== 'point';
    } catch {
        return true;
    }
}

export function setSteerRelative(on) {
    pad.relative = on;
    try {
        localStorage.setItem(STEER_PREF_KEY, on ? 'relative' : 'point');
    } catch {
        // storage blocked: the choice lasts this session
    }
}

function press(code) {
    const init = { code, key: code, bubbles: true, cancelable: true };
    window.dispatchEvent(new KeyboardEvent('keydown', init));
    window.dispatchEvent(new KeyboardEvent('keyup', init));
}

// Menu / title / map / briefing: pad buttons become keys
function navigate(k, rising, now) {
    if (game.mapOpen) {
        // The map reads the analog pan / zoom axes itself (pad.panX/panY/zoom), so no synthetic arrows here
        navDir = null;
        if (rising.accept || rising.enter) recenterCityMap();
        if (rising.back || rising.map || rising.pause) closeCityMap();
        return;
    }
    const dir = k.up ? 'ArrowUp' : k.down ? 'ArrowDown' : k.left ? 'ArrowLeft' : k.right ? 'ArrowRight' : null;
    if (dir && (dir !== navDir || now >= navNext)) {
        navNext = now + (dir === navDir ? NAV_REPEAT_MS : NAV_FIRST_MS);
        navDir = dir;
        press(dir);
    } else if (!dir) navDir = null;

    if (rising.accept && !activateFocused(() => game, isDialogueOpen)) press('Enter');
    if (rising.back) press('Escape');
    if (rising.pause) {
        if (game.state !== 'title') press('Escape');
        else if (!activateFocused(() => game, isDialogueOpen)) press('Enter'); // Start acts like A on the focused button
    }
}

// Live game: pad buttons fire the same actions as the keyboard
function act(rising) {
    if (player.deadTimer > 0) return;
    if (cutscene.active) {
        // A cutscene: A / B skip (press twice); Start still pauses, unless a fast-forward is already running
        if (skip.running) return;
        if (rising.accept || rising.back) cutsceneKey();
        if (rising.pause) openManual();
        return;
    }
    if (rising.enter) triggerContextAction();
    if (rising.next) cycleWeapon(null, 1);
    if (rising.prev) cycleWeapon(null, -1);
    if (rising.horn) hornTap();
    if (rising.radio) cycleRadio();
    if (rising.map) openCityMap();
    if (rising.pause) openManual();
}

export function pollInputs(dt, now = performance.now()) {
    const inCar = !!player.inCar;
    const physical = [];
    for (const gp of getPads()) {
        const s = mapGamepad(gp, { inCar });
        if (s.activity) lastPad = gp;
        physical.push(s);
    }
    const m = mergePads([...physical, ...[...extraSources].map((fn) => fn(inCar))]);

    pad.active = m.connected && m.activity;
    if (physical.some((s) => s.activity)) padTookOver(); // Cast pedals / the paired phone keep their own UI

    // steering (optionally damped), pedals, movement, aim
    smoothed = smoothSteer(smoothed, m.steer, dt, smoothTau);
    pad.steer = smoothTau ? smoothed : m.steer;
    pad.gas = m.gas;
    pad.brake = m.brake;
    pad.mx = m.mx;
    pad.my = m.my;
    pad.mmag = m.mmag;
    pad.aimOn = m.rmag > 0;
    pad.aimAngle = pad.aimOn ? Math.atan2(m.ry, m.rx) : pad.aimAngle;
    pad.fire = m.fire;
    pad.handbrake = m.handbrake;
    pad.zoom = m.zoom;
    const held = (a, b) => (m.buttons[a] ? 1 : 0) - (m.buttons[b] ? 1 : 0);
    pad.panX = m.mmag > 0 && m.mx !== 0 ? m.mx * m.mmag : held('right', 'left');
    pad.panY = m.mmag > 0 && m.my !== 0 ? m.my * m.mmag : held('down', 'up');

    const rising = {};
    for (const key in m.buttons) rising[key] = m.buttons[key] && !prev[key];
    prev = m.buttons;

    const live = game.state === 'play' && !isDialogueOpen();
    if (live) {
        act(rising);
        navDir = null;
    } else if (m.connected) navigate(m.buttons, rising, now);
}

// Rumble: game events (hits, blasts) pulse the controller that was last touched
setRumbleTarget((strong, ms) => {
    if (!lastPad) return;
    const fresh = getPads().find((p) => p.index === lastPad.index) ?? lastPad;
    rumble(fresh, { strong: Math.min(RUMBLE_CAP, strong), weak: Math.min(RUMBLE_CAP, strong * 0.6), ms });
});
