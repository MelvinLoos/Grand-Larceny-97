import { Container, MeshSimple, Sprite, Texture } from 'pixi.js';
import { TILE, T_BAY, T_BLDG, MAP_SIZE } from '../config.js';
import { bayByTile } from '../city.js';
import { drawBayFront, drawRoofTop } from '../render.js';
import { bldgMeta, camera, foliageGrid, game, mapGrid, view } from '../state.js';
import { INK } from '../palette.js';
import { litFraction, worldClock } from '../sim/worldclock.js';
import { PageCache } from './decalpages.js';
import { cssTint, lights } from './light.js';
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
function glowTexture(variant, level) {
    const key = `${variant}|${level}`;
    let t = glowTex.get(key);
    if (!t) {
        const c = makeCanvas(64, 64);
        const g = c.getContext('2d');
        let i = 0;
        for (let row = 0.25; row <= 0.78; row += 0.26)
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
        return { tex, w, h, destroy: () => tex.destroy(true) };
    });
}

const footprint = (b) =>
    b.meta.fp || { x0: b.tx * TILE, y0: b.ty * TILE, x1: (b.tx + 1) * TILE, y1: (b.ty + 1) * TILE };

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
        this.roof = new Sprite(Texture.EMPTY);
        this.root.addChild(this.roof);
        this.glow = null; // 4 additive wall meshes of lit windows, created the first night they are needed
        this.bayCanvas = null;
        this.bay = null;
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
    }
}

export class Scene {
    constructor(layer, glowLayer) {
        this.glowLayer = glowLayer;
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

        const list = [];
        const trees = [];
        for (let ty = minTY; ty <= maxTY; ty++)
            for (let tx = minTX; tx <= maxTX; tx++) {
                const fl = foliageGrid.get(ty * MAP_SIZE + tx);
                if (fl) for (const f of fl) trees.push(f);
                const t = mapGrid[ty][tx];
                let b = null;
                if (t === T_BLDG) {
                    const meta = bldgMeta[ty][tx];
                    if (meta) b = { tx, ty, meta };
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
        const order = [...list.map((b) => ({ b, d: b.d })), ...trees.map((f) => ({ f, d: f.d }))].sort(
            (a, c) => c.d - a.d
        );
        let bi = 0;
        let ci = 0;
        for (let rank = 0; rank < order.length; rank++) {
            const o = order[rank];
            if (o.f) {
                let v = this.cViews[ci];
                if (!v) {
                    v = this.cViews[ci] = new CanopyView();
                    this.root.addChild(v.root);
                }
                ci++;
                this.canopy(v, o.f, hMul, vpSx, vpSy, shakeX, shakeY, nowSec, S);
                v.root.zIndex = rank;
            } else {
                let v = this.bViews[bi];
                if (!v) {
                    v = this.bViews[bi] = new BuildingView();
                    this.root.addChild(v.root);
                }
                bi++;
                this.building(v, o.b, hMul, vpSx, vpSy, S);
                v.root.zIndex = rank;
            }
        }
        for (let i = bi; i < this.bViews.length; i++) {
            this.bViews[i].root.visible = false;
            if (this.bViews[i].glow) for (const m of this.bViews[i].glow) m.visible = false;
        }
        for (let i = ci; i < this.cViews.length; i++) this.cViews[i].root.visible = false;
    }
    building(v, b, hMul, vpSx, vpSy, S) {
        v.root.visible = true;
        v.root.alpha = b.bay ? b.bay.roofAlpha : 1; // a bay's walls and roof fade so you can watch the car pull in
        const { fp, meta } = b;
        if (meta.neon && worldClock.dark)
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
        this.windowGlow(v, b, v.walls);
        const roof = roofTexture(b, fp);
        v.roof.texture = roof.tex;
        v.roof.position.set(r00.x - 2 * ((r10.x - r00.x) / roof.w), r00.y - 2 * ((r01.y - r00.y) / roof.h));
        v.roof.width = (r10.x - r00.x) * ((roof.w + 4) / roof.w);
        v.roof.height = (r01.y - r00.y) * ((roof.h + 4) / roof.h);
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
    // Lit windows: additive copies of the visible wall quads, above the lightmap so they stay bright at night
    windowGlow(v, b, walls) {
        const on = worldClock.glow01 > 0.02 && (b.meta.winAlpha ?? 0.5) > 0 && !b.bay;
        if (!on) {
            if (v.glow) for (const m of v.glow) m.visible = false;
            return;
        }
        if (!v.glow)
            v.glow = walls.map(() => {
                const m = new MeshSimple({
                    texture: Texture.EMPTY,
                    vertices: new Float32Array(8),
                    uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0])
                });
                m.blendMode = 'add';
                this.glowLayer.addChild(m);
                return m;
            });
        const variant = (b.tx * 7 + b.ty * 13) & 3;
        const tod = worldClock.tod();
        const lf = litFraction(tod);
        const level = lf > 0.7 ? 2 : lf > 0.35 ? 1 : 0;
        for (let i = 0; i < 4; i++) {
            const m = v.glow[i];
            const src = walls[i];
            m.visible = src.visible;
            m.autoUpdate = src.visible;
            if (!src.visible) continue;
            m.texture = glowTexture((variant + i) & 3, level);
            m.vertices.set(src.vertices);
            m.alpha = worldClock.glow01;
        }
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
