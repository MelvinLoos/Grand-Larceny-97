import { createPadState } from '../input/pad-state.js';
import { COUNTERS, FLAG_SMOOTH, decodeInput, edgeCount, seqNewer } from './codec.js';

export const PROTOCOL = 1;
const NAV = 0.6; // stick deflection that counts as a menu direction

/**
 * TV side of the dual-screen link: turns the phone's packets into a PadState source and answers the reliable chatter.
 * Pure over a transport, so the loopback tests exercise exactly what ships.
 *
 *   failsafe : no valid packet for `failsafeMs` zeroes the analog + held inputs (the car coasts)
 *   lost     : no packet for `dropMs` = controller gone (the shell pauses and keeps the room open for a re-join)
 */
export function createHostLink(
    transport,
    { now = () => performance.now(), failsafeMs = 250, dropMs = 3000, build = '' } = {}
) {
    let last = null; // newest accepted input
    let lastAt = -Infinity;
    let lastCounters = null; // null until the first packet: a phone that joins mid-session must not replay old presses
    const pulses = new Set();
    let everConnected = false;
    const helloCbs = [];

    transport.onInput((buf) => {
        const p = decodeInput(buf);
        if (!p) return;
        if (last && !seqNewer(p.seq, last.seq)) return; // stale or reordered
        if (lastCounters) {
            COUNTERS.forEach((name, k) => {
                if (edgeCount(p.counters[k], lastCounters[k]) > 0) pulses.add(name);
            });
        }
        lastCounters = p.counters;
        last = p;
        lastAt = now();
        everConnected = true;
    });

    transport.onReliable((m) => {
        if (m?.t === 'hello') {
            transport.sendReliable({ t: 'hello', v: PROTOCOL, build });
            helloCbs.forEach((cb) => cb(m));
        } else if (m?.t === 'ping') transport.sendReliable({ t: 'pong', ts: m.ts });
    });

    // A fresh join (re-join after the phone slept) starts a new sequence: forget the old one
    transport.onStatus?.((s) => {
        if (s === 'open') {
            last = null;
            lastCounters = null;
        }
    });

    const age = () => now() - lastAt;
    return {
        /** 'waiting' (never heard from a phone) | 'connected' | 'lost' */
        status: () => (!everConnected ? 'waiting' : age() > dropMs ? 'lost' : 'connected'),
        onHello: (cb) => helloCbs.push(cb),
        smoothingRequested: () => !!(last && last.flags & FLAG_SMOOTH),
        /** The phone's PadState for this frame. `inCar` is unused here: the phone sends one neutral shape. */
        poll() {
            const s = createPadState();
            if (!last || age() > dropMs) {
                pulses.clear();
                return s;
            }
            s.connected = true;
            const live = age() <= failsafeMs;
            if (live) {
                const mag = Math.min(1, Math.hypot(last.lx, last.ly));
                if (mag > 0) {
                    s.mx = last.lx / mag;
                    s.my = last.ly / mag;
                    s.mmag = mag;
                }
                s.steer = last.lx;
                const rm = Math.min(1, Math.hypot(last.rx, last.ry));
                if (rm > 0) {
                    s.rx = last.rx / rm;
                    s.ry = last.ry / rm;
                    s.rmag = rm;
                }
                s.gas = last.gas;
                s.brake = last.brake;
                s.zoom = last.gas - last.brake;
                s.fire = last.fire;
                s.handbrake = last.handbrake;
                const k = s.buttons;
                k.horn = last.horn;
                k.up = last.ly < -NAV;
                k.down = last.ly > NAV;
                k.left = last.lx < -NAV;
                k.right = last.lx > NAV;
            }
            for (const name of pulses) s.buttons[name] = true;
            pulses.clear();
            s.activity =
                Object.values(s.buttons).some(Boolean) ||
                s.mmag > 0 ||
                s.rmag > 0 ||
                s.gas > 0 ||
                s.brake > 0 ||
                s.fire ||
                s.handbrake;
            return s;
        },
        sendTelemetry: (tel) => transport.sendReliable({ t: 'tel', ...tel }),
        sendHaptic: (p, k = 'tick') => transport.sendReliable({ t: 'hap', p, k }),
        sendHello: () => transport.sendReliable({ t: 'hello', v: PROTOCOL, build })
    };
}
