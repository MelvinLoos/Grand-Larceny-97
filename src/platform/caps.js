// Safe, feature-detected wrappers around browser capabilities that throw, reject or simply do not exist on iOS Safari,
// Smart-TV engines and older WebViews. Nothing in here ever throws or leaves an unhandled rejection: failure is `false`.

const has = (obj, key) => obj != null && typeof obj[key] === 'function';

/** navigator.vibrate(pattern): true when the browser accepted the pattern. */
export function vibrate(pattern) {
    try {
        return has(globalThis.navigator, 'vibrate') ? !!navigator.vibrate(pattern) : false;
    } catch {
        return false;
    }
}

/** Currently connected gamepads (never throws, never contains null slots). */
export function getPads() {
    try {
        if (!has(globalThis.navigator, 'getGamepads')) return [];
        return Array.from(navigator.getGamepads() ?? []).filter(Boolean);
    } catch {
        return [];
    }
}

/** Dual-rumble pulse on a gamepad. Resolves true when the effect played. */
export function rumble(pad, { strong = 0.5, weak = 0.5, ms = 120 } = {}) {
    try {
        const actuator = pad?.vibrationActuator;
        if (!has(actuator, 'playEffect')) return Promise.resolve(false);
        const res = actuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: ms,
            weakMagnitude: weak,
            strongMagnitude: strong
        });
        return Promise.resolve(res).then(
            () => true,
            () => false
        );
    } catch {
        return Promise.resolve(false);
    }
}

let sentinel = null;
let wakeWanted = false;
let wakeHooked = false;

async function requestWake() {
    try {
        const wl = globalThis.navigator?.wakeLock;
        if (!has(wl, 'request') || sentinel) return !!sentinel;
        sentinel = await wl.request('screen');
        sentinel.addEventListener?.('release', () => (sentinel = null));
        return true;
    } catch {
        sentinel = null;
        return false;
    }
}

/** Screen Wake Lock. The lock is dropped by the browser when the tab hides, so it is re-requested on return. */
export const wakeLock = {
    async acquire() {
        wakeWanted = true;
        if (!wakeHooked && typeof document !== 'undefined') {
            wakeHooked = true;
            document.addEventListener('visibilitychange', () => {
                if (wakeWanted && document.visibilityState === 'visible') requestWake();
            });
        }
        return requestWake();
    },
    async release() {
        wakeWanted = false;
        const s = sentinel;
        sentinel = null;
        try {
            await s?.release?.();
            return !!s;
        } catch {
            return false;
        }
    }
};

/** Fullscreen on the element (default: the page). Resolves true when fullscreen is (now) active. */
export async function enterFullscreen(el) {
    try {
        if (typeof document === 'undefined') return false;
        if (document.fullscreenElement) return true;
        const target = el ?? document.documentElement;
        if (document.fullscreenEnabled && has(target, 'requestFullscreen')) {
            await target.requestFullscreen({ navigationUI: 'hide' });
            return true;
        }
        if (has(target, 'webkitRequestFullscreen')) {
            await target.webkitRequestFullscreen();
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

/** screen.orientation.lock('landscape'): only works in fullscreen on most browsers, absent on iOS. */
export async function lockLandscape() {
    try {
        const o = globalThis.screen?.orientation;
        if (!has(o, 'lock')) return false;
        await o.lock('landscape');
        return true;
    } catch {
        return false;
    }
}

export const hasWebRTC = () => typeof globalThis.RTCPeerConnection === 'function';
