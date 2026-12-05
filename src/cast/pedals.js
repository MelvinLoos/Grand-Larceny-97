import { audio } from '../audio.js';
import { buzz } from '../haptics.js';
import { createPadState } from '../input/pad-state.js';
import { addPadSource } from '../input/sources.js';
import { stickVector } from '../input/stick-math.js';
import { getGhost } from '../platform/settings.js';

// Cast-mode touch layer: forgiving floating steering on the left half, big fixed pedals on the right, all drawn at
// ghost opacity so the mirrored TV looks like a clean console game. It is just another pad source: it feeds the same
// PadState path as a gamepad (input/sources.js), so the sim sees no difference. Map and pause stay the (scaled) HUD
// radar tap and pause button, which sit above this layer.

const R = 80; // steering travel (px) from where the thumb lands to full lock
const STEER_DEAD = 0.1;
let root = null;
let unregister = null;

const held = { gas: false, brake: false, handbrake: false, fire: false };
const pulse = { enter: false, next: false };
let stickId = null;
let origin = { x: 0, y: 0 };
let steer = 0;
let move = { x: 0, y: 0, mag: 0 };

// Pointer capture keeps a thumb that slides off the zone attached; it throws for pointers the browser does not track
function capture(el, id) {
    try {
        el.setPointerCapture(id);
    } catch {
        // synthetic or already-released pointer: the zone still works while the pointer stays over it
    }
}

function bindHold(el, key, isHold) {
    const down = (e) => {
        e.preventDefault();
        audio.init();
        capture(el, e.pointerId);
        el.classList.add('on');
        buzz(8);
        if (isHold) held[key] = true;
        else pulse[key] = true;
    };
    const up = () => {
        if (!el.classList.contains('on')) return;
        el.classList.remove('on');
        if (isHold) held[key] = false;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
}

function button(cls, text) {
    const el = document.createElement('div');
    el.className = `cp-zone ${cls}`;
    el.innerHTML = `<span>${text}</span>`;
    root.appendChild(el);
    return el;
}

function clearStickState() {
    stickId = null;
    steer = 0;
    move = { x: 0, y: 0, mag: 0 };
    root.querySelector('.cp-stick').classList.remove('on');
}

function setupStick() {
    const zone = button('cp-left', '');
    zone.classList.add('cp-steer');
    const base = document.createElement('div');
    base.className = 'cp-stick';
    root.appendChild(base);
    const place = () => (base.style.transform = `translate(${origin.x - R}px, ${origin.y - R}px)`);
    const local = (e) => {
        const r = root.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    zone.addEventListener('pointerdown', (e) => {
        if (stickId !== null) return;
        e.preventDefault();
        audio.init();
        capture(zone, e.pointerId);
        stickId = e.pointerId;
        origin = local(e); // re-centres where the thumb lands: no need to look
        base.classList.add('on');
        place();
        buzz(8);
    });
    zone.addEventListener('pointermove', (e) => {
        if (e.pointerId !== stickId) return;
        const p = local(e);
        const v = stickVector(origin.x, origin.y, p.x, p.y, R);
        origin = { x: v.ox, y: v.oy };
        place();
        const dx = Math.max(-1, Math.min(1, (p.x - origin.x) / R));
        const mag = Math.abs(dx);
        steer = mag < STEER_DEAD ? 0 : Math.sign(dx) * ((mag - STEER_DEAD) / (1 - STEER_DEAD));
        move = { x: v.nx, y: v.ny, mag: v.mag };
    });
    const end = (e) => e.pointerId === stickId && clearStickState();
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) zone.addEventListener(t, end);
}

/** The PadState this layer contributes this frame. `inCar` swaps the labels' meaning (gas<->fire, weapon<->horn). */
function sample(inCar) {
    const s = createPadState();
    s.connected = true;
    s.steer = steer;
    s.mx = move.x;
    s.my = move.y;
    s.mmag = move.mag;
    s.gas = inCar && held.gas ? 1 : 0;
    s.brake = held.brake ? 1 : 0;
    s.handbrake = held.handbrake;
    s.fire = held.fire || (!inCar && held.gas);
    s.buttons.enter = pulse.enter;
    s.buttons.next = !inCar && pulse.next;
    s.buttons.horn = inCar && pulse.next;
    pulse.enter = pulse.next = false;
    s.activity =
        stickId !== null || Object.values(held).some(Boolean) || s.buttons.enter || s.buttons.next || s.buttons.horn;
    root.classList.toggle('in-car', inCar);
    return s;
}

export function setGhostOpacity(v) {
    root?.style.setProperty('--ghost', String(v));
}

/** Builds the layer once (idempotent). It is only visible under `body.cast` (see styles/tv.css). */
export function setupCastPad() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'cast-pad';
    root.setAttribute('aria-hidden', 'true');
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    document.getElementById('canvas-wrapper').insertBefore(root, document.getElementById('hud'));
    setupStick();
    bindHold(button('cp-gas', '<b class="l-car">GAS</b><b class="l-foot">FIRE</b>'), 'gas', true);
    bindHold(button('cp-brake', 'BRAKE'), 'brake', true);
    bindHold(button('cp-hb', 'HAND<br>BRAKE'), 'handbrake', true);
    bindHold(button('cp-fire', 'FIRE'), 'fire', true);
    bindHold(button('cp-enter', 'ENTER<br>EXIT'), 'enter', false);
    bindHold(button('cp-weapon', '<b class="l-car">HORN</b><b class="l-foot">WEAPON</b>'), 'next', false);
    setGhostOpacity(getGhost());
    unregister = addPadSource(sample);
}

export function teardownCastPad() {
    unregister?.();
    unregister = null;
    root?.remove();
    root = null;
    clearHeld();
}

function clearHeld() {
    for (const k in held) held[k] = false;
    pulse.enter = pulse.next = false;
    stickId = null;
    steer = 0;
    move = { x: 0, y: 0, mag: 0 };
}
