import { describe, expect, it } from 'vitest';
import { createHostLink } from '../src/net/host-link.js';
import { createPadLink } from '../src/net/pad-link.js';
import { createLoopbackPair } from '../src/net/transport.js';

// Phone = pad link on transport `a`, TV = host link on transport `b`, with a manual clock.
function rig({ dropInput } = {}) {
    let t = 1000;
    const now = () => t;
    const pair = createLoopbackPair({ dropInput });
    const host = createHostLink(pair.b, { now, build: 'tv-build' });
    const phone = createPadLink(pair.a, { now, build: 'phone-build' });
    pair.open();
    const advance = (ms, step = 16) => {
        for (let i = 0; i < ms; i += step) {
            t += step;
            phone.tick();
        }
    };
    return { host, phone, pair, advance, clock: () => t, tick: (ms) => (t += ms) };
}

describe('dual-screen link (loopback)', () => {
    it('carries analog steering, pedals and held buttons phone -> TV', () => {
        const r = rig();
        r.phone.set({ lx: 0.6, gas: 1, handbrake: true });
        r.advance(32);
        const s = r.host.poll();
        expect(s.connected).toBe(true);
        expect(s.steer).toBeCloseTo(0.6, 1);
        expect(s.gas).toBe(1);
        expect(s.handbrake).toBe(true);
        expect(s.activity).toBe(true);
        expect(r.host.status()).toBe('connected');
    });

    it('derives menu directions from the stick and fires an edge once per press', () => {
        const r = rig();
        r.phone.set({ ly: -0.9 });
        r.advance(32);
        expect(r.host.poll().buttons.up).toBe(true);
        r.phone.set({ ly: 0 });
        r.phone.press('enter');
        r.advance(32);
        expect(r.host.poll().buttons.enter).toBe(true);
        r.advance(48);
        expect(r.host.poll().buttons.enter).toBe(false); // consumed: one press, one pulse
    });

    it('edge presses survive dropped packets (counters, not events)', () => {
        // the baseline packets get through, then a burst of loss swallows the packets that carried the press
        const r = rig({ dropInput: (n) => n >= 2 && n <= 5 });
        r.advance(32); // first packets define the baseline counters
        r.phone.press('pause');
        r.phone.press('pause');
        r.advance(160);
        // packets after the loss still carry the counter, so the press arrives exactly once (two presses collapse in one frame)
        let pulses = 0;
        for (let i = 0; i < 20; i++) pulses += r.host.poll().buttons.pause ? 1 : 0;
        expect(pulses).toBe(1);
    });

    it('a phone that joins mid-session does not replay presses it made earlier', () => {
        const r = rig();
        for (let i = 0; i < 5; i++) r.phone.press('map');
        r.advance(32);
        expect(r.host.poll().buttons.map).toBe(false); // first packet only sets the baseline
    });

    it('drops reordered / duplicate packets and survives sequence wraparound', () => {
        const r = rig();
        r.phone.set({ gas: 1 });
        r.advance(32);
        const old = r.pair.a.sent;
        // replay an old-looking packet directly: seq 1 after the host has seen much newer ones
        r.pair.b.inputCbs.forEach((cb) => cb(new Uint8Array([1, 0, 1, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0])));
        expect(r.host.poll().brake).toBe(0); // the stale packet (brake 255) was ignored
        expect(old).toBeGreaterThan(0);
        // wrap: drive seq across 0xffff
        for (let i = 0; i < 70000; i++) {
            r.phone.set({ lx: i % 2 ? 0.5 : -0.5 });
            r.advance(16);
            if (i > 66000) break;
        }
        r.phone.set({ lx: 1 });
        r.advance(32);
        expect(r.host.poll().steer).toBe(1);
    });

    it('failsafe: silence for 250 ms zeroes analog + held input; 3 s means the controller is lost', () => {
        const r = rig();
        r.phone.set({ lx: 1, gas: 1, fire: true });
        r.advance(32);
        expect(r.host.poll().gas).toBe(1);
        r.tick(260); // phone goes quiet
        const s = r.host.poll();
        expect(s.connected).toBe(true);
        expect([s.steer, s.gas, s.fire]).toEqual([0, 0, false]);
        expect(r.host.status()).toBe('connected');
        r.tick(3000);
        expect(r.host.status()).toBe('lost');
        expect(r.host.poll().connected).toBe(false);
    });

    it('the phone heartbeat (10 Hz) keeps an idle controller connected', () => {
        const r = rig();
        r.advance(32);
        r.advance(2000);
        expect(r.host.status()).toBe('connected');
        expect(r.host.poll().connected).toBe(true);
    });

    it('re-join after sleep: the host forgets the old sequence and adopts the new baseline', () => {
        const r = rig();
        r.phone.set({ gas: 1 });
        r.advance(64);
        r.tick(5000);
        expect(r.host.status()).toBe('lost');
        // a brand-new phone link (seq restarts at 0, counters at 0) on a re-opened transport
        r.pair.b.setStatus('open');
        const again = createPadLink(r.pair.a, { now: r.clock, build: 'phone-build' });
        again.set({ lx: 1 });
        again.tick();
        r.tick(20);
        again.tick();
        expect(r.host.status()).toBe('connected');
        expect(r.host.poll().steer).toBe(1);
    });

    it('reliable channel: hello handshake, telemetry, haptics and ping round trip', () => {
        const r = rig();
        const got = { hello: null, tel: null, hap: null, rtt: null, phoneHello: null };
        r.phone.on('hello', (m) => (got.hello = m));
        r.phone.on('tel', (m) => (got.tel = m));
        r.phone.on('hap', (m) => (got.hap = m));
        r.phone.on('rtt', (m) => (got.rtt = m));
        r.host.onHello((m) => (got.phoneHello = m));
        r.phone.sendHello();
        r.host.sendTelemetry({ c: 1200, h: 80, w: 2, car: 1, p: '[Y] HIJACK' });
        r.host.sendHaptic([30, 20, 30], 'enter');
        r.phone.ping();
        expect(got.hello.build).toBe('tv-build');
        expect(got.phoneHello.build).toBe('phone-build');
        expect(got.tel).toMatchObject({ c: 1200, h: 80, w: 2, car: 1, p: '[Y] HIJACK' });
        expect(got.hap).toMatchObject({ p: [30, 20, 30], k: 'enter' });
        expect(got.rtt).toBe(0);
    });

    it('no input is delivered before the transport is open', () => {
        const pair = createLoopbackPair();
        const host = createHostLink(pair.b, { now: () => 0 });
        createPadLink(pair.a, { now: () => 0 }).tick();
        expect(host.status()).toBe('waiting');
        expect(host.poll().connected).toBe(false);
    });
});
