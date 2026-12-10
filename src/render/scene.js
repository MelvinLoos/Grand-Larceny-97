import { Container, Graphics, MeshSimple, Sprite, Texture } from 'pixi.js';
import { TILE, T_BAY, T_BLDG, MAP_SIZE } from '../config.js';
import { bayByTile } from '../city.js';
import { drawBayFront, drawRoofTop } from '../render.js';
import { bldgMeta, camera, foliageGrid, game, mapGrid, view } from '../state.js';
import { HAZARD, INK } from '../palette.js';
import { litFraction, worldClock } from '../sim/worldclock.js';
import { PageCache } from './decalpages.js';
import { tileDirty } from '../world/grid.js';
import { cssTint, lightFrames, lights } from './light.js';
import { getLamps } from '../world/lamps.js';
import { particleFrames } from './particlepool.js';
import { KIND } from './lighttable.js';
import { AXIS_EW, getSignals, isBeaconLit, LAMP, lampColor, signalState, stateForDir } from '../world/signals.js';
import { DIR_VECS } from '../world/lanes.js';
import {
    MARK_ALPHA,
    MARK_CORE,
    MARK_INK,
    MARK_PAINT,
    MARK_SHEEN,
    MARK_SIZE,
    markable,
    markBar,
    markCross,
    markShape
} from '../world/markings.js';
import { simClock } from '../sim/clock.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';

// The screen-space layer: building shadows, then buildings and tree canopies in one far-to-near painter's order,
// all leaning away from the vanishing point. Walls are textured quads (windows baked into the texture), roofs are
// sprites of a per-building baked roof plate, canopies are sprites with a rope-thin trunk.
const wallTex = new Map();
function wallTexture(wall, win, winAlpha) {
    const key = `${wall}|${win}|${winAlpha}`;
    let t = wallTex.get(key);
    if (!t) {
        const c = makeCanvas(64, 64);
        const g = c.getContext('2d');
        g.fillStyle = wall;
        g.fillRect(0, 0, 64, 64);
        if (winAlpha > 0) {
            g.fillStyle = win;
            g.globalAlpha = winAlpha;
            for (let row = 0.25; row <= 0.78; row += 0.26)
                for (let col = 0.18; col <= 0.82; col += 0.22) g.fillRect(col * 64 - 2.5, (1 - row) * 64 - 2, 5, 4);
            g.globalAlpha = 1;
        }
        g.strokeStyle = INK;
        g.lineWidth = 3;
        g.strokeRect(0, 0, 64, 64);
        t = canvasTexture(c, true);
        wallTex.set(key, t);
    }
    return t;
}

// Lit windows for the night glow: the same 4 x 3 grid as wallTexture, a stable random subset lit (more of them as the
// evening is busier), soft edges. One texture per (variant, level); a building keeps its variant.
const WARM = ['#ffd27a', '#ffe6a8', '#ffc65c', '#9fd8ff'];
const LEVELS = [0.2, 0.55, 0.85];
const glowTex = new Map();
// Opaque on black: it is drawn into the glow target in painter's order, so a wall hides what is behind it.
// variant -1 is plain black (a wall with no lit windows, still an occluder).
function glowTexture(variant, level) {
    const key = `${variant}|${level}`;
    let t = glowTex.get(key);
    if (!t) {
        const c = makeCanvas(64, 64);
        const g = c.getContext('2d');
        g.fillStyle = '#000';
        g.fillRect(0, 0, 64, 64);
        let i = 0;
        for (let row = 0.25; row <= 0.78 && variant >= 0; row += 0.26)
            for (let col = 0.18; col <= 0.82; col += 0.22) {
                const h = ((variant * 31 + i * 17 + 7) * 2654435761) >>> 0;
                i++;
                if ((h % 1000) / 1000 >= LEVELS[level]) continue;
                g.shadowColor = g.fillStyle = WARM[(h >> 14) % 7 === 0 ? 3 : (h >> 10) % 3];
                g.shadowBlur = 4;
                g.fillRect(col * 64 - 3, (1 - row) * 64 - 2.5, 6, 5);
            }
        t = canvasTexture(c, true);
        glowTex.set(key, t);
    }
    return t;
}

const roofCache = new PageCache(900);
let seenTileDirty = 0;
function roofTexture(b, fp) {
    const key = b.ty * 4096 + b.tx;
    return roofCache.touch(key, () => {
        const w = Math.max(8, Math.round(fp.x1 - fp.x0));
        const h = Math.max(8, Math.round(fp.y1 - fp.y0));
        const c = makeCanvas(w + 4, h + 4);
        drawRegion(c, -2, -2, 1, () => drawRoofTop(b, 0, 0, w, h, null));
        const tex = canvasTexture(c, true);
        const r = {
            tex,
            w,
            h,
            neon: null,
            destroy: () => {
                tex.destroy(true);
                r.neon?.destroy(true);
            }
        };
        return r;
    });
}

