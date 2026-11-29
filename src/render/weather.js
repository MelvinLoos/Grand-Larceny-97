import { Sprite, TilingSprite } from 'pixi.js';
import { MAP_SIZE, TILE } from '../config.js';
import { puddleAt, puddleSpot } from '../sim/spray.js';
import { weather } from '../sim/weather.js';
import { camera, view } from '../state.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';
import { lights } from './light.js';
import { KIND } from './lighttable.js';
import { ParticlePool, SHAPE, particleFrames } from './particlepool.js';

// Rain and wet asphalt (spec §6.5). Everything stays pixel-art: nearest-neighbour streak textures, hard stepped
// reflection blobs, ring splashes, and no filters.
//  - rain: two screen-space TilingSprites of 1 px streaks, tinted by the ambient so rain darkens at night
//  - wet ground: the ground layer is tinted darker (a plain container tint, free)
//  - reflections: each strong light gets a vertical stepped streak under it, additive, below cars and buildings
//  - splashes: a fixed ring-particle pool at random points of the view
const REFLECT_CAP = 160;
const SPLASH_CAP = 64;
const SPLASH_LIFE = 0.4;
const PUDDLE_CAP = 64;
const lerp = (a, b, t) => a + (b - a) * t;

// A soft standing-water blob: three variants, so a gutter never looks tiled
function puddleTexture(seed) {
    const c = makeCanvas(44, 44);
    drawRegion(c, 0, 0, 1, (g) => {
        g.fillStyle = 'rgba(170, 214, 236, 0.5)';
        g.beginPath();
        g.ellipse(22, 22, 17 - (seed % 3), 12 + (seed % 2), 0.2 + seed * 0.3, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(236, 246, 255, 0.45)';
        g.beginPath();
        g.ellipse(17, 18, 6, 3, 0.3, 0, Math.PI * 2);
        g.fill();
    });
    return canvasTexture(c, true);
}

function streakTexture(seed) {
    const c = makeCanvas(128, 128);
    drawRegion(c, 0, 0, 1, (g) => {
        g.strokeStyle = 'rgba(205, 220, 255, 0.75)';
        g.lineWidth = 1;
        let s = seed;
        const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
        for (let i = 0; i < 18; i++) {
            const x = rnd() * 128;
            const y = rnd() * 128;
            const len = 6 + rnd() * 6;
            // drawn at the wrapped offsets too, so the tile is seamless
            for (const ox of [-128, 0, 128])
                for (const oy of [-128, 0, 128]) {
                    g.beginPath();
                    g.moveTo(x + ox, y + oy);
                    g.lineTo(x + ox - len * 0.2, y + oy + len);
                    g.stroke();
                }
        }
    });
    return canvasTexture(c, false);
}

// A stepped, hard-edged vertical blob (3 bands) so reflections read as pixel art
function reflectionTexture() {
    const c = makeCanvas(16, 48);
    drawRegion(c, 0, 0, 1, (g) => {
        g.fillStyle = '#fff';
        for (const [hw, y0, y1, a] of [
            [8, 12, 40, 0.22],
            [5, 6, 44, 0.45],
            [2, 2, 46, 0.9]
        ]) {
            g.globalAlpha = a;
            g.fillRect(8 - hw, y0, hw * 2, y1 - y0);
        }
    });
    return canvasTexture(c, false);
}

export class Weather {
    constructor(layers) {
        this.layers = layers;
        this.rain = [streakTexture(7), streakTexture(91)].map((t, i) => {
            const sp = new TilingSprite({ texture: t, width: view.w, height: view.h });
            sp.visible = false;
            sp.layerIndex = i;
            layers.weather.addChild(sp);
            return sp;
        });
        this.tex = reflectionTexture();
        this.reflect = [];
        for (let i = 0; i < REFLECT_CAP; i++) {
            const sp = new Sprite(this.tex);
            sp.anchor.set(0.5);
            sp.blendMode = 'add';
            sp.alpha = 0;
            layers.wet.addChild(sp);
            this.reflect.push(sp);
        }
        this.shown = 0;
        this.splashes = new ParticlePool(layers.wet, particleFrames().ring, MAP_SIZE * TILE);
        // gutter puddles: a fixed pool of baked blobs, placed from the deterministic tile hash
        this.puddleTex = [puddleTexture(1), puddleTexture(2), puddleTexture(3)];
        this.puddles = [];
        for (let i = 0; i < PUDDLE_CAP; i++) {
            const sp = new Sprite(this.puddleTex[i % 3]);
            sp.anchor.set(0.5);
            sp.alpha = 0;
            layers.wet.addChild(sp);
            this.puddles.push(sp);
        }
        this.puddleN = 0;
        this.spot = { x: 0, y: 0, r: 0 };
        this.sx = new Float32Array(SPLASH_CAP);
        this.sy = new Float32Array(SPLASH_CAP);
        this.age = new Float32Array(SPLASH_CAP).fill(SPLASH_LIFE);
        this.spawnAcc = 0;
        this.alive = 0;
        this.seed = 12345;
        this.groundTint = 0xffffff;
        this.last = 0;
    }
    rnd() {
        return (this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    }
    update(nowSec, ambient) {
        const dt = Math.min(0.1, Math.max(0, nowSec - this.last));
        this.last = nowSec;
        const r = weather.rain01;
        const wet = weather.wet01;
        const z = camera.zoom;

        // rain streaks, tinted by the ambient light
        const tint =
            (Math.round(lerp(120, 255, ambient.r)) << 16) |
            (Math.round(lerp(130, 255, ambient.g)) << 8) |
            Math.round(lerp(150, 255, ambient.b));
        for (const sp of this.rain) {
            const on = r > 0.02;
            sp.visible = on;
            if (!on) continue;
            const far = sp.layerIndex === 1;
            if (sp.width !== view.w || sp.height !== view.h) {
                sp.width = view.w;
                sp.height = view.h;
            }
            sp.alpha = (far ? 0.28 : 0.42) * r;
            sp.tint = tint;
            const par = far ? 0.6 : 1;
            sp.tilePosition.set(
                -camera.x * z * par - nowSec * (far ? 90 : 140),
                -camera.y * z * par + nowSec * (far ? 620 : 900)
            );
        }

        // wet ground: darker and cooler
        const gt = this.tintFor(wet);
        if (gt !== this.groundTint) {
            this.groundTint = gt;
            this.layers.ground.tint = gt;
        }

        // curbside puddles: only once the road is properly soaked, and only on the tiles that hash to a gutter
        let pn = 0;
        if (wet > 0.45) {
            const fade = Math.min(1, (wet - 0.45) / 0.35) * 0.55;
            const hw = view.w / 2 / z;
            const hh = view.h / 2 / z;
            const tx0 = Math.max(0, Math.floor((camera.x - hw) / TILE));
            const tx1 = Math.min(MAP_SIZE - 1, Math.floor((camera.x + hw) / TILE));
            const ty0 = Math.max(0, Math.floor((camera.y - hh) / TILE));
            const ty1 = Math.min(MAP_SIZE - 1, Math.floor((camera.y + hh) / TILE));
            for (let ty = ty0; ty <= ty1 && pn < PUDDLE_CAP; ty++)
                for (let tx = tx0; tx <= tx1 && pn < PUDDLE_CAP; tx++) {
                    if (!puddleAt(tx, ty)) continue;
                    puddleSpot(tx, ty, this.spot);
                    const sp = this.puddles[pn++];
                    sp.position.set(this.spot.x, this.spot.y);
                    sp.width = sp.height = this.spot.r * 2;
                    sp.alpha = fade;
                }
        }
        for (let i = pn; i < this.puddleN; i++) this.puddles[i].alpha = 0;
        this.puddleN = pn;

        // reflections under the strong lights (the table is empty in clear daylight)
        let n = 0;
        if (wet > 0.05) {
            for (let i = 0; i < lights.count && n < REFLECT_CAP; i++) {
                if (lights.kind[i] !== KIND.RADIAL || lights.intensity[i] < 0.3 || lights.radius[i] < 28) continue;
                const rad = lights.radius[i];
                const w = Math.min(14, Math.max(4, rad * 0.07));
                const h = Math.min(46, Math.max(14, rad * 0.22));
                const sp = this.reflect[n++];
                sp.position.set(lights.x[i], lights.y[i] + h * 0.45);
                sp.scale.set(w / 16, h / 48);
                sp.tint = lights.tint[i];
                sp.alpha = Math.min(1, wet * lights.intensity[i] * 0.6);
            }
        }
        for (let i = n; i < this.shown; i++) this.reflect[i].alpha = 0;
        this.shown = n;

        // splashes
        const sp = this.splashes;
        sp.begin();
        if (r > 0.05 || this.alive > 0) {
            let alive = 0;
            this.spawnAcc += r * 45 * dt;
            for (let i = 0; i < SPLASH_CAP; i++) {
                if (this.age[i] >= SPLASH_LIFE) {
                    if (this.spawnAcc >= 1) {
                        this.spawnAcc -= 1;
                        this.sx[i] = camera.x + (this.rnd() - 0.5) * (view.w / z);
                        this.sy[i] = camera.y + (this.rnd() - 0.5) * (view.h / z);
                        this.age[i] = 0;
                    } else continue;
                }
                this.age[i] += dt;
                alive++;
                const f = this.age[i] / SPLASH_LIFE;
                const k = lerp(1.5, 7, f) / SHAPE.ringR;
                sp.put(this.sx[i], this.sy[i], k, k * 0.7, 0xcfd8e6, (1 - f) * 0.5 * Math.min(1, wet + 0.3));
            }
            this.alive = alive;
            this.spawnAcc = Math.min(this.spawnAcc, 2);
        }
        sp.end();
    }
    tintFor(wet) {
        const k = wet * 0.6;
        const c = (a, b) => Math.round(lerp(a, b, k));
        return (c(255, 140) << 16) | (c(255, 150) << 8) | c(255, 172);
    }
}
