import '../styles/base.css';
import '../styles/pad.css';
import { mapGamepad } from '../input/gamepad-map.js';
import { mergePads } from '../input/pad-state.js';
import { checkBuild, checkForRelease, updateNow } from '../net/build-guard.js';
import { createPadLink } from '../net/pad-link.js';
import { createSession } from '../net/session.js';
import { createTrysteroTransport } from '../net/trystero-transport.js';
import { enterFullscreen, getPads, lockLandscape, vibrate, wakeLock } from '../platform/caps.js';
import { createPadLayout } from './layout.js';

// The phone controller (?pad=CODE). Boots straight to the controller UI: no world, no renderer, no audio.

const EDGES = ['enter', 'next', 'prev', 'map', 'pause', 'radio', 'accept', 'back'];

function safeSession() {
    try {
        return sessionStorage;
    } catch {
        return null;
    }
}

export function bootPad(code) {
    document.body.classList.add('pad-client');
    const root = document.getElementById('pad-root');
    root.hidden = false;

    /** @type {ReturnType<typeof createPadLink> | null} */
    let link = null;
    const layout = createPadLayout(root, { press: (n) => link?.press(n) });
    layout.setConn('connecting');

    // --- connection: one room code for the life of the page; re-joined after phone sleep / Wi-Fi loss ---
    const session = createSession({
        factory: () => createTrysteroTransport(code),
        stale: () => !link || link.telemetryAge() > 2000,
        onState: (s) => layout.setConn(s),
        onTransport(t) {
            const l = createPadLink(t, { build: __BUILD__ });
            link = l;
            l.on('tel', (m) => layout.telemetry(m));
            l.on('hap', (m) => vibrate(m.p));
            l.on('rtt', (ms) => layout.setPing(ms));
            l.on('hello', (m) => onHello(m));
            t.onStatus((s) => s === 'open' && l.sendHello());
        }
    });
    session.start();
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && session.wake());
    addEventListener('pageshow', () => session.wake());
    setInterval(() => link?.ping(), 1000);

    // --- build mismatch with the TV: offer ONE tap-to-update, never auto-reload ---
    function onHello(m) {
        const verdict = checkBuild(__BUILD__, m.build, safeSession());
        if (verdict === 'same') return layout.banner(null);
        checkForRelease();
        if (verdict === 'prompt')
            layout.banner('The TV is on a different version of the game.', 'Tap to update', () =>
                updateNow(m.build, { storage: safeSession() })
            );
        else layout.banner('Still on an older version. Close this tab, reopen the link and try again.', null);
    }

    // --- first tap: fullscreen + landscape + keep the screen awake (each best effort) ---
    let armed = false;
    addEventListener(
        'pointerdown',
        () => {
            if (armed) return;
            armed = true;
            wakeLock.acquire();
            enterFullscreen().then((ok) => ok && lockLandscape());
        },
        { capture: true }
    );

    // --- per-frame send loop; a gamepad paired to the phone is bridged to the TV ---
    let prev = {};
    function frame() {
        const inCar = layout.mode.car;
        const g = mergePads(getPads().map((p) => mapGamepad(p, { inCar })));
        const bridged = g.connected && g.activity;
        const t = layout.touch;
        const play = layout.mode.play;
        const pick = (a, b) => (Math.abs(b) > Math.abs(a) ? b : a);
        let lx = t.lx;
        let ly = t.ly;
        if (bridged) {
            lx = pick(lx, inCar ? g.steer : g.mx * g.mmag);
            ly = pick(ly, g.my * g.mmag);
            if (!play) {
                // menus: the D-pad navigates too
                lx = pick(lx, (g.buttons.right ? 1 : 0) - (g.buttons.left ? 1 : 0));
                ly = pick(ly, (g.buttons.down ? 1 : 0) - (g.buttons.up ? 1 : 0));
            }
        }
        const live = (v) => play && v;
        // City map: the pedals are zoom in / out (a bridged gamepad contributes its triggers only)
        const map = layout.mode.map;
        const zin = map ? (t.gas ? 1 : Math.max(0, g.zoom)) : 0;
        const zout = map ? (t.brake ? 1 : Math.max(0, -g.zoom)) : 0;
        if (!play) {
            // the on-screen menu D-pad
            lx = pick(lx, t.dx);
            ly = pick(ly, t.dy);
        }
        link?.set({
            lx,
            ly,
            rx: bridged ? g.rx * g.rmag : 0,
            ry: bridged ? g.ry * g.rmag : 0,
            gas: map ? zin : live(inCar && (t.gas ? 1 : g.gas)) || 0,
            brake: map ? zout : live(t.brake ? 1 : g.brake) || 0,
            handbrake: !!live(t.handbrake || g.handbrake),
            fire: !!live(t.fire || (!inCar && t.gas) || g.fire),
            horn: !!live((inCar && t.weapon) || g.buttons.horn),
            bridged
        });
        for (const e of EDGES) if (g.buttons[e] && !prev[e]) link?.press(e);
        prev = g.buttons;
        link?.tick();
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
}
