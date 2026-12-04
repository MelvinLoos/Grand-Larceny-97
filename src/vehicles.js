import { CAR_TYPES } from './config.js';
import { cv, hexRgb, loadImage } from './foliage.js';
import { INK, VEHICLE_PALETTE } from './palette.js';

// --- VEHICLE SPRITES ---
// Top-down art, nose pointing up. Grey "mask" cars (sedan / sports / muscle) are recoloured once at
// startup; liveried cars (police / taxi / truck / tank) are used as drawn. Every skin is box-filtered to
// RES x its world size ONCE here, so the per-frame draw is a plain nearest-neighbour drawImage.
const URLS = import.meta.glob('./assets/sprites/vehicles/*.png', { eager: true, query: '?url', import: 'default' });
const RES = 2; // baked pixels per world pixel
const BODY_GREY = 214; // dominant body grey of the mask sprites
const GREY_DELTA = 12; // |R-G|, |G-B| tolerance of a mask pixel
const DARK_CUT = 30; // luminance at or below this is outline, never tinted

// protect: keep pure-white pixels (racing stripes); door: livery colour of the opening door flap
const DEFS = {
    sedan: {},
    sports: {},
    muscle: { protect: true },
    police: { door: '#1d2a44' },
    taxi: { door: '#f2c21b' },
    truck: { door: '#3b5f9a' },
    tank_hull: {},
    // ref: the body grey the art was painted in (the recolour scales each pixel by lum / ref)
    streetbike: { ref: 133 },
    armored_van: { door: '#2a2f36', ref: 132 },
    towtruck: { door: '#d9a21b', ref: 128 },
    unicorn: { protect: true, ref: 156 }
};
// Canvas size (px) each PR 25 sprite must have. Drawn length is spec.l, so the aspect ratio sets the drawn width.
export const SPRITE_DIMS = {
    streetbike: { w: 32, h: 96 },
    armored_van: { w: 96, h: 192 },
    towtruck: { w: 96, h: 192 },
    unicorn: { w: 64, h: 128 }
};

// Stand-in hull for a sprite whose PNG is not on disk yet: same canvas size and mask rules as the real art, so
// tint, shadow, wreck, lights and the garage-bay prop all work through the normal buildSkin pipeline.
function buildPlaceholder(spec) {
    const { w, h } = SPRITE_DIMS[spec.sprite] || { w: Math.round(spec.w * 2), h: Math.round(spec.l * 2) };
    const c = cv(w, h);
    const g = c.getContext('2d');
    const r = Math.min(w, h) * 0.22;
    g.fillStyle = spec.tint ? `rgb(${BODY_GREY}, ${BODY_GREY}, ${BODY_GREY})` : spec.colors[0];
    g.strokeStyle = INK;
    g.lineWidth = Math.max(2, w * 0.04);
    g.beginPath();
    g.roundRect(g.lineWidth / 2, g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth, r);
    g.fill();
    g.stroke();
    g.fillStyle = 'rgba(20, 19, 15, 0.7)'; // windscreen band
    g.fillRect(w * 0.16, h * 0.3, w * 0.68, h * 0.12);
    return c;
}
// Tow truck hitch in towtruck.png pixels: the middle of the tail (row 191 spans x 32..63); tow.js uses l / 2 + 2 behind the centre
export const HITCH = { x: 48, y: 190 };
// Tank turret art: the ring centre of the hull and the pivot of the turret, in sprite pixels
const HULL_RING = { x: 48, y: 78 };
const TURRET_PIVOT = { x: 47, y: 118 };

// --- LIVERIES: procedural paint jobs baked once onto the shared truck / sports sprites (no extra image files) ---
const TRUCK_GREY = 189; // luminance of the truck's grey box panels
const GLYPHS = {
    S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
    W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
    A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
    T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..']
};
// Box roof of the truck sprite, in sprite pixels (nose up): x 7..88, y 67..186
const BOX = { cx: 48, cy: 127, x0: 7, x1: 88, y0: 67, y1: 186 };