// The neon roof trim alone, bright on black, same size and placement as the roof plate: the emissive core that is
// drawn after the lightmap so the tube stays saturated at night (the halo and core strokes match drawRoofTop)
function neonTexture(b, roof) {
    if (!roof.neon) {
        const c = makeCanvas(roof.w + 4, roof.h + 4);
        drawRegion(c, -2, -2, 1, (g) => {
            g.fillStyle = '#000';
            g.fillRect(-2, -2, roof.w + 4, roof.h + 4);
            const pad = Math.max(4, roof.w * 0.09);
            g.strokeStyle = b.meta.neon;
            g.globalAlpha = 0.45;
            g.lineWidth = 7;
            g.strokeRect(pad, pad, roof.w - pad * 2, roof.h - pad * 2);
            g.globalAlpha = 1;
            g.lineWidth = 2.5;
            g.strokeRect(pad, pad, roof.w - pad * 2, roof.h - pad * 2);
        });
        roof.neon = canvasTexture(c, true);
    }
    return roof.neon;
}

const footprint = (b) =>
    b.meta.rect || b.meta.fp || { x0: b.tx * TILE, y0: b.ty * TILE, x1: (b.tx + 1) * TILE, y1: (b.ty + 1) * TILE };

// Apparatus-bay rollup doors for a firehouse hall's front WALL (not its roof). Two yellow slatted bays under a dark
// header, laid onto the south-facing wall quad by the building() door mesh.
let doorTex = null;
function rollupDoorTexture() {
    if (doorTex) return doorTex;
    const c = makeCanvas(128, 64);
    const g = c.getContext('2d');
    g.fillStyle = '#20242b'; // recessed frame
    g.fillRect(0, 0, 128, 64);
    g.fillStyle = INK; // header casing
    g.fillRect(0, 0, 128, 11);
    for (let d = 0; d < 2; d++) {
        const x = 6 + d * 60;
        g.fillStyle = HAZARD;
        g.fillRect(x, 13, 52, 49);
        g.strokeStyle = 'rgba(20, 19, 15, 0.55)';
        g.lineWidth = 1;
        for (let s = 17; s < 60; s += 5) {
            g.beginPath();
            g.moveTo(x, s);
            g.lineTo(x + 52, s);
            g.stroke();
        }
        g.strokeStyle = INK;
        g.lineWidth = 2;
        g.strokeRect(x, 13, 52, 49);
    }
    doorTex = canvasTexture(c, true);
    return doorTex;
}

class BuildingView {
    constructor() {
        this.root = new Container();
        this.walls = [0, 1, 2, 3].map(() => {
            const m = new MeshSimple({
                texture: Texture.EMPTY,
                vertices: new Float32Array(8),
                uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0])
            });
            this.root.addChild(m);
            return m;
        });
        // Apparatus-bay doors painted onto the front wall (firehouse halls only); drawn over the wall, under the roof
        this.door = new MeshSimple({
            texture: Texture.EMPTY,
            vertices: new Float32Array(8),
            uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0])
        });
        this.door.visible = false;
        this.root.addChild(this.door);
        this.roof = new Sprite(Texture.EMPTY);
        this.root.addChild(this.roof);
        this.gv = null; // glow-pass copy (lit windows on black), created the first night it is needed
        this.bayCanvas = null;
        this.bay = null;
    }
}

const LAMP_H = 0.05; // pole height in the same lean units as buildings and trees
class LampView {
    constructor(frames) {
        this.root = new Container();
        this.poleInk = new Sprite(Texture.WHITE);
        this.poleInk.tint = 0x14130f;
        this.pole = new Sprite(Texture.WHITE);
        this.pole.tint = 0x4a4f58;
        for (const t of [this.poleInk, this.pole]) t.anchor.set(0, 0.5);
        this.head = new Sprite(frames.disc);
        this.head.anchor.set(0.5);
        this.head.tint = 0x2a2c33;
        this.root.addChild(this.poleInk, this.pole, this.head);
        this.glow = new Sprite(frames.radial); // the lit head, in the glow pass
        this.glow.anchor.set(0.5);
        this.glow.tint = 0xffd9a0;
    }
}

class SignalView {
    constructor() {
        this.g = new Graphics();
    }
}

