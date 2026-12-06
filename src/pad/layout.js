import { stickVector } from '../input/stick-math.js';
import { vibrate } from '../platform/caps.js';

// The phone controller's touch UI. Dumb on purpose: it keeps the current touch levels in `touch`, reports edge presses
// through `press(name)`, and renders the TV's telemetry. The client merges `touch` with a bridged gamepad each frame.
// Layout is fixed so it can be played blind: steering floats where the left thumb lands; the right thumb finds GAS in
// the bottom-right corner, BRAKE and HANDBRAKE to its left, and the action row above.

const R = 70;
const DEAD = 0.1;
const rescale = (v) => (Math.abs(v) < DEAD ? 0 : Math.sign(v) * ((Math.abs(v) - DEAD) / (1 - DEAD)));
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

export function createPadLayout(root, { press }) {
    const touch = {
        lx: 0,
        ly: 0,
        dx: 0,
        dy: 0,
        gas: false,
        brake: false,
        handbrake: false,
        fire: false,
        weapon: false
    };
    const mode = { car: false, play: false, map: false }; // from telemetry: what the TV is showing right now
    root.innerHTML = `
        <header id="pad-strip" aria-live="off">
            <span id="pd-conn" class="dot"></span><span id="pd-ping">-- ms</span>
            <span id="pd-cash">$0</span>
            <span class="bar hp"><i id="pd-hp"></i></span><span class="bar ar"><i id="pd-ar"></i></span>
            <span id="pd-wanted"></span>
            <span id="pd-weapon"></span>
            <span id="pd-prompt"></span>
        </header>
        <div id="pad-banner" hidden><span id="pad-banner-text"></span><button id="pad-banner-btn"></button></div>
        <div id="pad-stick-zone" class="pz"><div id="pad-stick"></div></div>
        <button class="pz pz-gas"><b class="l-play-car">GAS</b><b class="l-play-foot">FIRE</b><b class="l-menu">OK</b><b class="l-map">ZOOM +</b></button>
        <button class="pz pz-brake"><b class="l-play">BRAKE</b><b class="l-menu">BACK</b><b class="l-map">ZOOM &minus;</b></button>
        <div id="pad-dpad" class="pz-dpad" aria-label="Menu direction">
            <button class="pz pd-up" data-d="0,-1"><b>&#9650;</b></button>
            <button class="pz pd-left" data-d="-1,0"><b>&#9664;</b></button>
            <button class="pz pd-right" data-d="1,0"><b>&#9654;</b></button>
            <button class="pz pd-down" data-d="0,1"><b>&#9660;</b></button>
        </div>
        <button class="pz pz-hb"><b>HAND<br>BRAKE</b></button>
        <button class="pz pz-enter"><b>ENTER<br>EXIT</b></button>
        <button class="pz pz-fire"><b>FIRE</b></button>
        <button class="pz pz-weapon"><b class="l-car">HORN</b><b class="l-foot">WEAPON</b></button>
        <button class="pz pz-map"><b>MAP</b></button>
        <button class="pz pz-pause"><b>PAUSE</b></button>`;
    const q = (s) => root.querySelector(s);

    // --- floating steering / movement stick ---
    const zone = q('#pad-stick-zone');
    const base = q('#pad-stick');
    let id = null;
    let o = { x: 0, y: 0 };
    zone.addEventListener('pointerdown', (e) => {
        if (id !== null) return;
        e.preventDefault();
        zone.setPointerCapture?.(e.pointerId);
        id = e.pointerId;
        const r = zone.getBoundingClientRect();
        o = { x: e.clientX - r.left, y: e.clientY - r.top }; // re-centres where the thumb lands
        base.style.transform = `translate(${o.x - R}px, ${o.y - R}px)`;
        base.classList.add('on');
        vibrate(8);
    });
    zone.addEventListener('pointermove', (e) => {
        if (e.pointerId !== id) return;
        const r = zone.getBoundingClientRect();
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        const v = stickVector(o.x, o.y, px, py, R);
        o = { x: v.ox, y: v.oy };
        base.style.transform = `translate(${o.x - R}px, ${o.y - R}px)`;
        touch.lx = rescale(clamp1((px - o.x) / R));
        touch.ly = rescale(clamp1((py - o.y) / R));
    });
    const endStick = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        touch.lx = touch.ly = 0;
        base.classList.remove('on');
    };
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) zone.addEventListener(t, endStick);

    // --- buttons: `held` levels or one-shot edges ---
    const hold = (sel, key, edge) => {
        const el = q(sel);
        el.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            try {
                el.setPointerCapture(e.pointerId);
            } catch {
                // synthetic pointer: still works while it stays over the button
            }
            el.classList.add('on');
            vibrate(8);
            if (key) touch[key] = true;
            edge?.();
        });
        const up = () => {
            el.classList.remove('on');
            if (key) touch[key] = false;
        };
        for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, up);
    };
    // GAS doubles as FIRE on foot and OK in menus; BRAKE doubles as BACK in menus; WEAPON is the horn in a car
    // (on the city map they are the zoom pedals instead: no accept / back pulses)
    hold('.pz-gas', 'gas', () => !mode.play && !mode.map && press('accept'));
    hold('.pz-brake', 'brake', () => !mode.play && !mode.map && press('back'));
    // menu D-pad: held levels folded into the stick axes by the client
    for (const el of root.querySelectorAll('.pz-dpad button')) {
        const [x, y] = el.dataset.d.split(',').map(Number);
        el.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            try {
                el.setPointerCapture(e.pointerId);
            } catch {
                // synthetic pointer: still works while it stays over the button
            }
            el.classList.add('on');
            vibrate(8);
            touch.dx = x || touch.dx;
            touch.dy = y || touch.dy;
        });
        const off = () => {
            el.classList.remove('on');
            if (x) touch.dx = 0;
            if (y) touch.dy = 0;
        };
        for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, off);
    }
    hold('.pz-hb', 'handbrake');
    hold('.pz-fire', 'fire');
    hold('.pz-weapon', 'weapon', () => mode.play && !mode.car && press('next'));
    hold('.pz-enter', null, () => press('enter'));
    hold('.pz-map', null, () => press('map'));
    hold('.pz-pause', null, () => press('pause'));
    root.addEventListener('contextmenu', (e) => e.preventDefault());

    const $ = (s) => q(s);
    return {
        touch,
        mode,
        /** Telemetry from the TV (~5 Hz). */
        telemetry(t) {
            mode.car = !!t.car;
            mode.play = t.s === 'play';
            mode.map = t.s === 'map';
            root.classList.toggle('map', mode.map);
            root.classList.toggle('in-car', mode.car);
            root.classList.toggle('menu', !mode.play);
            $('#pd-cash').textContent = '$' + Number(t.c ?? 0).toLocaleString('en-US');
            $('#pd-hp').style.width = `${Math.max(0, Math.min(100, t.h ?? 0))}%`;
            $('#pd-ar').style.width = `${Math.max(0, Math.min(100, t.a ?? 0))}%`;
            $('#pd-wanted').textContent = '★'.repeat(Math.max(0, Math.min(4, t.w | 0))) || '';
            $('#pd-weapon').textContent = `W${t.wp ?? 0} · ${t.am ?? 0}`;
            $('#pd-prompt').textContent =
                t.p || (mode.play ? '' : t.s === 'paused' ? 'PAUSED ON TV' : String(t.s ?? '').toUpperCase());
        },
        setPing(ms) {
            $('#pd-ping').textContent = `${ms} ms`;
        },
        /** 'connecting' | 'open' | 'lost' */
        setConn(state) {
            $('#pd-conn').dataset.state = state;
            if (state !== 'open') $('#pd-ping').textContent = state === 'lost' ? 'reconnecting…' : 'connecting…';
        },
        banner(text, action, onTap) {
            $('#pad-banner').hidden = !text;
            $('#pad-banner-text').textContent = text ?? '';
            const b = $('#pad-banner-btn');
            b.hidden = !action;
            b.textContent = action ?? '';
            b.onclick = onTap ?? null;
        }
    };
}