// Pixel lettering, rotated to read lengthwise along the roof
function pixelText(g, text, cx, cy, scale, color) {
    const w = text.length * 5 + (text.length - 1);
    g.save();
    g.translate(cx, cy);
    g.rotate(-Math.PI / 2);
    g.fillStyle = color;
    [...text].forEach((ch, i) =>
        GLYPHS[ch].forEach((row, r) =>
            [...row].forEach((v, c) => {
                if (v === '#')
                    g.fillRect(-(w * scale) / 2 + (i * 6 + c) * scale, (-7 * scale) / 2 + r * scale, scale, scale);
            })
        )
    );
    g.restore();
}

const LIVERIES = {
    swat: {
        body: '#171d2e',
        cab: '#0e111b',
        ref: TRUCK_GREY,
        paint(g) {
            pixelText(g, 'SWAT', BOX.cx, BOX.cy, 4, '#f4f4f5');
            g.fillStyle = '#f4f4f5';
            g.fillRect(BOX.x0 + 6, BOX.y0 + 6, 3, BOX.y1 - BOX.y0 - 12);
            g.fillRect(BOX.x1 - 8, BOX.y0 + 6, 3, BOX.y1 - BOX.y0 - 12);
        },
        lights: [{ x0: 24, x1: 72, y: 34, h: 8, c: ['#d23a2a', '#3b82f6'] }]
    },
    ambulance: {
        body: '#f6f3ec',
        cab: '#e6e2d6',
        ref: TRUCK_GREY,
        paint(g) {
            g.fillStyle = '#d6302a';
            g.fillRect(BOX.x0 + 8, BOX.y0 + 5, 7, BOX.y1 - BOX.y0 - 10); // side stripes
            g.fillRect(BOX.x1 - 14, BOX.y0 + 5, 7, BOX.y1 - BOX.y0 - 10);
            g.fillRect(BOX.cx - 20, BOX.cy - 6, 40, 12); // red cross
            g.fillRect(BOX.cx - 6, BOX.cy - 20, 12, 40);
        },
        lights: [{ x0: 24, x1: 72, y: 34, h: 8, c: ['#d23a2a', '#f4f4f5'] }]
    },
    firetruck: {
        body: '#c8281e',
        cab: '#a41e17',
        ref: TRUCK_GREY,
        paint(g) {
            g.fillStyle = '#d9dde3'; // roof ladder: two rails and rungs
            g.fillRect(BOX.cx - 18, BOX.y0 + 8, 5, 104);
            g.fillRect(BOX.cx + 13, BOX.y0 + 8, 5, 104);
            g.fillStyle = '#aeb4bd';
            for (let y = BOX.y0 + 12; y < BOX.y0 + 108; y += 12) g.fillRect(BOX.cx - 18, y, 36, 3);
            g.strokeStyle = '#9aa1ab'; // coiled hose at the tail
            g.lineWidth = 5;
            g.beginPath();
            g.arc(BOX.cx, BOX.y1 - 16, 11, 0, Math.PI * 2);
            g.stroke();
            g.fillStyle = '#f2c21b'; // gold trim
            g.fillRect(BOX.x0 + 5, BOX.y0 + 4, 3, BOX.y1 - BOX.y0 - 8);
            g.fillRect(BOX.x1 - 7, BOX.y0 + 4, 3, BOX.y1 - BOX.y0 - 8);
        },
        lights: [{ x0: 24, x1: 72, y: 34, h: 8, c: ['#ffb020', '#d23a2a'] }]
    },
    fbi: {
        body: '#34373d',
        ref: BODY_GREY,
        lights: [{ x0: 26, x1: 38, y: 70, h: 3, c: ['#d23a2a', '#3b82f6'] }] // dash strobe behind the windshield
    }
};
// Roof light bars per sprite, in sprite pixels (police.png is 64x128, the truck 96x192)
const LIGHTS = {
    police: [{ x0: 16, x1: 47, y: 61, h: 6, c: ['#d23a2a', '#3b82f6'] }],
    // tow truck: amber beacon bar on the cab roof, lit while a car is hooked (lightsOnly: strobing but silent)
    towtruck: [{ x0: 34, x1: 62, y: 63, h: 5, c: ['#ffb020', '#ff7a1a'] }]
};

