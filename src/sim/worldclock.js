import { simClock } from './clock.js';
import { weather } from './weather.js';

// Time of day (spec §6.5, PR 13/14). A pure function of the sim clock plus a saved offset, so it is deterministic,
// freezes with the pause and needs no per-tick state. One in-game day is DAY_SEC real seconds; the game starts at
// START_TOD. Gameplay events (hospital, precinct, spray shop) jump the clock with advanceHours(), which moves the
// offset instead of touching simClock.now, so the weather schedule and every RNG stream stay put.
export const DAY_SEC = 480; // an 8-minute 24h cycle: one in-game hour every 20 real seconds
export const START_TOD = 16.5; // 16:30: crisp late afternoon, sunset after ~30 s, neon night by ~90 s
export const HOUR_SEC = DAY_SEC / 24;

// Ambient light colour by hour, as 0..1 RGB the lightmap is cleared to (multiplied over the world)
const KEYS = [
    [0, 0.2, 0.24, 0.4],
    [5, 0.2, 0.24, 0.4],
    [6.5, 0.71, 0.54, 0.48],
    [8, 1, 1, 1],
    [17, 1, 1, 1],
    [19, 1, 0.63, 0.44],
    [20.5, 0.2, 0.24, 0.4],
    [24, 0.2, 0.24, 0.4]
];

// Writes the ambient colour at hour `tod` into `out` and returns it (no allocation)
export function ambientAt(tod, out = { r: 1, g: 1, b: 1 }) {
    const t = ((tod % 24) + 24) % 24;
    let i = 1;
    while (i < KEYS.length - 1 && KEYS[i][0] < t) i++;
    const a = KEYS[i - 1];
    const b = KEYS[i];
    const k = (t - a[0]) / (b[0] - a[0]);
    out.r = a[1] + (b[1] - a[1]) * k;
    out.g = a[2] + (b[2] - a[2]) * k;
    out.b = a[3] + (b[3] - a[3]) * k;
    return out;
}

// Share of windows that are lit at hour `tod` (offices and flats: busy in the evening, nearly dark before dawn)
export function litFraction(tod) {
    const t = ((tod % 24) + 24) % 24;
    if (t >= 17 && t < 23) return 0.85;
    if (t >= 23 || t < 2) return 0.55;
    if (t < 5) return 0.2;
    return 0.5; // early morning
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// A storm's lightning flash washes the ambient toward a blue-white over LIGHTNING_DECAY_SEC (weather owns the timer)
const FLASH = { r: 0.92, g: 0.96, b: 1 };

export const worldClock = {
    override: null, // an hour (0..24) pins the time of day, for the ?tod= URL parameter and screenshots
    offsetHours: 0, // gameplay time skips (hospital / precinct / spray shop); never mutates simClock.now
    daySec: DAY_SEC, // the day length, ready for a future speed setting
    ambient: { r: 1, g: 1, b: 1 },
    day01: 1, // 1 = full daylight, 0 = deepest night
    dim: 0, // 0..1 overcast from rain and cloud: darkens the ambient and keeps the lightmap on in daytime
    glow01: 0, // 0 in daylight .. 1 at night: how much lamps and lit windows shine (they fade in through dusk)
    tod() {
        if (this.override !== null) return this.override;
        return (((START_TOD + (simClock.now / this.daySec) * 24 + this.offsetHours) % 24) + 24) % 24;
    },
    // True while the lightmap has any effect; at full day the renderer skips it completely
    get dark() {
        return this.day01 < 0.98 || this.dim > 0.02;
    },
    // Monotonic world hours since the run began (sim time plus every skip): what an APB's expiry is measured against.
    absHours() {
        return (simClock.now / this.daySec) * 24 + this.offsetHours;
    },
    // Gameplay time skip: moves the clock of day only (weather fronts keep running in real seconds)
    advanceHours(h) {
        this.offsetHours = (((this.offsetHours + h) % 24) + 24) % 24;
    },
    reset() {
        this.offsetHours = 0;
        this.daySec = DAY_SEC;
    },
    update() {
        const a = ambientAt(this.tod(), this.ambient);
        this.day01 = clamp01((Math.min(a.r, a.g, a.b) - 0.2) / 0.8);
        this.glow01 = clamp01((0.75 - this.day01) / 0.5);
        // rain and a heavy overcast: a cool grey wash on top of the time-of-day ambient
        const r = (this.dim = Math.max(weather.rain01, 0.3 * weather.overcast01));
        a.r *= 1 - 0.24 * r;
        a.g *= 1 - 0.2 * r;
        a.b *= 1 - 0.12 * r;
        // lightning: a brief blue-white flash over everything
        const L = weather.lightning01;
        if (L > 0) {
            a.r += (FLASH.r - a.r) * 0.9 * L;
            a.g += (FLASH.g - a.g) * 0.9 * L;
            a.b += (FLASH.b - a.b) * 0.9 * L;
        }
    }
};
