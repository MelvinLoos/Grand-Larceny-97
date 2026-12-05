import { COUNTERS, FLAG_BRIDGED, FLAG_SMOOTH, FLAG_STICK, encodeInput } from './codec.js';
import { PROTOCOL } from './host-link.js';

/**
 * Phone side of the dual-screen link. The controller UI calls `set()` for levels (stick, pedals, held buttons) and
 * `press(name)` for edges; `tick()` runs on every animation frame and decides whether a packet is due.
 * Sends at ~60 Hz while anything is non-neutral and at 10 Hz as a heartbeat otherwise.
 */
export function createPadLink(transport, { now = () => performance.now(), build = '', smooth = false } = {}) {
    const input = {
        lx: 0,
        ly: 0,
        rx: 0,
        ry: 0,
        gas: 0,
        brake: 0,
        handbrake: false,
        fire: false,
        horn: false,
        bridged: false
    };
    const counters = new Array(COUNTERS.length).fill(0);
    let seq = 0;
    let lastSend = -Infinity;
    let dirty = true;
    let rtt = null;
    let lastTelAt = -Infinity;
    const listeners = { tel: [], hap: [], hello: [], rtt: [] };
    const fire = (type, v) => listeners[type].forEach((cb) => cb(v));

    transport.onReliable((m) => {
        if (m?.t === 'tel') {
            lastTelAt = now();
            fire('tel', m);
        } else if (m?.t === 'hap') fire('hap', m);
        else if (m?.t === 'hello') fire('hello', m);
        else if (m?.t === 'pong') {
            rtt = Math.max(0, Math.round(now() - m.ts));
            fire('rtt', rtt);
        }
    });

    const neutral = () =>
        !input.lx &&
        !input.ly &&
        !input.rx &&
        !input.ry &&
        !input.gas &&
        !input.brake &&
        !input.handbrake &&
        !input.fire &&
        !input.horn;

    function send() {
        const flags =
            (input.lx || input.ly ? FLAG_STICK : 0) | (input.bridged ? FLAG_BRIDGED : 0) | (smooth ? FLAG_SMOOTH : 0);
        transport.sendInput(encodeInput({ ...input, flags, seq: seq++, counters }));
        lastSend = now();
        dirty = false;
    }

    return {
        set(partial) {
            for (const k in partial) if (input[k] !== partial[k]) ((input[k] = partial[k]), (dirty = true));
        },
        press(name) {
            const k = COUNTERS.indexOf(name);
            if (k < 0) return;
            counters[k] = (counters[k] + 1) & 0xf;
            dirty = true;
        },
        tick() {
            const gap = now() - lastSend;
            if ((!neutral() || dirty) && gap >= 16) send();
            else if (gap >= 100) send(); // heartbeat keeps the host's failsafe from firing
        },
        sendHello: () => transport.sendReliable({ t: 'hello', v: PROTOCOL, build }),
        ping: () => transport.sendReliable({ t: 'ping', ts: now() }),
        rtt: () => rtt,
        telemetryAge: () => now() - lastTelAt,
        on(type, cb) {
            listeners[type].push(cb);
        }
    };
}
