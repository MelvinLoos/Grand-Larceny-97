import { simClock } from './clock.js';
import { weather } from './weather.js';

// Time of day (spec §6.5, PR 13). A pure function of the sim clock, so it is deterministic, freezes with the pause and
// needs no saved state of its own. One in-game day is DAY_SEC real seconds; the game starts at START_TOD.
export const DAY_SEC = 1440;
export const START_TOD = 10;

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

export const worldClock = {
    override: null, // an hour (0..24) pins the time of day, for the ?tod= URL parameter and screenshots
    ambient: { r: 1, g: 1, b: 1 },
    day01: 1, // 1 = full daylight, 0 = deepest night
    dim: 0, // 0..1 overcast from rain: darkens the ambient and keeps the lightmap on in daytime
    glow01: 0, // 0 in daylight .. 1 at night: how much lamps and lit windows shine (they fade in through dusk)
    tod() {
        if (this.override !== null) return this.override;
        return (START_TOD + (simClock.now / DAY_SEC) * 24) % 24;
    },
    // True while the lightmap has any effect; at full day the renderer skips it completely
    get dark() {
        return this.day01 < 0.98 || this.dim > 0.02;
    },
    update() {
        const a = ambientAt(this.tod(), this.ambient);
        this.day01 = Math.min(1, Math.max(0, (Math.min(a.r, a.g, a.b) - 0.2) / 0.8));
        this.glow01 = Math.min(1, Math.max(0, (0.75 - this.day01) / 0.5));
        // rain: a cool grey overcast on top of the time-of-day ambient
        const r = (this.dim = weather.rain01);
        a.r *= 1 - 0.24 * r;
        a.g *= 1 - 0.2 * r;
        a.b *= 1 - 0.12 * r;
    }
};
