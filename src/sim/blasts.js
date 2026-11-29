import { simClock } from './clock.js';

// The last few explosions, for the renderer's shockwave. A tiny ring: a new blast overwrites the oldest. Times are
// sim seconds, so a wave freezes with the pause and replays deterministically. No RNG.
export const BLAST_CAP = 4;
export const BLAST_LIFE = 0.5;

export const blasts = {
    x: new Float32Array(BLAST_CAP),
    y: new Float32Array(BLAST_CAP),
    radius: new Float32Array(BLAST_CAP), // the blast's damage radius, world px
    power: new Float32Array(BLAST_CAP), // 1 = a normal blast, more for bombs
    t0: new Float64Array(BLAST_CAP).fill(-1e9),
    next: 0,
    add(x, y, radius, power = 1) {
        const i = this.next;
        this.next = (i + 1) % BLAST_CAP;
        this.x[i] = x;
        this.y[i] = y;
        this.radius[i] = radius;
        this.power[i] = power;
        this.t0[i] = simClock.now;
    },
    // Seconds since blast i went off, or -1 when it is over (or the clock was reset under it)
    age(i) {
        const a = simClock.now - this.t0[i];
        return a >= 0 && a < BLAST_LIFE ? a : -1;
    },
    reset() {
        this.t0.fill(-1e9);
        this.next = 0;
    }
};
