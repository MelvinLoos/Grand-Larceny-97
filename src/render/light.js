import { Color, Container, Rectangle, RenderTexture, Sprite, Texture } from 'pixi.js';
import { isOnScreen } from '../city.js';
import { bullets } from '../ecs/world.js';
import { worldClock } from '../sim/worldclock.js';
import { TILE, MAP_SIZE, T_PAVEMENT, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../config.js';
import { cars, mapGrid, view } from '../state.js';
import { skinOf } from '../vehicles.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';
import { KIND, LIGHT_CAP, LightTable } from './lighttable.js';

// Dynamic lighting (spec §6.5). A quarter-resolution lightmap is cleared to the ambient colour, every light is an
// additive sprite drawn into it, and it is multiplied over the world. Only standard blend modes are used (no
// advanced-blend-modes, no back buffer, no filters). At full day nothing is rendered at all.
export const lights = new LightTable();
const colorCache = new Map();
export const cssTint = (css) => {
    let t = colorCache.get(css);
    if (t === undefined) colorCache.set(css, (t = new Color(css).toNumber()));
    return t;
};

const HEADLIGHT = 0xfff0b0;
const LAMP = 0xffd9a0;
const TAIL = 0xff2a1a;

// Streetlights: every third pavement tile that touches a road gets a lamp on the kerb side. Derived from the map
// (which is seeded and static), so nothing is stored; built on first use.
let lampX = null;
let lampY = null;
const isRoad = (t) => t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
function buildLamps() {
    const xs = [];
    const ys = [];
    const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1]
    ];
    for (let ty = 1; ty < MAP_SIZE - 1; ty++)
        for (let tx = 1; tx < MAP_SIZE - 1; tx++) {
            if (mapGrid[ty][tx] !== T_PAVEMENT || (tx + ty) % 3 !== 0) continue;
            for (const [dx, dy] of dirs)
                if (isRoad(mapGrid[ty + dy][tx + dx])) {
                    xs.push((tx + 0.5 + dx * 0.38) * TILE);
                    ys.push((ty + 0.5 + dy * 0.38) * TILE);
                    break;
                }
        }
    lampX = Float32Array.from(xs);
    lampY = Float32Array.from(ys);
}
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(any-pointer: coarse)').matches;
const DIV = COARSE ? 6 : 4; // lightmap pixel = DIV screen px

// One canvas: a radial falloff and a cone pointing along +x from its left edge
function lightFrames() {
    const c = makeCanvas(200, 68);
    drawRegion(c, 0, 0, 1, (g) => {
        const r = g.createRadialGradient(34, 34, 0, 34, 34, 32);
        r.addColorStop(0, 'rgba(255,255,255,1)');
        r.addColorStop(0.45, 'rgba(255,255,255,0.45)');
        r.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = r;
        g.fillRect(2, 2, 64, 64);
        const k = g.createLinearGradient(70, 0, 198, 0);
        k.addColorStop(0, 'rgba(255,255,255,0.9)');
        k.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = k;
        g.beginPath();
        g.moveTo(70, 30);
        g.lineTo(198, 2);
        g.lineTo(198, 66);
        g.lineTo(70, 38);
        g.closePath();
        g.fill();
    });
    const source = canvasTexture(c, true).source;
    const f = (x, y, w, h) => new Texture({ source, frame: new Rectangle(x, y, w, h) });
    return { radial: f(2, 2, 64, 64), cone: f(70, 2, 128, 64) };
}

