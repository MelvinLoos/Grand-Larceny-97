import { describe, expect, it, vi } from 'vitest';
import { createSession } from '../src/net/session.js';
import { checkBuild, updateNow } from '../src/net/build-guard.js';
import { makeRoomCode, normalizeRoomCode } from '../src/platform/mode.js';

// A fake transport factory that records every transport it hands out
function harness({ failFirst = 0, stale = () => false } = {}) {
    const made = [];
    let fails = failFirst;
    const timers = [];
    const states = [];
    const session = createSession({
        factory: async () => {
            if (fails-- > 0) throw new Error('relay down');
            const cbs = [];
            const t = {
                status: 'connecting',
                closed: false,
                onStatus: (cb) => cbs.push(cb),
                emit(s) {
                    t.status = s;
                    cbs.forEach((cb) => cb(s));
                },
                close() {
                    t.closed = true;
                    t.status = 'closed';
                }
            };
            made.push(t);
            return t;
        },
        onTransport: () => {},
        onState: (s) => states.push(s),
        stale,
        setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
        clearTimer: () => {}
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    return { session, made, timers, states, flush };
}

describe('phone session (sleep / Wi-Fi recovery)', () => {
    it('joins, reports open, and re-joins the SAME room after the transport drops', async () => {
        const h = harness();
        await h.session.start();
        h.made[0].emit('open');
        expect(h.states.at(-1)).toBe('open');
        h.made[0].emit('failed'); // ICE died while the phone slept
        expect(h.states.at(-1)).toBe('lost');
        expect(h.timers).toHaveLength(1);
        await h.timers[0].fn(); // backoff fires
        expect(h.made).toHaveLength(2);
        expect(h.made[0].closed).toBe(true); // the old transport was torn down
        h.made[1].emit('open');
        expect(h.states.at(-1)).toBe('open');
    });

    it('backs off with growing delays and retries when the factory itself fails', async () => {
        const h = harness({ failFirst: 3 });
        await h.session.start();
        for (let i = 0; i < 3; i++) await h.timers[i].fn();
        expect(h.timers.map((t) => t.ms)).toEqual([300, 800, 1600]);
        expect(h.made).toHaveLength(1);
    });

    it('wake(): rejoins immediately when the connection is not demonstrably alive', async () => {
        const h = harness();
        await h.session.start();
        h.made[0].emit('open');
        h.session.wake(); // open and not stale: leave it alone
        await h.flush();
        expect(h.made).toHaveLength(1);
        const h2 = harness({ stale: () => true });
        await h2.session.start();
        h2.made[0].emit('open');
        h2.session.wake(); // open but silent for 2 s: the phone slept, rebuild
        await h2.flush();
        expect(h2.made).toHaveLength(2);
        expect(h2.made[0].closed).toBe(true);
    });

    it('ignores late events from a replaced transport, and stop() tears everything down', async () => {
        const h = harness({ stale: () => true });
        await h.session.start();
        const first = h.made[0];
        h.session.wake();
        await h.flush();
        const before = h.states.length;
        first.emit('failed'); // stale generation
        expect(h.states.length).toBe(before);
        h.session.stop();
        expect(h.made.at(-1).closed).toBe(true);
    });
});

describe('build mismatch guard (PWA precache)', () => {
    const mem = () => {
        const m = new Map();
        return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
    };
    it('same or unknown builds never prompt', () => {
        expect(checkBuild('a', 'a', mem())).toBe('same');
        expect(checkBuild('a', undefined, mem())).toBe('same');
    });
    it('a differing build prompts once; after one reload attempt it reports stuck instead of looping', async () => {
        const s = mem();
        expect(checkBuild('old', 'new', s)).toBe('prompt');
        const reload = vi.fn();
        const update = vi.fn();
        const waiting = { postMessage: vi.fn() };
        await updateNow('new', { storage: s, sw: { getRegistration: async () => ({ update, waiting }) }, reload });
        expect(update).toHaveBeenCalled();
        expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
        expect(reload).toHaveBeenCalledTimes(1);
        expect(checkBuild('old', 'new', s)).toBe('stuck'); // after the reload the cache is still old: no second offer
        expect(checkBuild('old', 'newer', s)).toBe('prompt'); // a different remote build is a new situation
    });
    it('updateNow survives a missing or throwing service worker and blocked storage', async () => {
        const reload = vi.fn();
        await updateNow('x', {
            storage: {
                setItem: () => {
                    throw new Error('SecurityError');
                }
            },
            sw: undefined,
            reload
        });
        await updateNow('x', {
            storage: null,
            sw: { getRegistration: async () => Promise.reject(new Error('no')) },
            reload
        });
        expect(reload).toHaveBeenCalledTimes(2);
    });
    it('checkBuild tolerates blocked storage', () => {
        const boom = {
            getItem: () => {
                throw new Error('SecurityError');
            }
        };
        expect(checkBuild('a', 'b', boom)).toBe('prompt');
    });
});

describe('room code generation', () => {
    it('makes 4 valid characters and never touches the sim RNG', () => {
        const spy = vi.spyOn(Math, 'random');
        for (let i = 0; i < 200; i++) expect(normalizeRoomCode(makeRoomCode())).not.toBe(null);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
    });
    it('maps random bytes onto the alphabet deterministically', () => {
        expect(makeRoomCode(() => new Uint8Array([0, 1, 31, 32]))).toBe('AB9A');
    });
});
