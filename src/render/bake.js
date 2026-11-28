import { Sprite, Texture } from 'pixi.js';
import { withCtx } from '../render.js';

// Helpers that run the existing Canvas 2D drawing routines onto offscreen canvases and hand the result to Pixi as
// textures. Static art is baked once; small animated things get a small canvas that is redrawn and re-uploaded.
export function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w));
    c.height = Math.max(1, Math.ceil(h));
    return c;
}

const texOf = new WeakMap();
// One Texture per canvas; nearest-neighbour unless `smooth`
export function canvasTexture(canvas, smooth = false) {
    let t = texOf.get(canvas);
    if (!t) {
        t = Texture.from(canvas);
        t.source.scaleMode = smooth ? 'linear' : 'nearest';
        texOf.set(canvas, t);
    }
    return t;
}

// Clears `canvas` and draws with world point (x0, y0) at its top-left, `scale` canvas px per world px.
// `fn(g)` receives the 2D context; the Canvas renderer's routines that use the module context are redirected too.
export function drawRegion(canvas, x0, y0, scale, fn) {
    const g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
    g.imageSmoothingEnabled = true;
    withCtx(g, () => fn(g));
}

// A pool of small re-drawn canvases shown as sprites (pickups, payphones, anything that animates in place)
export class MiniPool {
    constructor(layer, size = 160) {
        this.layer = layer;
        this.size = size;
        this.items = [];
        this.n = 0;
    }
    begin() {
        this.n = 0;
    }
    // Draw `fn` around world point (x, y); the canvas is size x size world px centred on it
    draw(x, y, fn, size = this.size) {
        let it = this.items[this.n];
        if (!it || it.canvas.width !== size) {
            if (it) it.sprite.destroy({ texture: true, textureSource: true });
            const canvas = makeCanvas(size, size);
            const sprite = new Sprite(canvasTexture(canvas, true));
            sprite.anchor.set(0.5);
            this.layer.addChild(sprite);
            it = this.items[this.n] = { canvas, sprite };
        }
        this.n++;
        drawRegion(it.canvas, x - size / 2, y - size / 2, 1, fn);
        it.sprite.texture.source.update();
        it.sprite.position.set(x, y);
        it.sprite.visible = true;
        return it.sprite;
    }
    end() {
        for (let i = this.n; i < this.items.length; i++) this.items[i].sprite.visible = false;
    }
}
