// Pure floating-stick geometry shared by the touch stick (touch.js) and, later, the phone pad / Cast pedals.
export const STICK_RADIUS = 56;

/**
 * Thumb vector for a floating stick.
 * (ox, oy) is where the stick origin currently sits, (px, py) is the pointer. Past FOLLOW the origin is dragged
 * along so the stick re-centres under a wide thumb sweep. `dead` is true inside the deadzone (direction untouched).
 * @returns {{ox:number, oy:number, nx:number, ny:number, knobX:number, knobY:number, mag:number, dead:boolean}}
 */
export function stickVector(ox, oy, px, py, R = STICK_RADIUS) {
    const deadzone = R * 0.18;
    const follow = R * 1.4;
    let dx = px - ox;
    let dy = py - oy;
    let d = Math.hypot(dx, dy);
    if (d > follow) {
        const k = (d - follow) / d;
        ox += dx * k;
        oy += dy * k;
        dx = px - ox;
        dy = py - oy;
        d = follow;
    }
    const c = Math.min(d, R);
    const nx = d > 0 ? dx / d : 0;
    const ny = d > 0 ? dy / d : 0;
    const dead = d < deadzone;
    return {
        ox,
        oy,
        nx,
        ny,
        knobX: nx * c,
        knobY: ny * c,
        mag: dead ? 0 : Math.min(1, (d - deadzone) / (R - deadzone)),
        dead
    };
}
