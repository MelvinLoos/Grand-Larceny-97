import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { seen } from './views.js';
import { cars } from '../state.js';
import { bodyOf, doorFor, skinOf } from '../vehicles.js';
import { towCable } from '../sim/tow.js';
import { carGrime, drawCarBomb } from '../render.js';
import { tealOf } from '../render-river.js';
import { INK } from '../palette.js';
import { worldClock } from '../sim/worldclock.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';

// Vehicles as small scene graphs: shadow, headlight beam, body, siren bars, grime and dents, bomb, door flap, turret.
// Everything is sprites of art the Canvas renderer already bakes; the only per-frame work is moving them.
const beamTex = new Map(); // `${l}x${w}` -> texture
function beamTexture(l, w) {
    const key = `${l}x${w}`;
    let t = beamTex.get(key);
    if (!t) {
        const len = 85;
        const c = makeCanvas(len + 4, w * 1.8);
        drawRegion(c, l * 0.48 - 1, -w * 0.9, 1, (g) => {
            const grad = g.createLinearGradient(l * 0.5, 0, l * 0.5 + len, 0);
            grad.addColorStop(0, 'rgba(254, 240, 138, 0.28)');
            grad.addColorStop(1, 'rgba(254, 240, 138, 0)');
            g.fillStyle = grad;
            g.beginPath();
            g.moveTo(l * 0.48, -w * 0.35);
            g.lineTo(l * 0.5 + len, -w * 0.9);
            g.lineTo(l * 0.5 + len, w * 0.9);
            g.lineTo(l * 0.48, w * 0.35);
            g.closePath();
            g.fill();
        });
        t = canvasTexture(c, true);
        beamTex.set(key, t);
    }
    return t;
}

// Siren bar overlay for one skin and one flash phase: the same rects the Canvas path fills, in the body frame
const lightTex = new WeakMap();
function lightsTexture(skin, flash) {
    let m = lightTex.get(skin);
    if (!m) lightTex.set(skin, (m = {}));
    if (!m[flash]) {
        const c = makeCanvas(skin.dw + 8, skin.dh + 8);
        const g = c.getContext('2d');
        g.translate(c.width / 2, c.height / 2);
        const k = skin.k;
        for (const { x0, x1, y, h, c: cols } of skin.lights) {
            const mid = (x0 + x1) / 2;
            for (const [a, b, left] of [
                [x0, mid, true],
                [mid, x1, false]
            ]) {
                g.fillStyle = flash === left ? cols[0] : cols[1];
                g.fillRect((a - skin.rw / 2) * k, (y - skin.rh / 2) * k, (b - a) * k, h * k);
                g.globalAlpha = 0.3;
                g.fillRect((a - skin.rw / 2) * k - 2, (y - skin.rh / 2) * k - 2, (b - a) * k + 4, h * k + 4);
                g.globalAlpha = 1;
            }
        }
        m[flash] = canvasTexture(c);
    }
    return m[flash];
}

const fromCanvas = (cv) => canvasTexture(cv);
const centred = (tex) => {
    const s = new Sprite(tex);
    s.anchor.set(0.5);
    return s;
};