// Repaint the truck's blue cab (and nothing else: the windshield is a different hue)
function remapAccent(src, hex) {
    const c = cv(src.width, src.height);
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height);
    const d = im.data;
    const [tr, tg, tb] = hexRgb(hex);
    for (let i = 0; i < d.length; i += 4) {
        if (!d[i + 3] || d[i + 1] - d[i] < 30 || d[i + 2] - d[i] < 40) continue;
        const k = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 103;
        d[i] = Math.min(255, tr * k);
        d[i + 1] = Math.min(255, tg * k);
        d[i + 2] = Math.min(255, tb * k);
    }
    g.putImageData(im, 0, 0);
    return c;
}

function bakeLivery(raw, lv) {
    let c = recolor(raw, lv.body, false, lv.ref);
    if (lv.cab) c = remapAccent(c, lv.cab);
    if (lv.paint) lv.paint(c.getContext('2d'));
    return c;
}

const SKINS = {}; // car type key -> skin
const DOORS = new Map(); // colour -> 12x5 door flap canvas

function toCanvas(img) {
    const c = cv(img.width, img.height);
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
}

// Area-average downscale (premultiplied) so no canvas smoothing is needed anywhere
function boxScale(src, tw, th) {
    const sd = src.getContext('2d').getImageData(0, 0, src.width, src.height).data;
    const out = cv(tw, th);
    const og = out.getContext('2d');
    const od = og.createImageData(tw, th);
    const sx = src.width / tw;
    const sy = src.height / th;
    for (let y = 0; y < th; y++) {
        const y0 = Math.floor(y * sy);
        const y1 = Math.max(y0 + 1, Math.ceil((y + 1) * sy));
        for (let x = 0; x < tw; x++) {
            const x0 = Math.floor(x * sx);
            const x1 = Math.max(x0 + 1, Math.ceil((x + 1) * sx));
            let r = 0,
                g = 0,
                b = 0,
                a = 0,
                n = 0;
            for (let yy = y0; yy < y1; yy++)
                for (let xx = x0; xx < x1; xx++) {
                    const i = (yy * src.width + xx) * 4;
                    const al = sd[i + 3];
                    r += sd[i] * al;
                    g += sd[i + 1] * al;
                    b += sd[i + 2] * al;
                    a += al;
                    n++;
                }
            const o = (y * tw + x) * 4;
            if (a > 0) {
                od.data[o] = r / a;
                od.data[o + 1] = g / a;
                od.data[o + 2] = b / a;
            }
            od.data[o + 3] = a / n;
        }
    }
    og.putImageData(od, 0, 0);
    return out;
}

// Grey mask pixels (not outline, not coloured glass/lights, optionally not pure white) take the paint
function recolor(src, hex, protect, ref = BODY_GREY) {
    const c = cv(src.width, src.height);
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    const im = g.getImageData(0, 0, c.width, c.height);
    const d = im.data;
    const [tr, tg, tb] = hexRgb(hex);
    for (let i = 0; i < d.length; i += 4) {
        if (!d[i + 3]) continue;
        const r = d[i],
            gg = d[i + 1],
            b = d[i + 2];
        const mn = Math.min(r, gg, b);
        if (Math.max(r, gg, b) - mn > GREY_DELTA) continue;
        const lum = 0.299 * r + 0.587 * gg + 0.114 * b;
        if (lum <= DARK_CUT || (protect && mn >= 250)) continue;
        const k = lum / ref;
        d[i] = Math.min(255, tr * k);
        d[i + 1] = Math.min(255, tg * k);
        d[i + 2] = Math.min(255, tb * k);
    }
    g.putImageData(im, 0, 0);
    return c;
}

// Same silhouette, flat colour
function flat(src, fill) {
    const c = cv(src.width, src.height);
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = fill;
    g.fillRect(0, 0, c.width, c.height);
    return c;
}

function scorch(src) {
    const c = cv(src.width, src.height);
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(24, 24, 26, 0.72)';
    g.fillRect(0, 0, c.width, c.height);
    return c;
}