// Road paint, PR 22.6: a conduit recessed into the tarmac instead of a sticker on it. Per part, in order: the dark
// seam the inlay sits in, the desaturated paint body, a cold glass bevel offset toward the light, then the thin lit
// core. Road markings are completely still: colour changes only when the signal phase switches, and the caution
// blink-off frame is the only animation (it follows isBeaconLit). Everything arrives in WORLD px and is drawn into the
// `decals` layer, i.e. under cars and inside the camera transform, so it scales with TILE and the 62 px lane. `lamp`
// indexes the embedded palette, so paint, core and the night pool can never disagree.
function paintParts(g, shape, lamp, alpha, width) {
    const paint = MARK_PAINT[lamp];
    const core = MARK_CORE[lamp];
    const seam = width + MARK_SIZE.INK * 2;
    const coreW = Math.max(1.2, width * 0.16);
    const bevelW = Math.max(1.2, width * 0.14);
    const coreA = MARK_ALPHA.CORE * Math.min(1, alpha / MARK_ALPHA.PAINT); // a blink-off ghost stays a ghost
    for (const part of shape.parts) {
        // 1. seam: the recess cut into the asphalt (never a bright outline around the glyph)
        for (const [a, b] of part.strokes ?? [])
            g.moveTo(a.x, a.y)
                .lineTo(b.x, b.y)
                .stroke({ width: seam, color: MARK_INK, alpha: alpha * MARK_ALPHA.SEAM, cap: 'round', join: 'round' });
        for (const tri of part.heads ?? [])
            g.poly([tri[0].x, tri[0].y, tri[1].x, tri[1].y, tri[2].x, tri[2].y]).fill({
                color: MARK_INK,
                alpha: alpha * MARK_ALPHA.SEAM
            });
        // 2. paint body, 3. glass bevel, 4. lit inlay core
        for (const [a, b] of part.strokes ?? []) {
            g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width, color: paint, alpha, cap: 'round', join: 'round' });
            g.moveTo(a.x + 0.8, a.y + 0.8)
                .lineTo(b.x + 0.8, b.y + 0.8)
                .stroke({ width: bevelW, color: MARK_SHEEN, alpha: alpha * MARK_ALPHA.SHEEN, cap: 'round' });
            g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: coreW, color: core, alpha: coreA, cap: 'round' });
        }
        for (const tri of part.heads ?? []) {
            const pts = [tri[0].x, tri[0].y, tri[1].x, tri[1].y, tri[2].x, tri[2].y];
            g.poly(pts).fill({ color: paint, alpha });
            g.poly(pts).stroke({ width: coreW, color: core, alpha: coreA, join: 'round' });
        }
    }
}

// The "green but held" bar: a dim red conduit across the lane, not a painted stripe.
function paintBar(g, bar) {
    g.rect(bar.x - 2, bar.y - 2, bar.w + 4, bar.h + 4).fill({
        color: MARK_INK,
        alpha: MARK_ALPHA.BAR * MARK_ALPHA.SEAM
    });
    g.rect(bar.x, bar.y, bar.w, bar.h).fill({ color: MARK_PAINT[LAMP.RED], alpha: MARK_ALPHA.BAR });
    const y = bar.y + bar.h / 2 - 0.75;
    g.rect(bar.x + 2, y, Math.max(1, bar.w - 4), 1.5).fill({
        color: MARK_CORE[LAMP.RED],
        alpha: MARK_ALPHA.CORE
    });
}

class CanopyView {
    constructor() {
        this.root = new Container();
        this.trunkInk = new Sprite(Texture.WHITE);
        this.trunkInk.tint = 0x1b110e;
        this.trunk = new Sprite(Texture.WHITE);
        this.trunk.tint = 0x3e2723;
        for (const t of [this.trunkInk, this.trunk]) t.anchor.set(0, 0.5);
        this.crown = new Sprite(Texture.EMPTY);
        this.crown.anchor.set(0.5);
        this.root.addChild(this.trunkInk, this.trunk, this.crown);
        this.occ = null; // black crown in the glow pass, hides windows behind a tree
    }
}

// One textured plate per compound, but the visible-tile walk must add it as soon as ANY of its tiles is in range (a
// 2x2 building must not pop out while its north-west tile has just scrolled off screen). So visible compound tiles are
// resolved to their origin and deduplicated with a per-frame stamp instead of skipping non-origin tiles.
const compoundSeen = new Map();
let frameStamp = 0;

