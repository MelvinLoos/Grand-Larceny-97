import { simClock } from './clock.js';

// Rain (PR 13). The schedule is a pure function of the sim clock (smooth value noise, no RNG draws), so it is
// deterministic and freezes with the pause; the first 90 s are dry. `wet01` is the road surface: it soaks up fast in
// rain and dries over about two minutes afterwards.
const hash = (n) => {
    let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const smooth = (x) => x * x * (3 - 2 * x);
export const RAIN_PERIOD = 120;

// Target rain strength (0..1) at sim time t seconds
export function rainAt(t) {
    const i = Math.floor(t / RAIN_PERIOD);
    const n = hash(i) + (hash(i + 1) - hash(i)) * smooth(t / RAIN_PERIOD - i);
    return Math.min(1, Math.max(0, (n - 0.62) / 0.2)) * Math.min(1, t / 90);
}

export const weather = {
    override: null, // 0..1 pins the rain strength (?rain= URL parameter, screenshots)
    rain01: 0,
    wet01: 0,
    update(dt) {
        const target = this.override ?? rainAt(simClock.now);
        this.rain01 += (target - this.rain01) * Math.min(1, dt * 0.8);
        if (this.rain01 > 0.15) this.wet01 += (1 - this.wet01) * Math.min(1, dt * 0.5);
        else this.wet01 = Math.max(0, this.wet01 - dt / 120);
    },
    reset() {
        this.rain01 = this.wet01 = 0;
    }
};
