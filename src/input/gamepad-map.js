import { createPadState } from './pad-state.js';

export const DEADZONE = 0.15;
const TRIGGER_DEADZONE = 0.05;
const NAV_THRESHOLD = 0.6; // left stick past this counts as a menu direction press

/** Radial deadzone with rescale: unit direction plus 0..1 magnitude (0 inside the deadzone). */
export function radial(x, y, deadzone = DEADZONE) {
    const m = Math.hypot(x, y);
    if (!(m > deadzone)) return { x: 0, y: 0, mag: 0 };
    return { x: x / m, y: y / m, mag: Math.min(1, (m - deadzone) / (1 - deadzone)) };
}

const btnDown = (gp, i) => {
    const b = gp.buttons?.[i];
    return !!b && (typeof b === 'object' ? !!b.pressed || b.value > 0.5 : !!b);
};
const btnValue = (gp, i) => {
    const b = gp.buttons?.[i];
    if (!b) return 0;
    const v = typeof b === 'object' ? (b.value ?? (b.pressed ? 1 : 0)) : +b;
    return v < TRIGGER_DEADZONE ? 0 : Math.min(1, v);
};

/**
 * Maps one Gamepad snapshot to a PadState. `gp` only needs { mapping, axes[], buttons[] } so tests can pass plain objects.
 * 'standard' layout: LX / D-pad steer, RT or A gas, LT or X brake, B handbrake, Y enter/exit, RB fire (A and RT also fire
 * on foot), LB / D-pad down next weapon, D-pad up previous, Back map, Start pause, L3 horn, R3 radio, RS aim.
 * Any other layout falls back to axes 0/1 and face buttons 0..3 only.
 */
export function mapGamepad(gp, { inCar = false, deadzone = DEADZONE } = {}) {
    const s = createPadState();
    if (!gp) return s;
    s.connected = true;
    const standard = gp.mapping === 'standard';
    const left = radial(gp.axes?.[0] ?? 0, gp.axes?.[1] ?? 0, deadzone);
    const right = standard ? radial(gp.axes?.[2] ?? 0, gp.axes?.[3] ?? 0, deadzone) : { x: 0, y: 0, mag: 0 };
    const dUp = standard && btnDown(gp, 12);
    const dDown = standard && btnDown(gp, 13);
    const dLeft = standard && btnDown(gp, 14);
    const dRight = standard && btnDown(gp, 15);
    const dpadX = (dRight ? 1 : 0) - (dLeft ? 1 : 0);

    // movement: analog stick, else the D-pad's horizontal axis (up/down belong to the weapon cycle)
    if (left.mag > 0) {
        s.mx = left.x;
        s.my = left.y;
        s.mmag = left.mag;
        s.steer = left.x * left.mag;
    } else if (dpadX) {
        s.mx = dpadX;
        s.mmag = 1;
        s.steer = dpadX;
    }
    s.rx = right.x;
    s.ry = right.y;
    s.rmag = right.mag;

    const a = btnDown(gp, 0);
    const b = btnDown(gp, 1);
    const x = btnDown(gp, 2);
    const y = btnDown(gp, 3);
    const rt = standard ? btnValue(gp, 7) : 0;
    const lt = standard ? btnValue(gp, 6) : 0;
    s.gas = Math.max(rt, a ? 1 : 0);
    s.brake = Math.max(lt, x ? 1 : 0);
    s.zoom = rt - lt;
    s.handbrake = b;
    s.fire = inCar ? standard && btnDown(gp, 5) : a || (standard && (btnDown(gp, 5) || rt > 0.5));

    const k = s.buttons;
    k.enter = y;
    k.next = standard && (btnDown(gp, 4) || dDown);
    k.prev = dUp;
    k.map = standard && btnDown(gp, 8);
    k.pause = standard && btnDown(gp, 9);
    k.horn = standard && btnDown(gp, 10);
    k.radio = standard && btnDown(gp, 11);
    k.accept = a;
    k.back = b;
    const lx = gp.axes?.[0] ?? 0;
    const ly = gp.axes?.[1] ?? 0;
    k.up = dUp || ly < -NAV_THRESHOLD;
    k.down = dDown || ly > NAV_THRESHOLD;
    k.left = dLeft || lx < -NAV_THRESHOLD;
    k.right = dRight || lx > NAV_THRESHOLD;

    s.activity =
        s.mmag > 0 || s.rmag > 0 || s.gas > 0 || s.brake > 0 || s.fire || s.handbrake || Object.values(k).some(Boolean);
    return s;
}
