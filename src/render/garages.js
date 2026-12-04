import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { HAZARD, INK } from '../palette.js';
import { allBarriers } from '../world/barriers.js';
import { GARAGES, slabAlpha } from '../world/garages.js';
import { deckAt, decks } from '../world/levels.js';
import { canvasTexture, makeCanvas } from './bake.js';

// Garage decks, ramps, rails and slab faces for every stacked level (world/garages.js), drawn on that level's group of
// the `upper` layer (render/pixi.js). Every static piece is baked once at construction; the only per-frame work is the
// cutaway fade: while the viewer stands inside a garage, every slab ABOVE the viewer's floor turns see-through, so a
// car on the street floor is visible under L1, and one on L1 under the roof.
//
//   viewer level 0 (under the decks) : L1 and L2 slabs at 0.25
//   viewer level 1                   : L2 slab at 0.25, L1 solid
//   viewer level 2 (on the roof)     : everything solid
//   viewer outside the footprint     : everything solid

const RES = 0.5; // baked canvas px per world px
const FACE = 10; // visible slab face, south and east (the 2.5D edge)
const FADE = 0.18; // per-frame ease towards the target alpha
const CONCRETE = '#8f8c82';
const CONCRETE_RAMP = '#7d7a70';

function bakeDeck(d) {
    const w = d.x1 - d.x0;
    const h = d.y1 - d.y0;
    const cv = makeCanvas(w * RES, h * RES);
    const g = cv.getContext('2d');
    g.scale(RES, RES);
    g.fillStyle = d.kind === 'floor' ? CONCRETE : d.kind === 'kicker' ? '#6f6c63' : CONCRETE_RAMP;
    g.fillRect(0, 0, w, h);
    // expansion joints every 72 px
    g.fillStyle = 'rgba(20, 19, 15, 0.16)';
    for (let x = 72; x < w; x += 72) g.fillRect(x, 0, 2, h);
    for (let y = 72; y < h; y += 72) g.fillRect(0, y, w, 2);
    if (d.kind === 'floor') {
        // lane dashes down the long axis, parking bays along both long edges of a wide floor
        g.fillStyle = 'rgba(240, 240, 232, 0.5)';
        if (w >= h) for (let x = 14; x < w - 14; x += 34) g.fillRect(x, h / 2 - 1.5, 18, 3);
        else for (let y = 14; y < h - 14; y += 34) g.fillRect(w / 2 - 1.5, y, 3, 18);
        if (Math.min(w, h) >= 200) {
            g.fillStyle = 'rgba(240, 240, 232, 0.7)';
            for (let k = 36; k < Math.max(w, h) - 20; k += 36) {
                if (w >= h) {
                    g.fillRect(k, 12, 2.5, 38);
                    g.fillRect(k, h - 50, 2.5, 38);
                } else {
                    g.fillRect(12, k, 38, 2.5);
                    g.fillRect(w - 50, k, 38, 2.5);
                }
            }
        }
        if (w >= 200 && h >= 200) {
            g.fillStyle = 'rgba(20, 19, 15, 0.35)';
            g.font = '700 54px "Barlow Condensed", sans-serif';
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText(d.level === 2 ? 'ROOF' : d.garage === 'skydeck' ? 'SKYDECK' : `L${d.level}`, w / 2, h / 2 - 34);
        }
    } else if (d.kind === 'ramp') {
        // chevrons point uphill
        const alongX = d.axis === 'x';
        const len = alongX ? w : h;
        const sign = d.z1 > d.z0 ? 1 : -1;
        g.fillStyle = 'rgba(255, 212, 0, 0.55)';
        for (let k = 26; k < len - 10; k += 34) {
            const c = sign > 0 ? k : len - k;
            g.beginPath();
            if (alongX) {
                const cy = h / 2;
                g.moveTo(c + 9 * sign, cy);
                g.lineTo(c - 7 * sign, cy - 16);
                g.lineTo(c - 7 * sign, cy - 8);
                g.lineTo(c, cy);
                g.lineTo(c - 7 * sign, cy + 8);
                g.lineTo(c - 7 * sign, cy + 16);
            } else {
                const cx = w / 2;
                g.moveTo(cx, c + 9 * sign);
                g.lineTo(cx - 16, c - 7 * sign);
                g.lineTo(cx - 8, c - 7 * sign);
                g.lineTo(cx, c);
                g.lineTo(cx + 8, c - 7 * sign);
                g.lineTo(cx + 16, c - 7 * sign);
            }
            g.closePath();
            g.fill();
        }
        // the downhill end reads darker: it is the low end, near the street
        const grad = alongX
            ? g.createLinearGradient(sign > 0 ? 0 : w, 0, sign > 0 ? w : 0, 0)
            : g.createLinearGradient(0, sign > 0 ? 0 : h, 0, sign > 0 ? h : 0);
        grad.addColorStop(0, 'rgba(20, 19, 15, 0.28)');
        grad.addColorStop(1, 'rgba(255, 255, 255, 0.08)');
        g.fillStyle = grad;
        g.fillRect(0, 0, w, h);
    } else {
        // kicker: hazard stripes across the lip (z0 end, the low-y edge)
        g.save();
        g.beginPath();
        g.rect(0, 0, w, 14);
        g.clip();
        for (let x = -20; x < w + 20; x += 22) {
            g.fillStyle = (x / 22) & 1 ? INK : HAZARD;
            g.beginPath();
            g.moveTo(x, 0);
            g.lineTo(x + 22, 0);
            g.lineTo(x + 8, 14);
            g.lineTo(x - 14, 14);
            g.closePath();
            g.fill();
        }
        g.restore();
        g.fillStyle = 'rgba(255, 212, 0, 0.6)';
        for (let y = 24; y < h - 4; y += 12) g.fillRect(w / 2 - 2, y, 4, 7);
    }
    g.strokeStyle = 'rgba(20, 19, 15, 0.55)';
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, w - 3, h - 3);
    return cv;
}