export class Lighting {
    // `layer`: the stage-space layer the lightmap is multiplied into; `world`: the camera container to mirror
    constructor(renderer, layer, world) {
        this.renderer = renderer;
        this.world = world;
        const f = lightFrames();
        this.frames = f;
        this.rt = RenderTexture.create({
            width: Math.ceil(view.w / DIV),
            height: Math.ceil(view.h / DIV),
            resolution: 1,
            scaleMode: 'linear'
        });
        this.root = new Container();
        this.cam = this.root.addChild(new Container());
        this.sprites = [];
        for (let i = 0; i < LIGHT_CAP; i++) {
            const sp = new Sprite(f.radial);
            sp.blendMode = 'add';
            sp.alpha = 0;
            this.cam.addChild(sp);
            this.sprites.push(sp);
        }
        this.shown = 0;
        this.map = layer.addChild(new Sprite(this.rt));
        this.map.blendMode = 'multiply';
        this.map.visible = false;
        // emissive things drawn after the multiply, so they stay bright: cores in world space (mirrors the camera) and
        // lit windows in screen space (handed to the Scene)
        this.glowWorld = layer.addChild(new Container());
        this.glowScreen = layer.addChild(new Container());
        this.glowWorld.visible = this.glowScreen.visible = false;
        this.glows = [];
        for (let i = 0; i < LIGHT_CAP; i++) {
            const sp = new Sprite(f.radial);
            sp.anchor.set(0.5);
            sp.blendMode = 'add';
            sp.alpha = 0;
            this.glowWorld.addChild(sp);
            this.glows.push(sp);
        }
        this.glowShown = 0;
    }
    resize(w, h) {
        this.rt.resize(Math.ceil(w / DIV), Math.ceil(h / DIV));
    }
    begin() {
        lights.clear();
    }
    // Cars, bullets: everything that is not tied to a building
    gather(nowSec) {
        if (!worldClock.dark) return;
        const flash = Math.floor(nowSec * 10) % 2 === 0;
        const g = worldClock.glow01;
        if (!lampX) buildLamps();
        for (let i = 0; i < lampX.length; i++)
            if (isOnScreen(lampX[i], lampY[i], 260))
                lights.add(KIND.RADIAL, lampX[i], lampY[i], 0, 200, LAMP, 0.8 * g, 6);
        for (const c of cars) {
            if (!isOnScreen(c.x, c.y, 320)) continue;
            const skin = skinOf(c);
            if (c.hp <= 0) {
                if (c.burnT > 0) {
                    const flick = 0.75 + 0.25 * Math.sin(nowSec * 17 + (c._gs || 0));
                    lights.add(KIND.RADIAL, c.x, c.y, 0, 150, 0xff7a24, flick);
                }
                continue;
            }
            if (c.driver && skin && !c.spec.isTank && !(c.sink > 0)) {
                const len = skin.dh;
                const ca = Math.cos(c.angle);
                const sa = Math.sin(c.angle);
                lights.add(KIND.CONE, c.x + ca * len * 0.48, c.y + sa * len * 0.48, c.angle, 230, HEADLIGHT, 0.95);
                lights.add(KIND.RADIAL, c.x + ca * len * 0.55, c.y + sa * len * 0.55, 0, 52, HEADLIGHT, 0.5, 4);
                // tail lights, brighter on the brake
                const bx = c.x - ca * len * 0.5;
                const by = c.y - sa * len * 0.5;
                const side = skin.dw * 0.32;
                const k = c.handbrake || c.throttle < 0 ? 1 : 0.55;
                lights.add(KIND.RADIAL, bx - sa * side, by + ca * side, 0, 30, TAIL, 0.6 * k, 2.2);
                lights.add(KIND.RADIAL, bx + sa * side, by - ca * side, 0, 30, TAIL, 0.6 * k, 2.2);
            }
            if (skin?.lights && (c.sirenOn || c.lightsOnly)) {
                const cols = skin.lights[0].c;
                lights.add(KIND.RADIAL, c.x, c.y, 0, 170, cssTint(flash ? cols[0] : cols[1]), 0.85, 9);
            }
        }
        for (const b of bullets) {
            if (!isOnScreen(b.x, b.y, 120)) continue;
            if (b.explosive) lights.add(KIND.RADIAL, b.x, b.y, 0, 90, 0xff5a2a, 0.9);
            else lights.add(KIND.RADIAL, b.x, b.y, 0, 34, 0xffe9a0, 0.7);
        }
    }
    // Draws the lightmap into its texture and shows it; hides it (and skips the pass) in daylight
    render() {
        const dark = worldClock.dark;
        this.map.visible = this.glowWorld.visible = this.glowScreen.visible = dark;
        if (!dark) return;
        const w = this.world;
        this.cam.position.set(w.x / DIV, w.y / DIV);
        this.cam.scale.set(w.scale.x / DIV);
        this.cam.pivot.copyFrom(w.pivot);
        const n = lights.count;
        const f = this.frames;
        for (let i = 0; i < n; i++) {
            const sp = this.sprites[i];
            const cone = lights.kind[i] === KIND.CONE;
            sp.texture = cone ? f.cone : f.radial;
            sp.anchor.set(cone ? 0 : 0.5, 0.5);
            sp.position.set(lights.x[i], lights.y[i]);
            sp.rotation = lights.angle[i];
            // a radial frame is 64 px across, a cone frame 128 long: both reach `radius` world px
            const r = lights.radius[i];
            if (cone) sp.scale.set(r / 128, (r * 0.7) / 64);
            else sp.scale.set((r * 2) / 64);
            sp.tint = lights.tint[i];
            sp.alpha = lights.intensity[i];
        }
        for (let i = n; i < this.shown; i++) this.sprites[i].alpha = 0;
        this.shown = n;
        // emissive cores
        const gw = this.glowWorld;
        gw.position.copyFrom(w.position);
        gw.scale.copyFrom(w.scale);
        gw.pivot.copyFrom(w.pivot);
        let m = 0;
        for (let i = 0; i < n; i++) {
            const core = lights.core[i];
            if (core <= 0) continue;
            const sp = this.glows[m++];
            sp.position.set(lights.x[i], lights.y[i]);
            sp.scale.set((core * 2.6) / 64);
            sp.tint = lights.tint[i];
            sp.alpha = Math.min(1, lights.intensity[i] + 0.25);
        }
        for (let i = m; i < this.glowShown; i++) this.glows[i].alpha = 0;
        this.glowShown = m;
        const a = worldClock.ambient;
        this.renderer.render({ container: this.root, target: this.rt, clear: true, clearColor: [a.r, a.g, a.b, 1] });
        this.map.setSize(view.w, view.h);
    }
}
