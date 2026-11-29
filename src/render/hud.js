import { Container, Sprite, Texture } from 'pixi.js';
import { drawArrowGlyph, drawChevronGlyph, drawDistancePill } from '../render.js';
import { PageCache } from './decalpages.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';

// Nav arrows, the target chevron and danger chevrons as pooled sprites of glyphs baked once (per colour, and per
// distance label for the pill). Nothing is redrawn or re-uploaded per frame; the game code only says where they go.
const glyphs = new Map(); // `${kind}|${color}` -> texture
function glyph(kind, color) {
    const key = `${kind}|${color}`;
    let t = glyphs.get(key);
    if (!t) {
        const c = makeCanvas(48, 48);
        drawRegion(c, -24, -24, 1, () => (kind === 'arrow' ? drawArrowGlyph(color) : drawChevronGlyph(color)));
        t = canvasTexture(c, true);
        glyphs.set(key, t);
    }
    return t;
}

const PILL_W = 96;
const PILL_H = 24;
const pills = new PageCache(48);
function pillTexture(label) {
    return pills.touch(label, () => {
        const c = makeCanvas(PILL_W, PILL_H);
        drawRegion(c, -PILL_W / 2, -PILL_H / 2, 1, () => drawDistancePill(0, 0, label));
        const tex = canvasTexture(c, true);
        return { tex, destroy: () => tex.destroy(true) };
    }).tex;
}

class SpritePool {
    constructor(layer) {
        this.layer = layer;
        this.items = [];
        this.n = 0;
    }
    begin() {
        this.n = 0;
    }
    next() {
        let sp = this.items[this.n];
        if (!sp) {
            sp = this.items[this.n] = new Sprite(Texture.EMPTY);
            sp.anchor.set(0.5);
            this.layer.addChild(sp);
        }
        this.n++;
        sp.visible = true;
        return sp;
    }
    end() {
        for (let i = this.n; i < this.items.length; i++) {
            if (!this.items[i].visible) break;
            this.items[i].visible = false;
        }
    }
}

export class Hud {
    constructor(parent) {
        this.layer = parent.addChild(new Container());
        this.pool = new SpritePool(this.layer);
        // handed to drawNavigationArrows / drawDangerChevrons
        this.out = {
            arrow: (cx, cy, angle, orbit, color, label, alpha = 1) => {
                const c = Math.cos(angle);
                const s = Math.sin(angle);
                if (label) this.place(pillTexture(label), cx + c * (orbit + 34), cy + s * (orbit + 34), 0, alpha);
                this.place(glyph('arrow', color), cx + c * orbit, cy + s * orbit, angle, alpha);
            },
            chevron: (x, y, color, label, alpha = 1) => {
                this.place(glyph('chevron', color), x, y, 0, alpha);
                this.place(pillTexture(label), x, y - 24, 0, alpha);
            }
        };
    }
    place(tex, x, y, rot, alpha) {
        const sp = this.pool.next();
        sp.texture = tex;
        sp.position.set(x, y);
        sp.rotation = rot;
        sp.alpha = alpha;
    }
    begin() {
        this.pool.begin();
    }
    end() {
        this.pool.end();
    }
}