export class GarageView {
    /** @param {({ slab: Container } | undefined)[]} levels per stacked level, from render/pixi.js */
    constructor(levels) {
        this.levels = levels;
        this.boxes = new Map();
        this.built = null; // the first deck of the table this was built from: the city (re)builds after the renderer starts
    }

    /** Bakes every deck, slab face and rail once the city's deck table exists (and again if it is rebuilt). */
    build() {
        const levels = this.levels;
        for (const byLevel of this.boxes.values()) for (const b of byLevel.values()) b.box.destroy({ children: true });
        /** @type {Map<string, Map<number, { box: Container, alpha: number }>>} garage id -> level -> container */
        this.boxes = new Map();
        this.built = decks[0] ?? null;
        const boxOf = (garage, level) => {
            let byLevel = this.boxes.get(garage);
            if (!byLevel) this.boxes.set(garage, (byLevel = new Map()));
            let b = byLevel.get(level);
            if (!b) {
                const host = levels[level]?.slab;
                if (!host) return null;
                const box = host.addChild(new Container());
                byLevel.set(level, (b = { box, alpha: 1 }));
            }
            return b;
        };
        for (const d of decks) {
            const b = boxOf(d.garage, d.level);
            if (!b) continue;
            const sp = new Sprite(canvasTexture(bakeDeck(d), true));
            sp.position.set(d.x0, d.y0);
            sp.scale.set(1 / RES);
            b.box.addChild(sp);
            // the slab face shows on the edges that lie on the structure's outer south / east side
            const gar = GARAGES.find((q) => q.id === d.garage);
            if (gar && d.kind === 'floor') {
                const face = (x, y, w, h) => {
                    const f = new Sprite(Texture.WHITE);
                    f.tint = 0x5e5b53;
                    f.position.set(x, y);
                    f.width = w;
                    f.height = h;
                    b.box.addChildAt(f, 0);
                };
                if (d.y1 === gar.y1) face(d.x0, d.y1, d.x1 - d.x0, FACE);
                if (d.x1 === gar.x1) face(d.x1, d.y0 + FACE, FACE, d.y1 - d.y0);
            }
        }
        // rails and parapets (barriers on a stacked level)
        const rails = new Map();
        for (const br of allBarriers) {
            if (br.level < 1 || br.kind !== 'parapet') continue;
            const cx = (br.x0 + br.x1) / 2;
            const cy = (br.y0 + br.y1) / 2;
            const gid = deckAt(cx, cy, br.level)?.garage;
            if (!gid) continue;
            const key = `${gid}|${br.level}`;
            let gr = rails.get(key);
            if (!gr) {
                const b = boxOf(gid, br.level);
                if (!b) continue;
                gr = b.box.addChild(new Graphics());
                rails.set(key, gr);
            }
            const w = br.x1 - br.x0;
            const h = br.y1 - br.y0;
            gr.rect(br.x0 + 3, br.y0 + 3, w, h).fill({ color: 0x14130f, alpha: 0.28 }); // contact shadow
            gr.rect(br.x0, br.y0, w, h).fill(0xb9b4a6);
            gr.rect(br.x0, br.y0, w, h).stroke({ width: 1.5, color: 0x14130f });
            gr.rect(br.x0 + 1, br.y0 + 1, w - 2, Math.max(1.5, Math.min(2.5, h - 2))).fill({
                color: 0xece6d2,
                alpha: 0.7
            });
        }
    }

    /** Eases every slab towards its cutaway alpha for a viewer at (x, y) on `viewerLevel`. */
    update(viewerLevel, x, y) {
        if (decks.length && this.built !== decks[0]) this.build();
        for (const g of GARAGES) {
            const byLevel = this.boxes.get(g.id);
            if (!byLevel) continue;
            const inside = x >= g.x0 - 24 && x < g.x1 + 24 && y >= g.y0 - 24 && y < g.y1 + 24;
            for (const [level, b] of byLevel) {
                const target = slabAlpha(level, viewerLevel, inside);
                if (b.alpha !== target) {
                    b.alpha += (target - b.alpha) * FADE;
                    if (Math.abs(target - b.alpha) < 0.01) b.alpha = target;
                    b.box.alpha = b.alpha;
                }
            }
        }
    }
}