class CarView {
    constructor(bodyLayer, shadowLayer) {
        this.root = new Container();
        this.beam = centred(Texture.EMPTY);
        this.beam.anchor.set(0, 0.5);
        this.body = centred(Texture.EMPTY);
        this.body.rotation = Math.PI / 2;
        this.teal = centred(Texture.EMPTY);
        this.teal.rotation = Math.PI / 2;
        this.lights = centred(Texture.EMPTY);
        this.lights.rotation = Math.PI / 2;
        this.top = centred(Texture.EMPTY);
        this.dents = new Graphics();
        this.chain = new Graphics(); // tow bar: hitch to the hooked car's leading end
        this.chainOn = false;
        this.dentCount = -1;
        this.bomb = centred(Texture.EMPTY);
        this.bombCanvas = null;
        this.flap = new Sprite(Texture.EMPTY);
        this.flap.anchor.set(0, 0.5);
        this.turret = new Sprite(Texture.EMPTY);
        this.root.addChild(
            this.beam,
            this.body,
            this.teal,
            this.lights,
            this.top,
            this.dents,
            this.chain,
            this.bomb,
            this.flap,
            this.turret
        );
        this.shadow = centred(Texture.EMPTY);
        this.turretShadow = new Sprite(Texture.EMPTY);
        this.bodyLayer = bodyLayer;
        this.shadowLayer = shadowLayer;
        shadowLayer.addChild(this.shadow, this.turretShadow);
        bodyLayer.addChild(this.root);
    }
    hide() {
        this.root.visible = this.shadow.visible = this.turretShadow.visible = false;
    }
    update(c, skin, nowSec, airLayer, upper = null, riders = null) {
        const l = skin.dh;
        const w = skin.dw;
        const z = Math.max(0, c.z);
        const sink = c.sink || 0;
        // a car parked or driving on a stacked floor draws (with its shadow) over everything on the ground plane
        const up = (!c.airborne && c.level > 0 && upper?.[c.level]) || null; // that floor's { shadows, bodies }
        // a car riding the river barge draws just above the hull, so a fixed overpass can cover it (render/riverfx.js)
        const ride = !c.airborne && !up && c.onBarge && riders ? riders : null;
        const target = c.airborne ? airLayer : up ? up.bodies : ride ? ride.bodies : this.bodyLayer;
        if (this.root.parent !== target) target.addChild(this.root);
        const shadowParent = up ? up.shadows : ride ? ride.shadows : this.shadowLayer;
        if (this.shadow.parent !== shadowParent) shadowParent.addChild(this.shadow, this.turretShadow);
        this.root.visible = true;
        this.root.position.set(c.x, c.y);
        this.root.rotation = c.angle;
        const loom = 1 + Math.min(0.32, z / 120);
        const k = loom * (1 - 0.25 * Math.min(1, sink));
        this.root.scale.set(k);
        this.root.alpha = sink > 0 ? 1 - 0.45 * Math.min(1, sink) : 1;

        this.body.texture = fromCanvas(bodyOf(c, skin));
        this.body.width = w;
        this.body.height = l;

        // headlights
        const beams = c.driver && !c.headlightsOff && c.hp > 0 && !c.spec.isTank && !(sink > 0);
        this.beam.visible = beams && worldClock.day01 > 0.02;
        this.beam.alpha = worldClock.day01; // at night the lightmap cone takes over
        if (beams) {
            this.beam.texture = beamTexture(l, w);
            this.beam.position.set(l * 0.48 - 1, 0);
        }

        // river tint when going under
        this.teal.visible = sink > 0;
        if (sink > 0) {
            this.teal.texture = fromCanvas(tealOf(skin));
            this.teal.width = w;
            this.teal.height = l;
            this.teal.alpha = Math.min(0.78, sink * 0.95);
        }

        // sirens
        const siren = skin.lights && c.hp > 0 && (c.sirenOn || c.lightsOnly);
        this.lights.visible = !!siren;
        if (siren) {
            this.lights.texture = lightsTexture(skin, Math.floor(nowSec * 10) % 2 === 0);
            this.lights.width = w + 8;
            this.lights.height = l + 8;
        }

        // grime and dents
        const gm = carGrime(c);
        this.top.texture = fromCanvas(gm);
        this.top.width = l;
        this.top.height = w;
        const dents = Math.min(7, Math.floor((1 - Math.max(0, c.hp) / c.maxHp) * 8));
        if (dents !== this.dentCount || this.dentSeed !== c._gs) {
            this.dentCount = dents;
            this.dentSeed = c._gs;
            const g = this.dents;
            g.clear();
            for (let i = 0; i < dents; i++) {
                const h = (c._gs * (i + 3) * 2654435761) >>> 0;
                const dx = ((h & 255) / 255 - 0.5) * l * 0.8;
                const dy = (((h >> 8) & 255) / 255 - 0.5) * w * 0.8;
                const dr = 3 + ((h >> 16) & 3);
                g.ellipse(dx, dy, dr * 1.4, dr).fill({ color: INK, alpha: 0.28 });
                g.moveTo(dx - dr, dy + dr * 0.3)
                    .lineTo(dx, dy - dr * 0.2)
                    .lineTo(dx + dr, dy + dr * 0.4)
                    .stroke({ width: 1, color: INK });
            }
        }

        // tow cable, in the truck's own frame: hitch to the hooked bumper; it hangs and darkens while slack
        const cable = c.towing ? towCable(c) : null;
        if (cable || this.chainOn) {
            this.chain.clear();
            this.chainOn = !!cable;
            if (cable) {
                const ca = Math.cos(-c.angle);
                const sa = Math.sin(-c.angle);
                const loc = (wx, wy) => ({
                    x: (wx - c.x) * ca - (wy - c.y) * sa,
                    y: (wx - c.x) * sa + (wy - c.y) * ca
                });
                const h = loc(cable.hx, cable.hy);
                const a = loc(cable.ax, cable.ay);
                if (cable.slack) {
                    // the spare cable droops to one side
                    const sag = Math.min(8, Math.sqrt(Math.max(0, cable.len ** 2 - cable.dist ** 2)) / 2);
                    this.chain
                        .moveTo(h.x, h.y)
                        .quadraticCurveTo((h.x + a.x) / 2, (h.y + a.y) / 2 + sag, a.x, a.y)
                        .stroke({ width: 2, color: '#4a4a46', alpha: 0.85 });
                } else {
                    this.chain.moveTo(h.x, h.y).lineTo(a.x, a.y).stroke({ width: 2, color: INK });
                }
                this.chain.circle(a.x, a.y, 2).fill({ color: INK }); // the hook
            }
        }

        // armed or fitted bomb: a small canvas redrawn while it blinks
        this.bomb.visible = !!c.hasBomb && c.hp > 0;
        if (this.bomb.visible) {
            if (!this.bombCanvas) {
                this.bombCanvas = makeCanvas(48, 48);
                this.bomb.texture = canvasTexture(this.bombCanvas, true);
            }
            drawRegion(this.bombCanvas, -24, -24, 1, () => drawCarBomb(c, nowSec, l));
            this.bomb.texture.source.update();
            this.bomb.x = 0;
            this.bomb.width = this.bomb.height = 48;
        }

        // driver's door flap while jacking / entering / exiting
        this.flap.visible = c.doorT > 0 && !c.spec.isTank && !c.spec.bike;
        if (this.flap.visible) {
            this.flap.texture = fromCanvas(doorFor(skin.def.door || c.color));
            this.flap.position.set(l * 0.12, -w / 2);
            this.flap.rotation = Math.sin(Math.PI * (1 - c.doorT / 0.5)) * 1.1;
        }

        // tank turret
        const t = skin.turret;
        this.turret.visible = !!t;
        if (t) {
            this.turret.texture = fromCanvas(c.hp > 0 ? t.plain : t.wreck);
            this.turret.anchor.set(t.ox / w, t.oy / l);
            this.turret.width = w;
            this.turret.height = l;
            this.turret.position.set(t.ring, 0);
            this.turret.rotation = c.turretAngle - c.angle + Math.PI / 2;
        }

        // shadow: sun in the north-west, so it falls south-east and shrinks with height
        const showShadow = c.sink <= 0.7;
        this.shadow.visible = showShadow;
        this.turretShadow.visible = showShadow && !!t;
        if (showShadow) {
            const zs = up ? 0 : z; // on a deck the shadow falls on the deck, not on the street far below
            const off = 6 + zs * 0.6;
            const ks = 1 - Math.min(0.18, zs / 300);
            this.shadow.texture = fromCanvas(skin.shadow);
            this.shadow.position.set(c.x + off, c.y + off);
            this.shadow.rotation = c.angle + Math.PI / 2;
            this.shadow.width = skin.dw * ks;
            this.shadow.height = skin.dh * ks;
            this.shadow.alpha = Math.max(0.4, 1 - zs / 190) * (1 - sink);
            if (t) {
                this.turretShadow.texture = fromCanvas(t.shadow);
                this.turretShadow.anchor.set(t.ox / skin.dw, t.oy / skin.dh);
                this.turretShadow.width = skin.dw;
                this.turretShadow.height = skin.dh;
                this.turretShadow.position.set(
                    c.x + off + Math.cos(c.angle) * t.ring,
                    c.y + off + Math.sin(c.angle) * t.ring
                );
                this.turretShadow.rotation = c.turretAngle + Math.PI / 2;
                this.turretShadow.alpha = 1 - sink;
            }
        }
    }
}

