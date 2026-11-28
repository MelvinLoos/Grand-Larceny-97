import { Application, Color, Container, Graphics, RenderTexture, Sprite, Texture } from 'pixi.js';
import {
    MAP_SIZE,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_ROAD_H,
    T_ROAD_V,
    T_ROAD_X,
    T_WATER,
    TILE
} from '../config.js';
import { isOnScreen } from '../city.js';
import { districtAtTile, DISTRICTS } from '../districts.js';
import { bullets } from '../ecs/world.js';
import { drawRadar } from '../minimap.js';
import { HAZARD, INK, PARK, WATER } from '../palette.js';
import { camera, cars, game, peds, player, view } from '../state.js';
import { bodyOf, skinOf } from '../vehicles.js';
import { CHUNKS_X, CHUNKS_Y, CHUNK_PX, chunks } from '../world/chunks.js';
import { colorStr } from '../world/colors.js';
import { DT, ring } from '../world/decals.js';
import { bldgMeta, mapGrid } from '../world/grid.js';
import { particles } from '../world/pools.js';
import { LAYERS, createLayers } from './layers.js';
import { PAGE_PX, PageCache, pageKey, pageOrigin } from './decalpages.js';

// Pixi v8 backend, selected with ?renderer=pixi. It draws the same simulation state as the Canvas renderer: ground
// from per-chunk static graphics, decals from LRU render-texture pages, vehicles from the existing baked body
// sprites, buildings extruded from the vanishing point in the screen-space layer. Still to come (PR 12): the packed
// atlas, foliage canopies, lighting, water animation, the nav arrows and the remaining props.
const WORLD_LAYERS = new Set([
    'water',
    'ground',
    'decals',
    'groundProps',
    'street',
    'deck',
    'projectiles',
    'particles',
    'air'
]);
const DECAL_RES = 256; // texels per 512 px page (lo LOD)
const HI_PAGES = 24;

let app;
let layers;
let world;
const texOf = new WeakMap();
const chunkGfx = [];
let sprites = [];
let spriteCount = 0;
let dyn; // one cleared-and-redrawn Graphics per dynamic layer
const decalPages = new PageCache(HI_PAGES);
const pageSprites = new Map();
const seenWrites = new Uint32Array(CHUNKS_X * CHUNKS_Y);
let shared;
let fallbackDrawn = false; // the vector car fallback Graphics only needs clearing after it was used

const groundOf = (tx, ty) => DISTRICTS[districtAtTile(tx, ty)].ground;

export async function initPixi(wrapper, gameCanvas) {
    app = new Application();
    await app.init({
        preference: 'webgl',
        antialias: false,
        roundPixels: true,
        resolution: view.dpr,
        autoDensity: true,
        width: view.w,
        height: view.h,
        backgroundColor: WATER,
        autoStart: false, // we render once per game frame ourselves; the ticker would draw the stage a second time
        sharedTicker: false
    });
    app.canvas.style.pointerEvents = 'none';
    app.canvas.style.position = 'absolute';
    app.canvas.style.inset = '0';
    wrapper.insertBefore(app.canvas, gameCanvas);
    world = new Container({ isRenderGroup: true });
    app.stage.addChild(world);
    layers = createLayers(Container, app.stage);
    for (const name of LAYERS) if (WORLD_LAYERS.has(name)) world.addChild(layers[name]);
    app.stage.addChild(world); // keep the world below the screen-space layers
    app.stage.setChildIndex(world, 0);
    dyn = {
        street: null, // set below, inside the vehicle sub-layer
        deck: layers.deck.addChild(new Graphics()),
        projectiles: layers.projectiles.addChild(new Graphics()),
        particles: layers.particles.addChild(new Graphics()),
        screen: layers.screen.addChild(new Graphics())
    };
    shared = new Graphics();
    const d = new Graphics().circle(8, 8, 8).fill(0xffffff);
    disc = app.renderer.generateTexture({ target: d, resolution: 2 });
    d.destroy();
    // street layer: peds and the player first, vehicles on top (the Canvas draw order)
    const walkers = layers.street.addChild(new Container());
    streetCars = layers.street.addChild(new Container());
    dyn.street = streetCars.addChild(new Graphics());
    pedPool = new Pool(walkers);
    bulletPool = new Pool(layers.projectiles);
    particlePool = new Pool(layers.particles);
    return app;
}

