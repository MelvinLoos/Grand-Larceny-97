// URL / storage routing for the TV modes. Pure (the caller passes location parts and storage), never touches the sim.
// Only query / hash parameters are used: GitHub Pages serves a single index.html, so path routes would 404.

export const CAST_KEY = 'gl97-cast';
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const ROOM_RE = new RegExp(`^[${ROOM_ALPHABET}]{4}$`);
const TV_UA = /SMART-TV|SmartTV|Tizen|Web0S|webOS|BRAVIA|AFT[A-Z]|CrKey|HbbTV|NetCast|VIDAA/i;

const safe = (fn, fallback) => {
    try {
        return fn();
    } catch {
        return fallback;
    }
};

/** A 4-letter room code from the pairing alphabet, uppercased; null when it is not one. */
export function normalizeRoomCode(raw) {
    const code = String(raw ?? '')
        .trim()
        .toUpperCase();
    return ROOM_RE.test(code) ? code : null;
}

/**
 * @param {{search?: string, hash?: string, ua?: string, storage?: Pick<Storage,'getItem'|'setItem'|'removeItem'>|null}} src
 * @returns {{pad: string|null, cast: boolean, tv: boolean}}
 *  pad  - phone-controller room code from ?pad=XXXX or #pad=XXXX
 *  cast - phone TV Cast mode (?cast=1 / ?cast=0 persist; otherwise the stored choice)
 *  tv   - TV layout (10-foot HUD + render caps): ?tv=1 / ?tv=0, else detected from the user agent
 */
export function parseMode({ search = '', hash = '', ua = '', storage = null } = {}) {
    const q = new URLSearchParams(search);
    const h = new URLSearchParams(String(hash).replace(/^#/, ''));
    const pad = normalizeRoomCode(q.get('pad') ?? h.get('pad'));
    const castParam = q.get('cast');
    if (castParam === '1') safe(() => storage?.setItem(CAST_KEY, '1'));
    else if (castParam === '0') safe(() => storage?.removeItem(CAST_KEY));
    const cast = castParam === '1' || (castParam !== '0' && safe(() => storage?.getItem(CAST_KEY), null) === '1');
    const tvParam = q.get('tv');
    const tv = tvParam === '1' || (tvParam !== '0' && TV_UA.test(ua));
    if (pad) return { pad, cast: false, tv: false };
    return { pad: null, cast: cast && !tv, tv };
}

/** A fresh room code. Uses the Web Crypto RNG, never the simulation's seeded RNG (src/sim/rng.js). */
export function makeRoomCode(rand = (n) => crypto.getRandomValues(new Uint8Array(n))) {
    const bytes = rand(4);
    let code = '';
    for (let i = 0; i < 4; i++) code += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length]; // 256 % 32 == 0: no modulo bias
    return code;
}

export const roomName = (code) => `neonbay-v1-${code}`;
