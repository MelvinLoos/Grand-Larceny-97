import { setPhoneHaptic } from '../haptics.js';
import { addPadSource, setSteerSmoothing } from '../input/sources.js';
import { makeRoomCode } from '../platform/mode.js';
import { CAST_STEER_TAU, castSteerTau } from '../platform/display.js';
import { showPager } from '../hud.js';
import { game, pad, player } from '../state.js';
import { openManual } from '../ui.js';
import { checkForRelease } from './build-guard.js';
import { createHostLink } from './host-link.js';
import { createTrysteroTransport } from './trystero-transport.js';

// TV host shell: owns the room, feeds the phone's input into the pad path, streams telemetry + haptics back, and pauses
// the game when the controller goes quiet. Keeps the room open while paused so a waking phone re-joins the same code.

const NO_PEER_TIMEOUT_MS = 25_000;
let current = null;

const basePath = () => location.origin + location.pathname;
const promptText = () => {
    const el = document.getElementById('shop-prompt');
    return el && !el.hidden ? el.textContent.replace(/^\[(F|E|ENTER|TAP)\]/, '[Y]') : '';
};
const screenState = () => (game.dialogue?.mode === 'modal' ? 'dialogue' : game.mapOpen ? 'map' : game.state);

/**
 * Starts (or returns) the hosting session. `onStatus({state, active})`: state is 'starting' | 'waiting' | 'connected' |
 * 'lost' | 'failed' | 'timeout'; `active` is true while the phone is sending live input (the pairing "test" light).
 */
export async function startHosting(onStatus = () => {}) {
    if (current) {
        current.listeners.push(onStatus);
        onStatus(current.snapshot());
        return current.api;
    }
    const code = makeRoomCode();
    const listeners = [onStatus];
    let state = 'starting';
    const snapshot = () => ({ state, active: pad.active });
    const emit = (s) => {
        state = s;
        listeners.forEach((cb) => cb(snapshot()));
    };

    const transport = await createTrysteroTransport(code);
    const link = createHostLink(transport, { build: __BUILD__ });
    const removeSource = addPadSource(() => link.poll());
    link.onHello((m) => {
        if (m.build && m.build !== __BUILD__) {
            checkForRelease();
            showPager('PHONE IS ON A DIFFERENT BUILD. TAP UPDATE ON THE PHONE');
        }
    });
    transport.onStatus((s) => {
        if (s === 'open') link.sendHello();
        if (s === 'failed') emit('failed');
    });
    emit('waiting');
    const timeout = setTimeout(() => state === 'waiting' && emit('timeout'), NO_PEER_TIMEOUT_MS);

    let lastLink = 'waiting';
    let lastCar = !!player.inCar;
    let tick = 0;
    const timer = setInterval(() => {
        const ls = link.status();
        if (ls !== lastLink) {
            if (ls === 'connected') {
                emit('connected');
                if (lastLink === 'lost') showPager('CONTROLLER BACK');
            } else if (ls === 'lost') {
                emit('lost');
                showPager('CONTROLLER DISCONNECTED');
                if (game.state === 'play') openManual(); // pause; the room stays open for the phone to re-join
            }
            lastLink = ls;
        }
        if (ls !== 'connected') return;
        const car = !!player.inCar;
        if (car !== lastCar) {
            lastCar = car;
            link.sendHaptic([30, 20, 30], 'enter');
        }
        setSteerSmoothing(link.smoothingRequested() ? CAST_STEER_TAU : game.cast ? castSteerTau() : 0);
        if (++tick % 2) return; // 100 ms ticks -> telemetry at ~5 Hz
        link.sendTelemetry({
            c: player.cash,
            h: Math.round(player.hp),
            a: Math.round(player.armor),
            w: Math.round(player.wanted),
            wp: player.weaponIdx,
            am: player.ammo?.[player.weaponIdx] ?? 0,
            car: car ? 1 : 0,
            s: screenState(),
            p: promptText()
        });
        if (state === 'connected') emit('connected'); // refreshes the overlay's live-input light
    }, 100);
    setPhoneHaptic((p, k) => link.status() === 'connected' && link.sendHaptic(p, k));

    const api = {
        code,
        url: `${basePath()}?pad=${code}`,
        castUrl: `${basePath()}?cast=1`,
        stop() {
            clearTimeout(timeout);
            clearInterval(timer);
            setPhoneHaptic(null);
            removeSource();
            transport.close();
            current = null;
        }
    };
    current = { api, listeners, snapshot };
    return api;
}

export const isHosting = () => !!current;
