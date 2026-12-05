// Tiny persisted settings for the TV / Cast features (localStorage may be blocked: every access is guarded).
const num = (key, fallback) => {
    try {
        const v = parseFloat(localStorage.getItem(key));
        return Number.isFinite(v) ? v : fallback;
    } catch {
        return fallback;
    }
};
const put = (key, value) => {
    try {
        localStorage.setItem(key, String(value));
    } catch {
        // storage blocked: the choice lasts this session only
    }
};

export const GHOST_STEPS = [0.09, 0, 0.25]; // Cast touch UI opacity: ghost, invisible, easy-to-find
export const getGhost = () => num('gl97-ghost', GHOST_STEPS[0]);
export const setGhost = (v) => put('gl97-ghost', v);
export const nextGhost = (v) =>
    GHOST_STEPS[(GHOST_STEPS.findIndex((s) => Math.abs(s - v) < 1e-6) + 1) % GHOST_STEPS.length];

export const getSmooth = () => num('gl97-cast-smooth', 1) > 0; // steering damping for wireless-display lag
export const setSmooth = (on) => put('gl97-cast-smooth', on ? 1 : 0);
