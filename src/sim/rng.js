// Seeded simulation RNG (mulberry32). Every gameplay roll goes through simRand() so a run replays exactly from its seed.
// Cosmetic-only noise (audio, screen shake, grime seeds) stays on Math.random.
let a = 0x9e3779b9;

export function seed(n) {
    a = n >>> 0;
}
export function seedRandom() {
    seed(crypto.getRandomValues(new Uint32Array(1))[0]);
}
export function getState() {
    return a;
}
export function setState(s) {
    a = s >>> 0;
}
export function simRand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
