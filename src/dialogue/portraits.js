import { hash01 } from '../loot.js';
import { HAIR_COLORS, SKIN_TONES } from '../palette.js';

// --- NPC BUST PORTRAITS ---
// `src/assets/sprites/portraits/<key>__<mood>.png` (key = the NPC's `portrait`, else its id) wins when the art exists. When it does not, a deterministic
// procedural bust is drawn instead: same silhouette for the same contact, a different brow/mouth per mood. No
// `simRand`, no `Math.random` — hash01(id, mood, k) is the only "noise", so the placeholder is identical every session.
const URLS = import.meta.glob('../assets/sprites/portraits/*.png', { eager: true, query: '?url', import: 'default' });
const MOODS = ['neutral', 'smirk', 'angry', 'panicked'];
const images = new Map();
const drawn = new Set();

const moodIndex = (mood) => Math.max(0, MOODS.indexOf(mood));
const idSeed = (id) => {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return h;
};

export function portraitURL(contactId, mood) {
    return URLS[`../assets/sprites/portraits/${contactId}__${mood}.png`] ?? null;
}

function loadImage(url) {
    if (!url || images.has(url)) return images.get(url) ?? null;
    const img = new Image();
    img.src = url;
    images.set(url, img);
    return img;
}

// 32x32 logical bust scaled 4x: shoulders, head, hair/hat, eyes, and a mood-specific brow/mouth.
function drawPlaceholder(ctx, contact, mood) {
    const seed = idSeed(contact.id);
    const mi = moodIndex(mood);
    const skin = SKIN_TONES[Math.floor(hash01(seed, 1, 1) * SKIN_TONES.length)];
    const hair = HAIR_COLORS[Math.floor(hash01(seed, mi + 2, 1) * HAIR_COLORS.length)];
    const hat = hash01(seed, 9, 1) > 0.55;
    const px = (x, y, w, h, color) => {
        ctx.fillStyle = color;
        ctx.fillRect(x * 4, y * 4, w * 4, h * 4);
    };
    ctx.clearRect(0, 0, 128, 128);
    // shoulders + collar
    px(4, 24, 24, 8, contact.color || '#3a3b3e');
    px(14, 22, 4, 4, '#14130f');
    // neck + head
    px(14, 20, 4, 4, skin);
    px(9, 6, 14, 15, skin);
    // hair / hat
    px(9, 4, 14, 4, hair);
    if (hat) px(7, 2, 18, 2, '#14130f');
    // eyes
    px(11, 12, 2, 2, '#14130f');
    px(19, 12, 2, 2, '#14130f');
    // brows: flat / one raised / V / both high
    if (mood === 'angry') {
        px(10, 10, 3, 1, '#14130f');
        px(19, 10, 3, 1, '#14130f');
        px(12, 11, 1, 1, '#14130f');
        px(19, 11, 1, 1, '#14130f');
    } else if (mood === 'smirk') {
        px(10, 10, 4, 1, '#14130f');
        px(19, 9, 3, 1, '#14130f');
    } else if (mood === 'panicked') {
        px(10, 9, 4, 1, '#14130f');
        px(18, 9, 4, 1, '#14130f');
    } else {
        px(10, 10, 4, 1, '#14130f');
        px(18, 10, 4, 1, '#14130f');
    }
    // mouth
    if (mood === 'smirk') px(15, 17, 5, 1, '#14130f');
    else if (mood === 'angry') px(13, 17, 6, 1, '#14130f');
    else if (mood === 'panicked') px(14, 16, 4, 3, '#14130f');
    else px(14, 17, 4, 1, '#14130f');
    // 1 px ink frame so the bust reads on the paper card
    ctx.strokeStyle = '#14130f';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, 126, 126);
}

/** Draw the bust for `contact` in `mood` onto a 128x128 canvas (placeholder first, PNG overlay when it loads). */
export function drawPortrait(canvas, contact, mood) {
    if (!canvas || !contact) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawPlaceholder(ctx, contact, mood);
    const url = portraitURL(contact.portrait ?? contact.id, mood);
    if (!url) return;
    const img = loadImage(url);
    if (!img) return;
    const paint = () => {
        if (!img.width) return;
        ctx.clearRect(0, 0, 128, 128);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, 128, 128);
        drawn.add(`${contact.id}__${mood}`);
    };
    if (img.complete && img.width) paint();
    else img.addEventListener('load', paint, { once: true });
}