function buildPiece(raw, tw, th) {
    const plain = boxScale(raw, tw, th);
    return {
        plain,
        wreck: scorch(plain),
        shadow: flat(plain, 'rgba(0, 0, 0, 0.35)'), // ground pass, matches ped / tree shadows
        mask: flat(plain, '#000') // opaque silhouette, clips the grime layer
    };
}

function buildSkin(spec, imgs) {
    const hull = imgs[spec.sprite];
    const k = spec.l / hull.height;
    const dw = hull.width * k;
    const tw = Math.round(dw * RES);
    const th = Math.round(spec.l * RES);
    const lv = LIVERIES[spec.livery];
    const raw = lv ? bakeLivery(toCanvas(hull), lv) : toCanvas(hull);
    const skin = {
        ...buildPiece(raw, tw, th),
        raw,
        dw,
        dh: spec.l,
        k,
        tw,
        th,
        def: lv?.cab ? { ...DEFS[spec.sprite], door: lv.cab } : DEFS[spec.sprite],
        lights: lv?.lights || LIGHTS[spec.sprite] || null,
        rw: hull.width,
        rh: hull.height,
        tints: new Map()
    };
    skin.tintable = !!spec.tint;
    if (spec.isTank && imgs.tank_turret) {
        const t = imgs.tank_turret;
        const tp = buildPiece(toCanvas(t), tw, th);
        skin.turret = {
            ...tp,
            ox: TURRET_PIVOT.x * k, // pivot inside the drawn turret, world px
            oy: TURRET_PIVOT.y * k,
            ring: (hull.height / 2 - HULL_RING.y) * k, // hull ring, forward of the car centre
            barrel: TURRET_PIVOT.y * k // pivot -> barrel tip
        };
    }
    return skin;
}

export async function bakeVehicles() {
    const names = [...Object.keys(DEFS), 'tank_turret'];
    // A name with no PNG on disk has no URL: never request `undefined` (a 404 would be a console error)
    const loaded = await Promise.all(
        names.map((n) => {
            const url = URLS[`./assets/sprites/vehicles/${n}.png`];
            return url ? loadImage(url, 6000) : null;
        })
    );
    const imgs = {};
    names.forEach((n, i) => {
        if (loaded[i]) imgs[n] = loaded[i];
    });
    for (const [key, spec] of Object.entries(CAR_TYPES)) {
        if (spec.sprite && !imgs[spec.sprite] && SPRITE_DIMS[spec.sprite]) imgs[spec.sprite] = buildPlaceholder(spec);
        if (!spec.sprite || !imgs[spec.sprite]) continue; // missing art -> vector fallback
        const skin = buildSkin(spec, imgs);
        if (skin.tintable)
            for (const hex of [...VEHICLE_PALETTE, ...(spec.ownPalette ? spec.colors : [])])
                bodyOf({ color: hex, hp: 1 }, skin); // pre-bake every paint
        SKINS[key] = skin;
    }
}

export const skinOf = (c) => SKINS[c.typeKey] || null;

// Body canvas for the car's colour (palette colours are pre-baked; odd ones bake once on first use)
export function bodyOf(c, skin) {
    if (c.hp <= 0) return skin.wreck;
    if (!skin.tintable) return skin.plain;
    let m = skin.tints.get(c.color);
    if (!m) {
        m = boxScale(recolor(skin.raw, c.color, skin.def.protect, skin.def.ref), skin.tw, skin.th);
        skin.tints.set(c.color, m);
    }
    return m;
}

// 5 wide x 12 long flap with a 1px outline
export function doorFor(color) {
    let d = DOORS.get(color);
    if (!d) {
        d = cv(12, 5);
        const g = d.getContext('2d');
        g.fillStyle = INK;
        g.fillRect(0, 0, 12, 5);
        g.fillStyle = color;
        g.fillRect(1, 1, 10, 3);
        DOORS.set(color, d);
    }
    return d;
}

// World-space tank geometry: where the ring sits ahead of the hull centre, and barrel length
export function tankGeom(c) {
    const t = skinOf(c)?.turret;
    return t ? { ring: t.ring, barrel: t.barrel } : { ring: -4, barrel: 38 };
}