export class Scene {
    constructor(layer, glowRoot, markLayer) {
        this.glowRoot = glowRoot;
        this.lampFrames = { disc: particleFrames().disc, radial: lightFrames().radial };
        this.lViews = [];
        this.night = false;
        this.shadowLayer = layer.addChild(new Container());
        this.root = layer.addChild(new Container());
        this.root.sortableChildren = true;
        // road paint lives one layer DOWN, under cars and under the lightmap, so a glyph never paints over traffic
        this.markG = markLayer ? markLayer.addChild(new Graphics()) : null;
        this.shadows = [];
        this.bViews = [];
        this.cViews = [];
        this.sViews = [];
    }
    shadow(i) {
        let s = this.shadows[i];
        if (!s) {
            s = this.shadows[i] = new Sprite(Texture.WHITE);
            s.tint = 0x14130f;
            s.alpha = 0.22;
            this.shadowLayer.addChild(s);
        }
        s.visible = true;
        return s;
    }
    update(shakeX, shakeY, minTX, maxTX, minTY, maxTY, nowSec) {
        const z = camera.zoom;
        let cx = view.w * 0.5;
        let cy = view.h * 0.5;
        let hMul = Math.min(1, z / 0.75);
        if (game.state === 'title' && game.attractWindow) {
            cx = game.attractWindow.x;
            cy = game.attractWindow.y;
            hMul *= 0.35;
        }
        const vpSx = cx + shakeX;
        const vpSy = cy + shakeY;
        const vpX = camera.x + (cx - view.w * 0.5) / z;
        const vpY = camera.y + (cy - view.h * 0.5) / z;
        const S = (wx, wy) => ({
            x: (wx - camera.x) * z + view.w * 0.5 + shakeX,
            y: (wy - camera.y) * z + view.h * 0.5 + shakeY
        });

        this.night = worldClock.glow01 > 0.02;
        const list = [];
        const trees = [];
        frameStamp++;
        if (seenTileDirty !== tileDirty.version) {
            // a world scar changed tiles: their baked roofs are stale
            seenTileDirty = tileDirty.version;
            for (const i of tileDirty.tiles) roofCache.delete(Math.floor(i / MAP_SIZE) * 4096 + (i % MAP_SIZE));
        }
        for (let ty = minTY; ty <= maxTY; ty++)
            for (let tx = minTX; tx <= maxTX; tx++) {
                const fl = foliageGrid.get(ty * MAP_SIZE + tx);
                if (fl) for (const f of fl) trees.push(f);
                const t = mapGrid[ty][tx];
                let b = null;
                if (t === T_BLDG) {
                    const meta = bldgMeta[ty][tx];
                    if (meta) {
                        if (meta.compound) {
                            // resolve to the origin tile and draw each compound once per frame
                            const key = meta.compound.ty * MAP_SIZE + meta.compound.tx;
                            if (compoundSeen.get(key) === frameStamp) continue;
                            compoundSeen.set(key, frameStamp);
                            b = { tx: meta.compound.tx, ty: meta.compound.ty, meta };
                        } else b = { tx, ty, meta };
                    }
                } else if (t === T_BAY) {
                    const bay = bayByTile.get(ty * MAP_SIZE + tx);
                    if (bay) b = { tx, ty, meta: bay.meta, bay };
                }
                if (!b) continue;
                b.fp = footprint(b);
                b.d = ((b.fp.x0 + b.fp.x1) / 2 - vpX) ** 2 + ((b.fp.y0 + b.fp.y1) / 2 - vpY) ** 2;
                list.push(b);
            }
        for (const f of trees) f.d = (f.x - vpX) ** 2 + (f.y - vpY) ** 2;
        const lampList = [];
        const lamps = getLamps();
        const lx0 = minTX * TILE;
        const lx1 = (maxTX + 1) * TILE;
        const ly0 = minTY * TILE;
        const ly1 = (maxTY + 1) * TILE;
        for (let i = 0; i < lamps.count; i++) {
            const x = lamps.x[i];
            const y = lamps.y[i];
            if (x < lx0 || x > lx1 || y < ly0 || y > ly1) continue;
            lampList.push({ l: i, d: (x - vpX) ** 2 + (y - vpY) ** 2 });
        }
        const signalList = [];
        for (const sig of getSignals()) {
            // a TILE of margin: the paint reaches ~86 px back up the approach, past the junction tile itself
            if (sig.cx < lx0 - TILE || sig.cx > lx1 + TILE || sig.cy < ly0 - TILE || sig.cy > ly1 + TILE) continue;
            signalList.push({ s: sig, d: (sig.cx - vpX) ** 2 + (sig.cy - vpY) ** 2 });
        }

        // ground shadows first, so no shadow is stamped over a neighbour's wall or roof
        for (let i = 0; i < list.length; i++) {
            const fp = list[i].fp;
            const s = S(fp.x0, fp.y0);
            const sp = this.shadow(i);
            sp.position.set(s.x + 8, s.y + 10);
            sp.width = (fp.x1 - fp.x0) * z;
            sp.height = (fp.y1 - fp.y0) * z;
        }
        for (let i = list.length; i < this.shadows.length; i++) this.shadows[i].visible = false;

        // far-to-near painter's order across buildings and canopies
        const order = [
            ...list.map((b) => ({ b, d: b.d })),
            ...trees.map((f) => ({ f, d: f.d })),
            ...lampList,
            ...signalList
        ].sort((a, c) => c.d - a.d);
        let bi = 0;
        let ci = 0;
        let li = 0;
        let si = 0;
        for (let rank = 0; rank < order.length; rank++) {
            const o = order[rank];
            if (o.s) {
                let v = this.sViews[si];
                if (!v) {
                    v = this.sViews[si] = new SignalView();
                    this.root.addChild(v.g);
                }
                si++;
                this.signal(v, o.s, nowSec, S);
                v.g.zIndex = rank;
            } else if (o.l !== undefined) {
                let v = this.lViews[li];
                if (!v) {
                    v = this.lViews[li] = new LampView(this.lampFrames);
                    this.root.addChild(v.root);
                    this.glowRoot.addChild(v.glow);
                }
                li++;
                this.lamp(v, lamps.x[o.l], lamps.y[o.l], lamps.broken[o.l] === 1, hMul, vpSx, vpSy, S);
                v.root.zIndex = v.glow.zIndex = rank;
            } else if (o.f) {
                let v = this.cViews[ci];
                if (!v) {
                    v = this.cViews[ci] = new CanopyView();
                    this.root.addChild(v.root);
                }
                ci++;
                this.canopy(v, o.f, hMul, vpSx, vpSy, shakeX, shakeY, nowSec, S);
                v.root.zIndex = rank;
                if (v.occ) v.occ.zIndex = rank;
            } else {
                let v = this.bViews[bi];
                if (!v) {
                    v = this.bViews[bi] = new BuildingView();
                    this.root.addChild(v.root);
                }
                bi++;
                this.building(v, o.b, hMul, vpSx, vpSy, S);
                v.root.zIndex = rank;
                if (v.gv) v.gv.zIndex = rank;
            }
        }
        for (let i = bi; i < this.bViews.length; i++) {
            this.bViews[i].root.visible = false;
            if (this.bViews[i].gv) this.bViews[i].gv.visible = false;
        }
        for (let i = ci; i < this.cViews.length; i++) {
            this.cViews[i].root.visible = false;
            if (this.cViews[i].occ) this.cViews[i].occ.visible = false;
        }
        for (let i = li; i < this.lViews.length; i++) this.lViews[i].root.visible = this.lViews[i].glow.visible = false;
        for (let i = si; i < this.sViews.length; i++) this.sViews[i].g.visible = false;
        this.markings(signalList, nowSec);
    }
    // PR 22.5: one bold glyph per controlled approach, coloured by exactly the lamp that approach's lens shows. The
    // paint replaces the old thin side line, so the road itself says GO / CHANGING / STOP from any zoom. PR 22.6: the
    // glyph is drawn only on a true 4-way crossroad whose whole footprint is asphalt, so nothing bleeds onto a park
    // ring, lot apron, mall slab, yard or promenade. The sim never sees this: signal state and lenses are untouched.
    markings(list, nowSec) {
        const g = this.markG;
        if (!g) return;
        g.clear();
        for (const o of list) {
            const sig = o.s;
            const st = signalState(sig.tx, sig.ty);
            for (let dir = 0; dir < 4; dir++) {
                if (!(sig.dirs & (1 << dir))) continue; // that approach has no lens: it is not controlled
                if (!markable(sig.tx, sig.ty, dir)) continue; // 4-way crossroads on asphalt only
                const lamp = stateForDir(st, dir);
                if (lamp === LAMP.RED) {
                    paintParts(g, markCross(sig.tx, sig.ty, dir), lamp, MARK_ALPHA.STOP, MARK_SIZE.CROSS_W);
                    continue;
                }
                if (lamp === LAMP.CAUTION && !isBeaconLit(lamp, nowSec)) {
                    // blink-off frame: a ghost inlay keeps the paint on the road without strobing it
                    paintParts(g, markShape(sig.tx, sig.ty, dir), lamp, MARK_ALPHA.GHOST, MARK_SIZE.SHAFT);
                    continue;
                }
                // one clean still arrow, recoloured by the phase; a held green gets the dim red bar under it
                const held = lamp === LAMP.GREEN && sig.held[dir] > simClock.now;
                paintParts(g, markShape(sig.tx, sig.ty, dir), lamp, MARK_ALPHA.PAINT, MARK_SIZE.SHAFT);
                if (held) paintBar(g, markBar(sig.tx, sig.ty, dir));
            }
        }
    }
    // PR 22.5: one merged housing per corner — a metal backboard with a round lens for EACH approach that reaches that
    // sidewalk tile (so a 4-way corner holds the near lens of one avenue and the far lens of the crossing one).
    // Every lens is a single colour-shifting disc on its own approach's state; no multi-bulb stack, no thin side lines
    // (the road paint now carries the primary read).
    signal(v, sig, nowSec, S) {
        const g = v.g;
        g.visible = true;
        g.clear();
        const st = signalState(sig.tx, sig.ty);
        const z = camera.zoom;
        const edge = Math.max(0.7, 1 * z);
        const beaconR = Math.max(3.6, 5.2 * z); // bolder lens: readable at top-speed zoom
        const bezel = Math.max(1, 1.4 * z);
        const rim = Math.max(1, 1.5 * z);
        const capH = Math.max(0.8, 2 * z);
        for (const h of sig.housings) {
            const live = h.beacons.some((b) => !b.handle.broken);
            if (!live) continue; // smashed corner: the baked page carries the fall
            const a = S(h.x, h.y);
            const alongX = h.axis === AXIS_EW;
            let spread = 0;
            if (h.beacons.length > 1) {
                const b0 = h.beacons[0];
                const b1 = h.beacons[1];
                spread = Math.abs(alongX ? b1.x - b0.x : b1.y - b0.y) * z * 0.5;
            }
            const halfLong = spread + beaconR + bezel + rim;
            const halfShort = beaconR + bezel + rim;
            const hw = alongX ? halfLong : halfShort;
            const hh = alongX ? halfShort : halfLong;
            // 1. shared backboard: a dark metal plate with an ink casing and a lit top edge
            g.roundRect(a.x - hw, a.y - hh, hw * 2, hh * 2, Math.max(1.5, 3 * z))
                .fill({ color: 0x14161a, alpha: 0.95 })
                .stroke({ width: edge, color: 0x08090b });
            g.rect(a.x - hw + rim, a.y - hh + rim * 0.6, hw * 2 - rim * 2, capH).fill({
                color: 0x9aa4ae,
                alpha: 0.8
            });
            // 2. one colour-shifting lens per approach, each with a visor on ITS far side of travel
            for (const b of h.beacons) {
                if (b.handle.broken) continue;
                const lamp = stateForDir(st, b.dir);
                const on = isBeaconLit(lamp, nowSec);
                const col = lampColor(lamp);
                const p = S(b.x, b.y);
                g.circle(p.x, p.y, beaconR + bezel).fill({ color: 0x06070a });
                g.circle(p.x, p.y, beaconR).fill(on ? { color: col } : { color: 0x241c14, alpha: 0.9 });
                if (on)
                    g.circle(p.x - beaconR * 0.22, p.y - beaconR * 0.22, beaconR * 0.36).fill({
                        color: 0xffffff,
                        alpha: 0.75
                    });
                const d = DIR_VECS[b.dir];
                const off = beaconR + bezel + Math.max(0.8, 1.4 * z);
                const vs = Math.max(1.2, 3 * z);
                g.rect(p.x + d.dx * off - vs * 0.5, p.y + d.dy * off - vs * 0.5, vs, vs).fill({ color: 0x0a0b0d });
            }
        }
    }
    building(v, b, hMul, vpSx, vpSy, S) {
        v.root.visible = true;
        const alpha = b.bay ? b.bay.roofAlpha : b.meta.interior ? b.meta.interior.cutA : 1;
        v.root.alpha = alpha; // a bay fades to watch the car pull in; a cutaway shop fades to reveal its interior
        const { fp, meta } = b;
        if (worldClock.glow01 > 0.02 && !b.bay && (meta.winAlpha ?? 0.5) > 0) {
            // lit windows spill a warm pool onto the pavement around the building
            const spread = Math.max(fp.x1 - fp.x0, fp.y1 - fp.y0) * 0.5 + 110;
            const lit = litFraction(worldClock.tod());
            lights.add(
                KIND.RADIAL,
                (fp.x0 + fp.x1) / 2,
                (fp.y0 + fp.y1) / 2,
                0,
                spread,
                0xffc878,
                0.28 * lit * worldClock.glow01
            );
        }
        if (meta.neon && worldClock.dark && (!meta.interior || meta.interior.cutA > 0.5))
            lights.add(KIND.RADIAL, (fp.x0 + fp.x1) / 2, (fp.y0 + fp.y1) / 2, 0, 300, cssTint(meta.neon), 0.7);
        const s00 = S(fp.x0, fp.y0);
        const s10 = S(fp.x1, fp.y0);
        const s11 = S(fp.x1, fp.y1);
        const s01 = S(fp.x0, fp.y1);
        const h = meta.h * hMul;
        const lean = (p) => ({ x: p.x + (p.x - vpSx) * h, y: p.y + (p.y - vpSy) * h });
        const r00 = lean(s00);
        const r10 = lean(s10);
        const r11 = lean(s11);
        const r01 = lean(s01);
        const wall = (m, show, b1, b2, t2, t1, color) => {
            m.visible = show;
            m.autoUpdate = show; // a hidden wall skips its per-frame vertex upload
            if (!show) return;
            m.texture = wallTexture(color, meta.win, meta.winAlpha ?? 0.5);
            const vtx = m.vertices;
            vtx[0] = b1.x;
            vtx[1] = b1.y;
            vtx[2] = b2.x;
            vtx[3] = b2.y;
            vtx[4] = t2.x;
            vtx[5] = t2.y;
            vtx[6] = t1.x;
            vtx[7] = t1.y;
        };
        const [w0, w1, w2, w3] = v.walls;
        wall(w0, s00.y > vpSy, s00, s10, r10, r00, meta.wall);
        wall(w1, s11.y < vpSy, s11, s01, r01, r11, meta.dark);
        wall(w2, s00.x > vpSx, s01, s00, r00, r01, meta.wall);
        wall(w3, s10.x < vpSx, s10, s11, r11, r10, meta.dark);
        // Firehouse hall: apparatus-bay rollup doors on the FRONT (south) wall, drawn over the wall, under the roof
        v.door.visible = false;
        v.door.autoUpdate = false;
        if (meta.bayDoors && s11.y < vpSy) {
            const f = 0.62; // door fills the ground-to-62% band of the front wall
            const dTopL = { x: s11.x + (r11.x - s11.x) * f, y: s11.y + (r11.y - s11.y) * f };
            const dTopR = { x: s01.x + (r01.x - s01.x) * f, y: s01.y + (r01.y - s01.y) * f };
            const vtx = v.door.vertices;
            vtx[0] = s11.x;
            vtx[1] = s11.y;
            vtx[2] = s01.x;
            vtx[3] = s01.y;
            vtx[4] = dTopR.x;
            vtx[5] = dTopR.y;
            vtx[6] = dTopL.x;
            vtx[7] = dTopL.y;
            v.door.texture = rollupDoorTexture();
            v.door.visible = true;
            v.door.autoUpdate = true;
        }
        const roof = roofTexture(b, fp);
        v.roof.texture = roof.tex;
        v.roof.position.set(r00.x - 2 * ((r10.x - r00.x) / roof.w), r00.y - 2 * ((r01.y - r00.y) / roof.h));
        v.roof.width = (r10.x - r00.x) * ((roof.w + 4) / roof.w);
        v.roof.height = (r01.y - r00.y) * ((roof.h + 4) / roof.h);
        this.buildingGlow(v, b);
        if (v.gv) v.gv.alpha = alpha; // the night window/roof glow fades with the cutaway so it never washes the interior
        if (b.bay) {
            if (!v.bayCanvas) {
                v.bayCanvas = makeCanvas(360, 360);
                v.bay = new Sprite(canvasTexture(v.bayCanvas, true));
                v.bay.anchor.set(0.5);
                v.root.addChild(v.bay);
            }
            const mx = (s00.x + s11.x) / 2;
            const my = (s00.y + s11.y) / 2;
            // the front animates (reject blink, pulse): redraw at 20 Hz at most, and only when it moved or changed
            const key = `${Math.round(mx * 2)}|${Math.round(my * 2)}|${Math.round(h * 1000)}|${b.bay.shutter.toFixed(3)}|${b.bay.state}|${Math.floor(performance.now() / 50)}`;
            if (key !== v.bayKey) {
                v.bayKey = key;
                drawRegion(v.bayCanvas, mx - 180, my - 180, 1, () =>
                    drawBayFront(b, s00, s10, s11, s01, vpSx, vpSy, h)
                );
                v.bay.texture.source.update();
            }
            v.bay.position.set(mx, my);
            v.bay.visible = true;
        } else if (v.bay) v.bay.visible = false;
    }
    // A streetlight: a leaning pole like a tree trunk, a dark head and, at night, the lit head in the glow pass
    lamp(v, wx, wy, broken, hMul, vpSx, vpSy, S) {
        const z = camera.zoom;
        const s0 = S(wx, wy);
        const h = LAMP_H * hMul;
        const cx = s0.x + (s0.x - vpSx) * h;
        const cy = s0.y + (s0.y - vpSy) * h;
        v.root.visible = true;
        const len = Math.hypot(cx - s0.x, cy - s0.y);
        const rot = Math.atan2(cy - s0.y, cx - s0.x);
        for (const [sp, w] of [
            [v.poleInk, 3.4 * z],
            [v.pole, 2 * z]
        ]) {
            sp.position.set(s0.x, s0.y);
            sp.rotation = rot;
            sp.width = Math.max(1, len);
            sp.height = Math.max(1, w);
        }
        v.head.position.set(Math.round(cx), Math.round(cy));
        v.head.width = v.head.height = 8 * z;
        v.head.tint = broken ? 0x0d0e11 : 0x2a2c33;
        v.glow.visible = this.night && !broken;
        if (v.glow.visible) {
            v.glow.position.set(Math.round(cx), Math.round(cy));
            v.glow.width = v.glow.height = 20 * z;
        }
    }
    // Glow-pass copy of a building: its visible walls as opaque textures (lit windows on black) plus a black roof, so
    // in painter's order a nearer building or roof hides the windows of the one behind it
    buildingGlow(v, b) {
        if (!this.night) {
            if (v.gv) v.gv.visible = false;
            return;
        }
        if (!v.gv) {
            v.gv = new Container();
            v.gwalls = v.walls.map(() => {
                const m = new MeshSimple({
                    texture: Texture.EMPTY,
                    vertices: new Float32Array(8),
                    uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0])
                });
                v.gv.addChild(m);
                return m;
            });
            v.groof = new Sprite(Texture.WHITE);
            v.groof.tint = 0x000000;
            v.gv.addChild(v.groof);
            this.glowRoot.addChild(v.gv);
        }
        v.gv.visible = true;
        const lit = (b.meta.winAlpha ?? 0.5) > 0 && !b.bay;
        const variant = (b.tx * 7 + b.ty * 13) & 3;
        const lf = litFraction(worldClock.tod());
        const level = lf > 0.7 ? 2 : lf > 0.35 ? 1 : 0;
        for (let i = 0; i < 4; i++) {
            const m = v.gwalls[i];
            const src = v.walls[i];
            m.visible = src.visible;
            m.autoUpdate = src.visible;
            if (!src.visible) continue;
            m.texture = lit ? glowTexture((variant + i) & 3, level) : glowTexture(-1, 0);
            m.vertices.set(src.vertices);
        }
        if (b.meta.neon) {
            v.groof.texture = neonTexture(b, roofTexture(b, b.fp));
            v.groof.tint = 0xffffff;
        } else {
            v.groof.texture = Texture.WHITE;
            v.groof.tint = 0x000000;
        }
        v.groof.position.copyFrom(v.roof.position);
        v.groof.width = v.roof.width;
        v.groof.height = v.roof.height;
    }
    canopy(v, f, hMul, vpSx, vpSy, shakeX, shakeY, t, S) {
        const z = camera.zoom;
        v.root.visible = true;
        const s0 = S(f.x, f.y);
        const h = f.h * hMul;
        const wob = f.shakeTimer > 0 ? Math.sin(f.shakeTimer * 28) * f.shakeTimer * 6 : 0;
        const cx = s0.x + (s0.x - vpSx) * h + (Math.sin(t * 1.6 + f.seed) * 1.5 + wob) * z;
        const cy = s0.y + (s0.y - vpSy) * h + wob * 0.5 * z;
        const size = f.size * z * (1 + h) * (f.type === 'bush' ? 1 + f.shakeTimer * 0.15 : 1);
        v.root.alpha = f.alpha;
        v.crown.texture = canvasTexture(f.img);
        v.crown.position.set(Math.round(cx), Math.round(cy));
        v.crown.width = v.crown.height = size;
        if (this.night) {
            if (!v.occ) {
                v.occ = new Sprite(Texture.EMPTY);
                v.occ.anchor.set(0.5);
                v.occ.tint = 0x000000;
                this.glowRoot.addChild(v.occ);
            }
            v.occ.visible = true;
            v.occ.texture = v.crown.texture;
            v.occ.position.copyFrom(v.crown.position);
            v.occ.width = v.occ.height = size;
            v.occ.alpha = f.alpha;
        } else if (v.occ) v.occ.visible = false;
        v.trunk.visible = v.trunkInk.visible = !!f.trunkR;
        if (f.trunkR) {
            const dx = cx - s0.x;
            const dy = cy - s0.y;
            const len = Math.hypot(dx, dy);
            const rot = Math.atan2(dy, dx);
            for (const [sp, wdt] of [
                [v.trunkInk, (f.trunkR * 2 + 2) * z],
                [v.trunk, f.trunkR * 2 * z]
            ]) {
                sp.position.set(s0.x, s0.y);
                sp.rotation = rot;
                sp.width = Math.max(1, len);
                sp.height = Math.max(1, wdt);
            }
        }
    }
}
