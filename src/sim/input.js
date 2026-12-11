import { cutscene, keys, mouse, pad, stick } from '../state.js';

// Input adapter: turns raw device state (keyboard, mouse, the analog touch stick and the virtual Fire / Brake keys
// the touch buttons press) into what the player *means* this step. The simulation reads intent only, so keyboard
// and touch share one code path and either can be scripted headless by setting keys / mouse / stick.
export const inputState = {
    stickReverse: false, // hysteresis for point-to-go reversing
    bombLatch: false, // B arms once per press, not once per frame
    hookLatch: false // H hooks / unhooks once per press
};

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export const intent = {
    up: false,
    down: false,
    left: false,
    right: false,
    brake: false, // keyboard Space
    touchBrake: false, // touch BRAKE button: handbrake only, never the fire-engine jet
    stickOn: false,
    stickX: 0,
    stickY: 0,
    stickMag: 0,
    fireHeld: false, // on-foot weapon: mouse, Ctrl, touch FIRE, or Space when on foot
    jetHeld: false, // fire-engine roof cannon: mouse, Ctrl, touch FIRE, or Space
    cannonHeld: false, // tank cannon: mouse, left Ctrl, touch FIRE
    assistAim: false, // touch FIRE without the mouse: nudge the aim onto a target
    padDrive: false, // gamepad-style analog driving (relative steering) is live
    steer: 0, // -1..1 relative steering from the pad
    gas: 0,
    padBrake: 0,
    padHandbrake: false,
    aimOn: false, // right stick aims on foot / slews the turret
    aimAngle: 0
};

// Reads the devices into `intent`. `inCar`: is the player in a vehicle (Space is the fire key only on foot)
export function readIntent(inCar) {
    const i = intent;
    if (cutscene.lock) {
        // A cutscene owns the controls: every axis and button reads as released (raw devices are left alone, so a key
        // still held when the scene ends simply applies on the very next tick)
        for (const k of Object.keys(i)) i[k] = typeof i[k] === 'boolean' ? false : 0;
        return i;
    }
    i.up = !!(keys['KeyW'] || keys['ArrowUp']);
    i.down = !!(keys['KeyS'] || keys['ArrowDown']);
    i.left = !!(keys['KeyA'] || keys['ArrowLeft']);
    i.right = !!(keys['KeyD'] || keys['ArrowRight']);
    i.brake = !!keys['Space'];
    i.touchBrake = !!keys['Brake'];
    i.stickOn = stick.active && stick.mag > 0;
    i.stickX = stick.x;
    i.stickY = stick.y;
    i.stickMag = stick.mag;
    const padLive = pad.active;
    const padFire = padLive && pad.fire;
    const fire = mouse.down || keys['ControlLeft'] || keys['ControlRight'] || keys['Fire'] || padFire;
    i.fireHeld = !!(fire || (!inCar && i.brake));
    i.jetHeld = !!(fire || i.brake);
    i.cannonHeld = !!(mouse.down || keys['ControlLeft'] || keys['Fire'] || padFire);
    i.aimOn = padLive && pad.aimOn;
    i.aimAngle = pad.aimAngle;
    i.assistAim = (!!keys['Fire'] || (padFire && !i.aimOn)) && !mouse.down;
    // Gamepad-style sources: relative steering + analog pedals in a car, or the move stick (on foot, or point-to-go)
    i.padDrive = padLive && inCar && pad.relative;
    i.steer = i.padDrive ? pad.steer : 0;
    i.gas = i.padDrive ? pad.gas : 0;
    i.padBrake = i.padDrive ? pad.brake : 0;
    i.padHandbrake = padLive && pad.handbrake;
    if (padLive && !i.padDrive && pad.mmag > 0 && !i.stickOn) {
        i.stickOn = true;
        i.stickX = pad.mx;
        i.stickY = pad.my;
        i.stickMag = pad.mmag;
    }
    return i;
}

// Is the player asking for the handbrake? The keyboard Space is the fire key in a fire engine; touch BRAKE is not
export const handbrakeHeld = (it, spec) => it.touchBrake || it.padHandbrake || (it.brake && !spec.turret);

// Analog throttle (-1..1) and heading error for driving a car. With the stick it is point-to-go: the car turns
// toward where the stick points, backing up instead when the stick points mostly behind it (with hysteresis so a
// stick held at the boundary does not flip-flop). A tank pivots in place, so it never reverses on the stick.
const drive = { throttle: 0, headingErr: 0 };
export function driveCommand(car, it) {
    let throttle = it.up ? 1 : it.down ? -1 : 0;
    if (it.padDrive && !it.up && !it.down) throttle = it.gas - it.padBrake; // analog triggers
    let headingErr = 0;
    if (it.stickOn) {
        const diff = wrap(Math.atan2(it.stickY, it.stickX) - car.angle);
        const adiff = Math.abs(diff);
        if (!car.spec.isTank) inputState.stickReverse = inputState.stickReverse ? adiff > 2.0 : adiff > 2.4;
        else inputState.stickReverse = false;
        if (inputState.stickReverse) {
            throttle = -it.stickMag;
            headingErr = wrap(diff + Math.PI);
        } else {
            throttle = it.stickMag * (1 - (0.5 * adiff) / Math.PI);
            headingErr = diff;
        }
    } else {
        inputState.stickReverse = false;
    }
    drive.throttle = throttle;
    drive.headingErr = headingErr;
    return drive;
}

// On-foot movement: unit direction and pace (0..1 from the stick, 1 from the keys); `moving` mirrors the old check
const foot = { mx: 0, my: 0, pace: 1, moving: false };
export function footCommand(it) {
    let mx = (it.right ? 1 : 0) - (it.left ? 1 : 0);
    let my = (it.down ? 1 : 0) - (it.up ? 1 : 0);
    let pace = 1;
    const len = Math.hypot(mx, my);
    if (it.stickOn) {
        mx = it.stickX;
        my = it.stickY;
        pace = it.stickMag;
    } else if (len > 0) {
        mx /= len;
        my /= len;
    }
    foot.mx = mx;
    foot.my = my;
    foot.pace = pace;
    foot.moving = it.stickOn || len > 0;
    return foot;
}

// True once per press of T (or the touch HOOK button, which presses KeyT)
export function hookPressed() {
    if (keys['KeyT'] && !inputState.hookLatch) {
        inputState.hookLatch = true;
        return true;
    }
    if (!keys['KeyT']) inputState.hookLatch = false;
    return false;
}

// True once per press of B
export function bombPressed() {
    if (keys['KeyB'] && !inputState.bombLatch) {
        inputState.bombLatch = true;
        return true;
    }
    if (!keys['KeyB']) inputState.bombLatch = false;
    return false;
}
