// Fixed-timestep driver: the simulation always advances in STEP-second ticks, whatever the display refresh rate.
// Per-frame decays in the sim (grip, drag, braking) therefore feel the same on 30 / 60 / 144 Hz screens.
export const STEP = 1 / 60;

export function createStepper({ step = STEP, maxSteps = 5, maxFrame = 0.25 } = {}) {
    let acc = 0;
    const s = {
        steps: 0, // sim steps run by the last frame()
        alpha: 1, // 0..1 progress into the next step, for render interpolation
        // rawSec: wall-clock seconds since the previous frame. run(step) is called once per owed sim step.
        frame(rawSec, run) {
            acc += Math.min(Math.max(rawSec, 0) || 0, maxFrame);
            let n = 0;
            while (acc >= step && n < maxSteps) {
                run(step);
                acc -= step;
                n++;
            }
            if (acc >= step) acc %= step; // fell behind past the catch-up cap: drop the backlog instead of spiralling
            s.steps = n;
            s.alpha = acc / step;
            return n;
        },
        reset() {
            acc = 0;
            s.steps = 0;
            s.alpha = 1;
        }
    };
    return s;
}
