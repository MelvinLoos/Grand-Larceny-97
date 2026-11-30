import { Container, MeshSimple, Sprite, Texture } from 'pixi.js';
import { TILE, T_BAY, T_BLDG, MAP_SIZE } from '../config.js';
import { bayByTile } from '../city.js';
import { drawBayFront, drawRoofTop } from '../render.js';
import { bldgMeta, camera, foliageGrid, game, mapGrid, view } from '../state.js';
import { HAZARD, INK } from '../palette.js';
import { litFraction, worldClock } from '../sim/worldclock.js';
import { PageCache } from './decalpages.js';
import { cssTint, lightFrames, lights } from './light.js';
import { getLamps } from '../world/lamps.js';
import { particleFrames } from './particlepool.js';
import { KIND } from './lighttable.js';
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
    constructor(layer, glowRoot) {
        this.glowRoot = glowRoot;
        this.lampFrames = { disc: particleFrames().disc, radial: lightFrames().radial };
        this.lViews = [];
        this.night = false;
        this.shadowLayer = layer.addChild(new Container());
        this.root = layer.addChild(new Container());
        this.root.sortableChildren = true;
        this.shadows = [];
        this.bViews = [];
        this.cViews = [];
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
        const order = [...list.map((b) => ({ b, d: b.d })), ...trees.map((f) => ({ f, d: f.d })), ...lampList].sort(
            (a, c) => c.d - a.d
        );
        let bi = 0;
        let ci = 0;
        let li = 0;
        for (let rank = 0; rank < order.length; rank++) {
            const o = order[rank];
            if (o.l !== undefined) {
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
