import { Particle, ParticleContainer, Rectangle, Texture } from 'pixi.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';

// Disc, square and ring frames on one small canvas, so every particle layer is one draw call of one texture source.
// Frame radii in canvas px: they turn a world radius into a scale.
export const SHAPE = { discR: 16, squareW: 8, ringR: 30 };
let frames = null;
export function particleFrames() {
    if (frames) return frames;
    const c = makeCanvas(128, 72);
    drawRegion(c, 0, 0, 1, (g) => {
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(18, 18, 16, 0, Math.PI * 2);
        g.fill();
        g.fillRect(40, 2, 8, 8);
        g.strokeStyle = '#fff';
        g.lineWidth = 6;
        g.beginPath();
        g.arc(89, 36, 30, 0, Math.PI * 2);
        g.stroke();
    });
    const source = canvasTexture(c, true).source;
    const f = (x, y, w, h) => new Texture({ source, frame: new Rectangle(x, y, w, h) });
    frames = { source, disc: f(2, 2, 32, 32), square: f(40, 2, 8, 8), ring: f(55, 2, 68, 68) };
    return frames;
}

// A fixed pool of particles added once; unused ones are hidden with alpha 0, never removed (every add or remove
// re-uploads the static data of the whole container).
export class ParticlePool {
    constructor(parent, texture, bounds) {
        this.texture = texture;
        this.container = new ParticleContainer({
            texture,
            boundsArea: new Rectangle(0, 0, bounds, bounds),
            dynamicProperties: { position: true, vertex: true, color: true }
        });
        parent.addChild(this.container);
        this.items = [];
        this.n = 0;
        this.shown = 0;
    }
    begin() {
        this.n = 0;
    }
    put(x, y, sx, sy, tint, alpha) {
        let p = this.items[this.n];
        if (!p) {
            p = this.items[this.n] = new Particle({ texture: this.texture, anchorX: 0.5, anchorY: 0.5 });
            this.container.addParticle(p);
        }
        this.n++;
        p.x = x;
        p.y = y;
        p.scaleX = sx;
        p.scaleY = sy;
        p.tint = tint;
        p.alpha = alpha;
    }
    end() {
        for (let i = this.n; i < this.shown; i++) this.items[i].alpha = 0;
        this.shown = this.n;
    }
}
