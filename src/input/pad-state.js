// The device-neutral controller snapshot every pad-like source (gamepad, Cast pedals, remote phone) produces,
// and the helpers that merge and smooth it. Pure: no DOM, no sim imports.

export const BUTTONS = [
    'enter', // Y: enter / exit vehicle (context action)
    'next', // LB / D-pad down: next weapon
    'prev', // D-pad up: previous weapon
    'map', // Back / Select: fold-out map
    'pause', // Start
    'horn', // L3
    'radio', // R3
    'accept', // A: menu accept
    'back', // B: menu back
    'up',
    'down',
    'left',
    'right' // menu navigation (D-pad or left stick)
];

export function createPadState() {
    return {
        connected: false,
        activity: false, // any non-neutral input this frame
        steer: 0, // -1..1, car-relative
        gas: 0, // 0..1
        brake: 0, // 0..1
        zoom: 0, // -1..1: triggers / phone pedals only (the city map's zoom axis; A and X do not count)
        mx: 0, // movement direction (unit) with magnitude mmag, for on-foot / point-to-go
        my: 0,
        mmag: 0,
        rx: 0, // aim direction (unit) with magnitude rmag
        ry: 0,
        rmag: 0,
        fire: false,
        handbrake: false,
        buttons: Object.fromEntries(BUTTONS.map((b) => [b, false]))
    };
}

/** Merge several pad snapshots into one: strongest axis wins, pedals max, buttons OR. */
export function mergePads(list) {
    const out = createPadState();
    for (const p of list) {
        if (!p?.connected) continue;
        out.connected = true;
        out.activity ||= p.activity;
        if (Math.abs(p.steer) > Math.abs(out.steer)) out.steer = p.steer;
        out.gas = Math.max(out.gas, p.gas);
        out.brake = Math.max(out.brake, p.brake);
        if (Math.abs(p.zoom) > Math.abs(out.zoom)) out.zoom = p.zoom;
        if (p.mmag > out.mmag) {
            out.mx = p.mx;
            out.my = p.my;
            out.mmag = p.mmag;
        }
        if (p.rmag > out.rmag) {
            out.rx = p.rx;
            out.ry = p.ry;
            out.rmag = p.rmag;
        }
        out.fire ||= p.fire;
        out.handbrake ||= p.handbrake;
        for (const b of BUTTONS) out.buttons[b] ||= p.buttons[b];
    }
    return out;
}

/** One-pole low-pass for steering (Cast-latency damping). tau in seconds; tau <= 0 passes the target through. */
export function smoothSteer(prev, target, dt, tau) {
    if (!(tau > 0) || !(dt > 0)) return target;
    return prev + (target - prev) * (1 - Math.exp(-dt / tau));
}