function textureFor(canvas) {
    let t = texOf.get(canvas);
    if (!t) {
        t = Texture.from(canvas);
        t.source.scaleMode = 'nearest';
        texOf.set(canvas, t);
    }
    return t;
}

// --- GROUND: one static Graphics per chunk, built the first time the chunk is seen ---
function chunkGround(ci) {
    if (chunkGfx[ci]) return chunkGfx[ci];
    const g = new Graphics();
    const cx0 = (ci % CHUNKS_X) * (CHUNK_PX / TILE);
    const cy0 = Math.floor(ci / CHUNKS_X) * (CHUNK_PX / TILE);
    const n = CHUNK_PX / TILE;
    for (let ty = cy0; ty < Math.min(MAP_SIZE, cy0 + n); ty++)
        for (let tx = cx0; tx < Math.min(MAP_SIZE, cx0 + n); tx++) {
            const t = mapGrid[ty][tx];
            const gd = groundOf(tx, ty);
            let color;
            if (t === T_WATER)
                continue; // the stage background is the water
            else if (t === T_GRASS) color = PARK;
            else if (t === T_PAVEMENT || t === T_BLDG) color = gd.walk;
            else if (t === T_ALLEY) color = '#8a6a55';
            else if (t === T_BAY) color = '#9a9a92';
            else if (t === T_RAMP) color = '#b8a064';
            else if (t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X) color = gd.road;
            else color = gd.walk;
            g.rect(tx * TILE, ty * TILE, TILE + 1, TILE + 1).fill(color);
            if (t === T_ROAD_H) g.rect(tx * TILE, ty * TILE + TILE / 2 - 2, TILE / 2, 4).fill('#e8dfc4');
            else if (t === T_ROAD_V) g.rect(tx * TILE + TILE / 2 - 2, ty * TILE, 4, TILE / 2).fill('#e8dfc4');
            if (t === T_PAVEMENT)
                g.rect(tx * TILE + 2, ty * TILE + 2, TILE - 4, TILE - 4).stroke({
                    width: 1.5,
                    color: INK,
                    alpha: 0.12
                });
        }
    layers.ground.addChild(g);
    chunkGfx[ci] = g;
    return g;
}

// --- DECALS: 512 px world pages baked into render textures, re-baked when their chunk gets a new record ---
function bakePage(key) {
    const rt = RenderTexture.create({ width: DECAL_RES, height: DECAL_RES, scaleMode: 'nearest' });
    const { x: ox, y: oy } = pageOrigin(key);
    const k = DECAL_RES / PAGE_PX;
    const g = shared;
    g.clear();
    for (let ci = 0; ci < chunks.decalCount.length; ci++) {
        const n = chunks.decalCount[ci];
        if (!n) continue;
        const cx = (ci % CHUNKS_X) * CHUNK_PX;
        const cy = Math.floor(ci / CHUNKS_X) * CHUNK_PX;
        if (cx + CHUNK_PX < ox || cx > ox + PAGE_PX || cy + CHUNK_PX < oy || cy > oy + PAGE_PX) continue;
        for (let j = 0; j < n; j++) {
            const i = ci * 256 + j;
            const x = (cx + ring.lx[i] - ox) * k;
            const y = (cy + ring.ly[i] - oy) * k;
            if (x < -40 || y < -40 || x > DECAL_RES + 40 || y > DECAL_RES + 40) continue;
            const r = Math.max(1, ring.size[i] * k);
            const col = colorStr[ring.color[i]];
            const type = ring.type[i];
            if (type === DT.SKID || type === DT.SCRAPE) {
                const a = (ring.angle[i] / 256) * Math.PI * 2;
                g.moveTo(x - Math.cos(a) * r, y - Math.sin(a) * r)
                    .lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r)
                    .stroke({ width: Math.max(1, 3 * k), color: col });
            } else if (type === DT.BLOOD) g.circle(x, y, r).fill(col);
            else if (type === DT.CRATER) g.circle(x, y, r).fill({ color: INK, alpha: 0.55 });
            else if (type === DT.CORPSE) g.rect(x - 7 * k, y - 4 * k, 14 * k, 8 * k).fill(col);
            else if (type === DT.CORPSE_HEAD) g.circle(x, y, 4 * k).fill(col);
        }
    }
    app.renderer.render({ container: g, target: rt, clear: true });
    return rt;
}

