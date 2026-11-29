// --- HUMAN ATTENTION VARIANCE (PR 15) ---
// Innate temperament and rare momentary distraction, derived from each entity's own seed with a pure hash.
// NOT ONE simRand() DRAW lives in here: the gameplay RNG stream (and tests/golden.test.js) must never see this
// system, so a pedestrian checking their pager can never shift what the city does next.

// mulberry32-shaped pure hash (the same shape as sim/citizens.js hash() and sim/weather.js h()): a row's choices
// never depend on the order rows are visited, and there is no state to advance.
export function hash01(seed, step) {
    let t = (seed + Math.imul(step | 0, 0x9e3779b9)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Temperaments: ~25% cautious, ~60% average, ~15% impatient/reckless.
// ttc    - seconds of crosswalk gap the walker insists on before stepping off the curb
// look   - driver forward lookahead multiplier (cautious sees further, reckless reacts later)
// walk   - pedestrian walking pace
// cruise - driver cruising pace
// follow - driver following-distance multiplier (reckless tailgates)
// horn   - how quickly a driver reaches for the horn (divides the honk cooldown)
export const C_CAUTIOUS = 0;
export const C_AVERAGE = 1;
export const C_RECKLESS = 2;
export const TEMPER = [
    { ttc: 2.5, look: 1.1, walk: 0.92, cruise: 0.92, follow: 1.25, horn: 1.4 },
    { ttc: 1.9, look: 1.0, walk: 1.0, cruise: 1.0, follow: 1.0, horn: 1.0 },
    { ttc: 1.25, look: 0.85, walk: 1.1, cruise: 1.1, follow: 0.72, horn: 0.55 }
];

// One classification per entity, from a fixed salt: the same seed is cautious forever
export function temperOf(seed) {
    const r = hash01(seed, 0x51ed27);
    return r < 0.25 ? C_CAUTIOUS : r < 0.85 ? C_AVERAGE : C_RECKLESS;
}

// A ~3.5 s distraction window roughly once every 90-140 s per individual: ~3% of the time at any instant.
// Checking a '97 pager on foot, or tuning the radio in a car. Pure function of (seed, now).
export const DISTRACT_SEC = 3.5;
export function isDistracted(seed, now) {
    const period = 90 + 50 * hash01(seed, 11); // 90..140 s, per individual
    const phase = period * hash01(seed, 12); // their own offset in that cycle
    return (now + phase) % period < DISTRACT_SEC;
}

// Cars: the seed comes from the car's own identity `id` (unique for the run, stable across traffic recycling).
// Deliberately NOT `_gs`: the renderer lazily fills that grime seed with Math.random(), which would leak
// non-determinism into driving AI in the browser.
export const carSeed = (c) => Math.imul(c.id, 0x9e3779b1) >>> 0;