export class CarLayer {
    // upper: per stacked level, { shadows, bodies } containers on the 'upper' layer for cars on that floor (null = all on street)
    constructor(bodyLayer, shadowLayer, airLayer, fallback, upper = null, riders = null) {
        this.bodyLayer = bodyLayer;
        this.shadowLayer = shadowLayer;
        this.airLayer = airLayer;
        this.upper = upper;
        this.riders = riders; // { shadows, bodies } containers for cars on the barge
        this.views = [];
        this.fallback = fallback; // Graphics for cars with no sprite art
        this.fallbackUsed = false;
    }
    update(nowSec) {
        let n = 0;
        if (this.fallbackUsed) this.fallback.clear();
        this.fallbackUsed = false;
        for (const c of cars) {
            if (c.ghost || !seen(c.x, c.y, 200)) continue; // a ghosted traffic car is out of the scene (cutscene)
            const skin = skinOf(c);
            if (!skin) {
                this.fallbackUsed = true;
                this.fallback
                    .rect(c.x - c.spec.w / 2, c.y - 10, c.spec.w, 20)
                    .fill(c.color)
                    .stroke({ width: 2, color: INK });
                continue;
            }
            let v = this.views[n];
            if (!v) v = this.views[n] = new CarView(this.bodyLayer, this.shadowLayer);
            n++;
            v.update(c, skin, nowSec, this.airLayer, this.upper, this.riders);
        }
        for (let i = n; i < this.views.length; i++) this.views[i].hide();
    }
}