let anyDecals = false;
function updateDecals() {
    // a chunk with new records invalidates the pages it touches
    for (let ci = 0; ci < seenWrites.length; ci++) {
        if (seenWrites[ci] === ring.writes[ci]) continue;
        seenWrites[ci] = ring.writes[ci];
        anyDecals = true;
        const cx = (ci % CHUNKS_X) * CHUNK_PX;
        const cy = Math.floor(ci / CHUNKS_X) * CHUNK_PX;
        for (let py = Math.floor(cy / PAGE_PX); py <= Math.floor((cy + CHUNK_PX) / PAGE_PX); py++)
            for (let px = Math.floor(cx / PAGE_PX); px <= Math.floor((cx + CHUNK_PX) / PAGE_PX); px++) {
                const key = py * 4096 + px;
                const s = pageSprites.get(key);
                if (s) {
                    s.destroy();
                    pageSprites.delete(key);
                }
                decalPages.map.get(key)?.destroy(true); // the render texture and its GPU source
                decalPages.map.delete(key);
            }
    }
    const hw = view.w / 2 / camera.zoom;
    const hh = view.h / 2 / camera.zoom;
    for (let py = Math.floor(Math.max(0, camera.y - hh) / PAGE_PX); py <= Math.floor((camera.y + hh) / PAGE_PX); py++)
        for (
            let px = Math.floor(Math.max(0, camera.x - hw) / PAGE_PX);
            px <= Math.floor((camera.x + hw) / PAGE_PX);
            px++
        ) {
            const key = pageKey(px * PAGE_PX, py * PAGE_PX);
            if (!anyDecals) return;
            const rt = decalPages.touch(key, bakePage);
            if (!pageSprites.has(key) || pageSprites.get(key).texture !== rt) {
                const s = new Sprite(rt);
                const o = pageOrigin(key);
                s.position.set(o.x, o.y);
                s.scale.set(PAGE_PX / DECAL_RES);
                layers.decals.addChild(s);
                pageSprites.set(key, s);
            }
        }
    for (const [key, s] of pageSprites)
        if (!decalPages.has(key)) {
            s.destroy();
            pageSprites.delete(key);
        }
}

// --- SPRITE POOLS: peds, bullets and particles are batched sprites, never a Graphics redrawn every frame ---
let disc; // white filled circle, tinted per use
class Pool {
    constructor(layer) {
        this.layer = layer;
        this.items = [];
        this.n = 0;
    }
    next() {
        if (this.n === this.items.length) {
            const sp = new Sprite(disc);
            sp.anchor.set(0.5);
            this.layer.addChild(sp);
            this.items.push(sp);
        }
        const sp = this.items[this.n++];
        sp.visible = true;
        return sp;
    }
    dot(x, y, r, tint, alpha = 1) {
        const sp = this.next();
        sp.position.set(x, y);
        sp.scale.set(r / 8);
        sp.tint = tint;
        sp.alpha = alpha;
    }
    begin() {
        this.n = 0;
    }
    end() {
        for (let i = this.n; i < this.items.length; i++) {
            if (!this.items[i].visible) break; // hidden tail from earlier frames
            this.items[i].visible = false;
        }
    }
}
const tintCache = new Map();
const tintOf = (css) => {
    let t = tintCache.get(css);
    if (t === undefined) {
        t = new Color(css).toNumber();
        tintCache.set(css, t);
    }
    return t;
};
let pedPool;
let streetCars;
let bulletPool;
let particlePool;

function carSprite() {
    if (spriteCount === sprites.length) {
        const s = new Sprite();
        s.anchor.set(0.5);
        sprites.push(s);
    }
    return sprites[spriteCount++];
}

const footprint = (tx, ty, meta) =>
    meta.fp || { x0: tx * TILE, y0: ty * TILE, x1: (tx + 1) * TILE, y1: (ty + 1) * TILE };

