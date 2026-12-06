import { Color, Container, Rectangle, RenderTexture, Sprite, Texture } from 'pixi.js';
import { isOnScreen } from '../city.js';
import { bullets } from '../ecs/world.js';
import { BLAST_CAP, blasts } from '../sim/blasts.js';
import { worldClock } from '../sim/worldclock.js';
import { cars, firePools, player, view } from '../state.js';
import { BRIDGES, barge } from '../sim/barge.js';
import { skinOf } from '../vehicles.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';
import { getLamps } from '../world/lamps.js';
import { KIND, LIGHT_CAP, LightTable } from './lighttable.js';
import { getSignals, isBeaconLit, lampColor, signalState, stateForDir } from '../world/signals.js';
import { MARK_GLOW, markCentre, markFrame, markable } from '../world/markings.js';
import { LANDMARKS } from '../city.js';
import { GARAGES } from '../world/garages.js';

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

// One canvas: a radial falloff and a cone pointing along +x from its left edge
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(any-pointer: coarse)').matches;
const DIV = COARSE ? 6 : 4; // lightmap pixel = DIV screen px

let frameCache = null;
export function lightFrames() {
    if (frameCache) return frameCache;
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
    return (frameCache = { radial: f(2, 2, 64, 64), cone: f(70, 2, 128, 64) });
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
        // emissive things drawn after the multiply, so they stay bright: cores in world space (mirrors the camera), and
        // screen-space lit windows and lamp heads, which are first rendered in painter's order into their own target
        // (the Scene fills glowRoot) so nearer buildings hide them, then added over the lit scene
        this.glowWorld = layer.addChild(new Container());
        this.glowWorld.visible = false;
        this.glowRoot = new Container();
        this.glowRoot.sortableChildren = true;
        this.glowRT = RenderTexture.create({ width: view.w, height: view.h, resolution: view.dpr });
        this.glowMap = layer.addChild(new Sprite(this.glowRT));
        this.glowMap.blendMode = 'add';
        this.glowMap.visible = false;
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
        if (this.glowRT.source.resolution === view.dpr) {
            this.glowRT.resize(w, h);
            return;
        }
        // A resolution change (Cast / TV drop the DPR cap, a HiDPI display attaches) cannot be resized in place: the target
        // keeps drawing with its old projection, so every lit window and lamp head lands offset and the pools wash out.
        const old = this.glowRT;
        this.glowRT = RenderTexture.create({ width: w, height: h, resolution: view.dpr });
        this.glowMap.texture = this.glowRT;
        old.destroy(true);
    }
    begin() {
        lights.clear();
    }
    // Cars, bullets: everything that is not tied to a building
    gather(nowSec) {
        if (!worldClock.dark) return;
        // explosion flash: a big warm light that dies in 0.15 s
        for (let i = 0; i < BLAST_CAP; i++) {
            const age = blasts.age(i);
            if (age >= 0 && age < 0.15)
                lights.add(
                    KIND.RADIAL,
                    blasts.x[i],
                    blasts.y[i],
                    0,
                    blasts.radius[i] * 2.6,
                    0xffc070,
                    (1 - age / 0.15) * 0.95
                );
        }
        const flash = Math.floor(nowSec * 10) % 2 === 0;
        const g = worldClock.glow01;
        const lamps = getLamps();
        for (let i = 0; i < lamps.count; i++)
            if (!lamps.broken[i] && isOnScreen(lamps.x[i], lamps.y[i], 260))
                lights.add(KIND.RADIAL, lamps.x[i], lamps.y[i], 0, 200, LAMP, 0.8 * g);
        // PR 22.5: one tight pool per lens (coloured by the leg that lens faces) plus a soft wash over the approach's
        // road paint, so the glyph stays readable at night. Caution blinks through the same isBeaconLit() the scene
        // fill and the paint use, so lens, paint and glow can never disagree.
        for (const sig of getSignals()) {
            if (!isOnScreen(sig.cx, sig.cy, 260)) continue;
            const st = signalState(sig.tx, sig.ty);
            for (const b of sig.beacons) {
                if (b.handle.broken) continue; // a smashed lens must not glow
                const lamp = stateForDir(st, b.dir);
                if (!isBeaconLit(lamp, nowSec)) continue;
                if (!isOnScreen(b.x, b.y, 140)) continue;
                lights.add(KIND.RADIAL, b.x, b.y, 0, 70, lampColor(lamp), 0.2 * g, 3.4);
            }
            for (let dir = 0; dir < 4; dir++) {
                if (!(sig.dirs & (1 << dir))) continue;
                if (!markable(sig.tx, sig.ty, dir)) continue; // only paint that actually exists gets a wash
                const lamp = stateForDir(st, dir);
                if (!isBeaconLit(lamp, nowSec)) continue;
                const c = markCentre(markFrame(sig.tx, sig.ty, dir));
                if (!isOnScreen(c.x, c.y, 120)) continue;
                // a tight, dim inlay wash: readable after dark without flooding the tarmac like a floodlight
                lights.add(KIND.RADIAL, c.x, c.y, 0, 90, MARK_GLOW[lamp], 0.085 * g);
            }
        }
        for (const lot of LANDMARKS.parkingLots)
            for (const l of lot.lights)
                if (isOnScreen(l.x, l.y, 260)) lights.add(KIND.RADIAL, l.x, l.y, 0, 150, 0xffb066, 0.5 * g);
        // garage deck lamps (world/garages.js): the same warm pools as the surface lots
        for (const gar of GARAGES)
            for (const l of gar.lamps)
                if (isOnScreen(l.x, l.y, 260)) lights.add(KIND.RADIAL, l.x, l.y, 0, 130, 0xffb066, 0.4 * g);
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
                // the player can kill the headlamps (L / hold HORN): no cones, no front glow
                const cut = c === player.inCar && c.headlightsOff;
                if (!cut) {
                    // two headlamps side by side
                    const fx = c.x + ca * len * 0.5;
                    const fy = c.y + sa * len * 0.5;
                    const hs = skin.dw * 0.3;
                    for (const sgn of (c.spec.lamps ?? 2) === 1 ? [0] : [-1, 1]) {
                        const lx = fx - sa * hs * sgn;
                        const ly = fy + ca * hs * sgn;
                        lights.add(KIND.CONE, lx, ly, c.angle, 230, HEADLIGHT, 0.8, 0, 0.36);
                        lights.add(KIND.RADIAL, lx, ly, 0, 34, HEADLIGHT, 0.5, 3.2);
                    }
                }
                // tail lights, brighter on the brake (dim to a red smoulder when the lights are cut)
                const bx = c.x - ca * len * 0.5;
                const by = c.y - sa * len * 0.5;
                const side = skin.dw * 0.32;
                const k = c.handbrake || c.throttle < 0 || c.brakeLights ? 1 : cut ? 0.18 : 0.55;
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
            else if (b.flame) lights.add(KIND.RADIAL, b.x, b.y, 0, 30, 0xff8a2a, 0.55);
            else lights.add(KIND.RADIAL, b.x, b.y, 0, 34, 0xffe9a0, 0.7);
        }
        // burning ground: a warm flickering pool of light that the NBFD can be called out for
        for (const f of firePools) {
            if (!isOnScreen(f.x, f.y, f.r * 4)) continue;
            const flick = 0.62 + 0.18 * Math.sin(nowSec * 9 + f.seq);
            lights.add(KIND.RADIAL, f.x, f.y, 0, f.r * 2.4, 0xff7a2a, flick);
        }
        // the barge: port red / starboard green, breathing together over the water
        if (isOnScreen(barge.x, barge.y, 460)) {
            const k = 0.5 + 0.5 * Math.sin(nowSec * 2.2);
            lights.add(KIND.RADIAL, barge.x - 26, barge.y, 0, 40, 0xff3a2a, 0.6 * k, 2.4);
            lights.add(KIND.RADIAL, barge.x + 26, barge.y, 0, 40, 0x36e07a, 0.6 * k, 2.4);
        }
        // amber warning beacons on whichever bascule is working (only one can be, by design)
        if (flash)
            for (const b of BRIDGES) {
                if (b.phase === 0 || !isOnScreen(b.x, b.y, 520)) continue;
                lights.add(KIND.RADIAL, b.x - 216, b.y - 72, 0, 110, 0xffb000, 0.85);
                lights.add(KIND.RADIAL, b.x + 216, b.y + 72, 0, 110, 0xffb000, 0.85);
            }
    }
    // Draws the lightmap into its texture and shows it; hides it (and skips the pass) in daylight
    render() {
        const dark = worldClock.dark;
        this.map.visible = this.glowWorld.visible = dark;
        const night = worldClock.glow01 > 0.02;
        this.glowMap.visible = night;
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
            if (cone) sp.scale.set(r / 128, (r * lights.spread[i]) / 64);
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
        if (night) {
            this.renderer.render({
                container: this.glowRoot,
                target: this.glowRT,
                clear: true,
                clearColor: [0, 0, 0, 1]
            });
            this.glowMap.alpha = worldClock.glow01;
            this.glowMap.setSize(view.w, view.h);
        }
    }
}
