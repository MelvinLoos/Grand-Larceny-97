// Simulation time in seconds. Advances only inside update(), so it freezes while the game is paused.
export const simClock = {
    now: 0,
    advance(dt) {
        this.now += dt;
    },
    reset() {
        this.now = 0;
    }
};