function drawBuildings(shakeX, shakeY, minTX, maxTX, minTY, maxTY) {
    const g = dyn.screen;
    g.clear();
    let cx = view.w * 0.5;
    let cy = view.h * 0.5;
    let hMul = Math.min(1, camera.zoom / 0.75);
    if (game.state === 'title' && game.attractWindow) {
        cx = game.attractWindow.x;
        cy = game.attractWindow.y;
        hMul *= 0.35;
    }
    const vpSx = cx + shakeX;
    const vpSy = cy + shakeY;
    const vpX = camera.x + (cx - view.w * 0.5) / camera.zoom;
    const vpY = camera.y + (cy - view.h * 0.5) / camera.zoom;
    const list = [];
    for (let ty = minTY; ty <= maxTY; ty++)
        for (let tx = minTX; tx <= maxTX; tx++) {
            if (mapGrid[ty][tx] !== T_BLDG) continue;
            const meta = bldgMeta[ty][tx];
            if (!meta) continue;
            const fp = footprint(tx, ty, meta);
            list.push({ fp, meta, tx, ty, d: ((fp.x0 + fp.x1) / 2 - vpX) ** 2 + ((fp.y0 + fp.y1) / 2 - vpY) ** 2 });
        }
    list.sort((a, b) => b.d - a.d);
    const S = (wx, wy) => [
        (wx - camera.x) * camera.zoom + view.w * 0.5 + shakeX,
        (wy - camera.y) * camera.zoom + view.h * 0.5 + shakeY
    ];
    for (const b of list) {
        const [x0, y0] = S(b.fp.x0, b.fp.y0);
        g.rect(x0 + 8, y0 + 10, (b.fp.x1 - b.fp.x0) * camera.zoom, (b.fp.y1 - b.fp.y0) * camera.zoom).fill({
            color: INK,
            alpha: 0.22
        });
    }
    for (const b of list) {
        const s00 = S(b.fp.x0, b.fp.y0);
        const s10 = S(b.fp.x1, b.fp.y0);
        const s11 = S(b.fp.x1, b.fp.y1);
        const s01 = S(b.fp.x0, b.fp.y1);
        const h = b.meta.h * hMul;
        const lean = (p) => [p[0] + (p[0] - vpSx) * h, p[1] + (p[1] - vpSy) * h];
        const r00 = lean(s00);
        const r10 = lean(s10);
        const r11 = lean(s11);
        const r01 = lean(s01);
        const wall = (a, bb, c, d, color) => g.poly([...a, ...bb, ...c, ...d]).fill(color);
        if (s00[1] > vpSy) wall(s00, s10, r10, r00, b.meta.wall);
        if (s11[1] < vpSy) wall(s11, s01, r01, r11, b.meta.dark);
        if (s00[0] > vpSx) wall(s01, s00, r00, r01, b.meta.wall);
        if (s10[0] < vpSx) wall(s10, s11, r11, r10, b.meta.dark);
        g.poly([...r00, ...r10, ...r11, ...r01])
            .fill(b.meta.roof)
            .stroke({ width: 2, color: INK });
    }
}

function drawPed(x, y, angle, shirt, skin) {
    pedPool.dot(x, y, 8.5, 0x14130f); // ink outline
    pedPool.dot(x, y, 7, tintOf(shirt));
    const hx = x + Math.cos(angle) * 4;
    const hy = y + Math.sin(angle) * 4;
    pedPool.dot(hx, hy, 5.5, 0x14130f);
    pedPool.dot(hx, hy, 4.5, tintOf(skin));
}

