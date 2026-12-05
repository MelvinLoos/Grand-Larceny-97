// Smart-TV remotes: normalise their keys into the `e.code` vocabulary the rest of the game listens for.
// Many TV engines leave `code` empty and send only `key` / `keyCode`, and the Back button is vendor specific.

const BACK_KEYS = new Set(['GoBack', 'BrowserBack', 'XF86Back']);
const BACK_KEYCODES = new Set([461, 10009]); // webOS, Tizen
const KEY_TO_CODE = {
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Enter: 'Enter',
    Escape: 'Escape'
};
const KEYCODE_TO_CODE = {
    37: 'ArrowLeft',
    38: 'ArrowUp',
    39: 'ArrowRight',
    40: 'ArrowDown',
    13: 'Enter',
    27: 'Escape'
};

/**
 * The `code` this key event should have been delivered with, or null when it is already fine.
 * `inPlay`: Backspace only means Back outside the live game (on a desktop keyboard it is not a pause key).
 * `inField`: the target is a text field, where Backspace must keep editing.
 */
export function normalizedCode(e, { inPlay = false, inField = false } = {}) {
    if (BACK_KEYS.has(e.key) || BACK_KEYCODES.has(e.keyCode)) return 'Escape';
    if (e.key === 'Backspace' && !inPlay && !inField) return 'Escape';
    if (e.code) return null;
    return KEY_TO_CODE[e.key] ?? KEYCODE_TO_CODE[e.keyCode] ?? null;
}

/** Installs the capture-phase normaliser: re-dispatches the event with a usable `code` before any game handler sees it. */
export function installRemoteKeys(getState) {
    window.addEventListener(
        'keydown',
        (e) => {
            if (e.isTrusted === false && e.code) return; // our own synthetic events are already normalised
            const t = e.target;
            const inField = t instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
            const code = normalizedCode(e, { inPlay: getState() === 'play', inField });
            if (!code || code === e.code) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            window.dispatchEvent(new KeyboardEvent('keydown', { code, key: e.key, bubbles: true, cancelable: true }));
        },
        true
    );
    window.addEventListener(
        'keyup',
        (e) => {
            const code = normalizedCode(e, { inPlay: true });
            if (!code || code === e.code) return;
            e.stopImmediatePropagation();
            window.dispatchEvent(new KeyboardEvent('keyup', { code, key: e.key, bubbles: true, cancelable: true }));
        },
        true
    );
}