export const pixiStats = { build: 0, draw: 0, buildings: 0 }; // ms per frame, smoothed (dev overlay / profiling)
if (typeof window !== 'undefined') window.__pixiStats = pixiStats;
export function renderPixi() {
    const t0 = performance.now();
    const w = view.w;
    const h = view.h;
    if (app.screen.width !== w || app.screen.height !== h || app.renderer.resolution !== view.dpr)
        app.renderer.resize(w, h, view.dpr);
    const shakeX = camera.shake > 0 ? (Math.random() - 0.5) * camera.shake : 0;
    const shakeY = camera.shake > 0 ? (Math.random() - 0.5) * camera.shake : 0;
    world.position.set(Math.round(w * 0.5 + shakeX), Math.round(h * 0.5 + shakeY));
    world.scale.set(camera.zoom);
    world.pivot.set(camera.x, camera.y);

    const halfW = (w * 0.5) / camera.zoom + TILE * 2;
    const halfH = (h * 0.5) / camera.zoom + TILE * 2;
    const minTX = Math.max(0, Math.floor((camera.x - halfW) / TILE));
    const maxTX = Math.min(MAP_SIZE - 1, Math.floor((camera.x + halfW) / TILE));
    const minTY = Math.max(0, Math.floor((camera.y - halfH) / TILE));
    const maxTY = Math.min(MAP_SIZE - 1, Math.floor((camera.y + halfH) / TILE));

    // ground chunks: build on first sight, hide when off screen
    const cs = CHUNK_PX / TILE;
    for (let ci = 0; ci < CHUNKS_X * CHUNKS_Y; ci++) {
        const cx = ci % CHUNKS_X;
        const cy = Math.floor(ci / CHUNKS_X);
        const vis = cx * cs <= maxTX && (cx + 1) * cs - 1 >= minTX && cy * cs <= maxTY && (cy + 1) * cs - 1 >= minTY;
        if (vis) chunkGround(ci).visible = true;
        else if (chunkGfx[ci]) chunkGfx[ci].visible = false;
    }
    updateDecals();

    // street layer: vehicles (sprites), peds and the player (pooled sprites)
    spriteCount = 0;
    const street = dyn.street;
    if (fallbackDrawn) street.clear();
    fallbackDrawn = false;
    const air = layers.air;
    for (const s of sprites) s.visible = false;
    for (const c of cars) {
        if (!isOnScreen(c.x, c.y, 160)) continue;
        const skin = skinOf(c);
        if (skin) {
            const s = carSprite();
            s.visible = true;
            s.texture = textureFor(bodyOf(c, skin));
            s.position.set(c.x, c.y);
            s.rotation = c.angle + Math.PI / 2;
            s.width = skin.dw;
            s.height = skin.dh;
            s.alpha = c.sink > 0 ? 1 - 0.45 * Math.min(1, c.sink) : 1;
            const target = c.airborne ? air : streetCars;
            if (s.parent !== target) target.addChild(s);
        } else {
            fallbackDrawn = true;
            street
                .rect(c.x - c.spec.w / 2, c.y - 10, c.spec.w, 20)
                .fill(c.color)
                .stroke({ width: 2, color: INK });
        }
    }
    pedPool.begin();
    for (const p of peds) if (isOnScreen(p.x, p.y, 40)) drawPed(p.x, p.y, p.angle, p.color, p.skin || '#fed7aa');
    if (!player.inCar && player.deadTimer <= 0) drawPed(player.x, player.y, player.angle, HAZARD, '#f1c9a0');
    pedPool.end();

    // projectiles and particles
    bulletPool.begin();
    for (const b of bullets) bulletPool.dot(b.x, b.y, b.explosive ? 5 : 2.5, b.explosive ? 0xff7a1a : 0xffe27a);
    bulletPool.end();
    particlePool.begin();
    for (let i = 0; i < particles.count; i++) {
        const px = particles.x[i];
        const py = particles.y[i];
        if (!isOnScreen(px, py, 20)) continue;
        const frac = Math.max(0, particles.life[i] / particles.maxLife[i]);
        particlePool.dot(
            px,
            py,
            Math.max(0.6, particles.size[i] * (0.5 + frac * 0.5)),
            tintOf(colorStr[particles.color[i]]),
            Math.min(1, frac * 1.5)
        );
    }
    particlePool.end();

    const t1 = performance.now();
    drawBuildings(shakeX, shakeY, minTX, maxTX, minTY, maxTY);
    const t2 = performance.now();
    app.renderer.render(app.stage);
    const t3 = performance.now();
    pixiStats.build += (t1 - t0 - pixiStats.build) * 0.1;
    pixiStats.buildings += (t2 - t1 - pixiStats.buildings) * 0.1;
    pixiStats.draw += (t3 - t2 - pixiStats.draw) * 0.1;
    drawRadar(performance.now() * 0.001);
}
