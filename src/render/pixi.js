import { Application, BitmapText, Color, Container, Graphics, Sprite, Texture, TilingSprite } from 'pixi.js';
import { MAP_SIZE, PED_KNOCKDOWN_T, TILE } from '../config.js';
import { LANDMARKS } from '../city.js';
import { bullets } from '../ecs/world.js';
import { drawFoliageGround } from '../foliage.js';
import { GRIME } from '../grime.js';
import { drawRadar } from '../minimap.js';
import { HAZARD, INK, ROUTE, WATER } from '../palette.js';
import {
    drawCharacter,
    drawDangerChevrons,
    drawExportBoard,
    drawFirePool,
    drawGroundTile,
    drawLawProps,
    drawNavigationArrows,
    drawPayphone,
    drawPickup
} from '../render.js';
import { drawBridgeRails, overlayTiles } from '../render-river.js';
import {
    camera,
    exportBoard,
    firePools,
    floatingTexts,
    foliageGrid,
    mapGrid,
    mission,
    payphones,
    peds,
    pickups,
    player,
    roadblocks,
    spikeStrips,
    view,
    cutscene
} from '../state.js';
import { barrierDirty } from '../world/barriers.js';
import { tileDirty, worldOverlay } from '../world/grid.js';
import { drawScar } from './scars.js';
import { CHUNKS_X, CHUNK_PX, chunks } from '../world/chunks.js';
import { colorStr } from '../world/colors.js';
import { ANGLE_STEP, DT, RING, ring, ringStart } from '../world/decals.js';
import { PF, particles } from '../world/pools.js';
import { worldClock } from '../sim/worldclock.js';
import { MiniPool, canvasTexture, drawRegion, makeCanvas } from './bake.js';
import { CarLayer } from './cars.js';
import { GarageView } from './garages.js';
import { PAGE_PX, PageCache } from './decalpages.js';
import { LAYERS, createLayers } from './layers.js';
import { Cctv } from './cctv.js';
import { Hud } from './hud.js';
import { Lighting } from './light.js';
import { Shockwave } from './shock.js';
import { cctvView, inCctv, seen } from './views.js';
import { Weather } from './weather.js';
import { ParticlePool, SHAPE, particleFrames } from './particlepool.js';
import { RiverFx } from './riverfx.js';
import { Scene } from './scene.js';

// Pixi v8 backend, selected with ?renderer=pixi. It draws the same simulation state as the Canvas renderer and reuses
// its art: ground and decals are baked onto page canvases with the Canvas routines, vehicles/characters/props are
// sprites or small re-drawn canvases, buildings and canopies are textured quads and sprites in painter's order.
// Not yet: lighting (PR 13) and the water animation.
const WORLD_LAYERS = new Set([
    'water',
    'ground',
    'decals',
    'wet',
    'groundProps',
    'street',
    'deck',
    'upper',
    'projectiles',
    'particles',
    'air'
]);
const GROUND_TILES = 4; // a ground page is 4 x 4 tiles
const GROUND_PX = GROUND_TILES * TILE;
const GROUND_RES = 0.75; // canvas px per world px for ground pages
// Page keys are packed as row * PAGES_STRIDE + col, so the page grid must fit the stride on both axes.
const PAGES_STRIDE = 64;
if (Math.ceil(MAP_SIZE / GROUND_TILES) > PAGES_STRIDE)
    throw new Error(`MAP_SIZE ${MAP_SIZE} needs more than ${PAGES_STRIDE} ground pages per axis`);
const DECAL_RES = 0.5;

let app;
let layers;
let world;
let scene;
let carLayer;
let walkers;
let upperLv = []; // per stacked level (1+): { slab, items, walkers, shadows, bodies } groups on the 'upper' layer
let upperItems = []; // pickup pools for those floors
let garageView;
let bulletPool;
let discPool;
let squarePool;
let ringPool;
let itemMini;
let bigMini;
let missionRing;
let missionRings = []; // one Graphics per stacked floor, so a roof target draws above its slab
let paper;
const overlay = { law: null };
let hud;
let lighting;
let rainfx;
let riverfx;
let shock;
let cctv;
// world rects the cameras can see this frame, [main] or [main, cctv]
const mainRect = { x0: 0, x1: 0, y0: 0, y1: 0 };
const cctvRect = { x0: 0, x1: 0, y0: 0, y1: 0 };
const oneView = [mainRect];
const twoViews = [mainRect, cctvRect];
const textPool = [];
const pedSprites = [];
// phones get a smaller cache: 40 pages cover a portrait view at the lowest zoom with room to spare
const COARSE = typeof matchMedia !== 'undefined' && matchMedia('(any-pointer: coarse)').matches;
const groundPages = new PageCache(COARSE ? 40 : 90);
const decalPages = new PageCache(40);
let seenBarrierDirty = 0;
let seenTileDirty = 0;
const dirtyDecal = new Set();
const seenWrites = new Uint32Array(chunks.decalCount.length);
const tintCache = new Map();
const tintOf = (css) => {
    let t = tintCache.get(css);
    if (t === undefined) tintCache.set(css, (t = new Color(css).toNumber()));
    return t;
};

export const pixiStats = { build: 0, scene: 0, draw: 0, calls: 0 };
if (typeof window !== 'undefined') window.__pixiStats = pixiStats;

// Dev only: draw calls issued by the last frame (window.__pixiStats.calls), to measure batching changes
let calls = 0;
function countDrawCalls(gl) {
    for (const fn of ['drawElements', 'drawElementsInstanced', 'drawArrays']) {
        const orig = gl[fn].bind(gl);
        gl[fn] = (...a) => {
            calls++;
            return orig(...a);
        };
    }
}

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
    // dynamic bitmap fonts rasterise glyphs once: the web font has to be ready or they would keep the fallback face
    await document.fonts?.load('700 24px "Barlow Condensed"').catch(() => {});
    if (import.meta.env.DEV) countDrawCalls(app.renderer.gl);
    pixiStats.renderer = app.renderer.name?.replace('Renderer', '').toLowerCase() || 'webgl';
    app.canvas.style.pointerEvents = 'none';
    app.canvas.style.position = 'absolute';
    app.canvas.style.inset = '0';
    wrapper.insertBefore(app.canvas, gameCanvas);
    world = new Container({ isRenderGroup: true });
    app.stage.addChild(world);
    layers = createLayers(Container, app.stage);
    for (const name of LAYERS) if (WORLD_LAYERS.has(name)) world.addChild(layers[name]);
    // everything but the paper grain and the HUD sits under one root, so the shockwave filter warps the picture only
    const sceneRoot = new Container();
    sceneRoot.addChild(world, layers.screen, layers.light, layers.weather);
    app.stage.addChildAt(sceneRoot, 0);
    shock = new Shockwave(sceneRoot);

    // particles and bullets: frames of one canvas (a canvas source re-uploads itself after a WebGL context restore;
    // a generateTexture RenderTexture would come back empty)
    const fr = particleFrames();
    const mapPx = MAP_SIZE * TILE;
    bulletPool = new ParticlePool(layers.projectiles, fr.disc, mapPx);
    discPool = new ParticlePool(layers.particles, fr.disc, mapPx);
    squarePool = new ParticlePool(layers.particles, fr.square, mapPx);
    ringPool = new ParticlePool(layers.particles, fr.ring, mapPx);

    // the river barge and the bascule leaves are created BEFORE the walkers, so riders draw on top of the deck
    riverfx = new RiverFx(layers);
    walkers = layers.street.addChild(new Container());
    const shadows = layers.street.addChild(new Container());
    const carBodies = layers.street.addChild(new Container());
    const fallback = carBodies.addChild(new Graphics());
    // stacked floors mirror the street's order: walkers, then car shadows, then car bodies
    // (one group per level, drawn in order: a roof slab covers the cars on the floor below it)
    upperLv = [];
    upperItems = [];
    for (let level = 1; level <= 2; level++) {
        const root = layers.upper.addChild(new Container());
        const slab = root.addChild(new Container());
        const items = root.addChild(new Container());
        upperLv[level] = {
            root,
            slab,
            items,
            walkers: root.addChild(new Container()),
            shadows: root.addChild(new Container()),
            bodies: root.addChild(new Container())
        };
        upperItems[level] = new MiniPool(items, 112);
    }
    carLayer = new CarLayer(carBodies, shadows, layers.air, fallback, upperLv, riverfx.riders);
    garageView = new GarageView(upperLv, layers.deck, layers.groundProps);
    itemMini = new MiniPool(layers.groundProps, 112);
    bigMini = new MiniPool(layers.groundProps, 260);
    missionRing = layers.groundProps.addChild(new Graphics());
    missionRings = [missionRing];
    for (let level = 1; level <= 2; level++) missionRings[level] = upperLv[level].items.addChild(new Graphics());
    lighting = new Lighting(app.renderer, layers.light, world);
    rainfx = new Weather(layers);
    scene = new Scene(layers.screen, lighting.glowRoot, layers.decals);
    hud = new Hud(layers.uiWorld);
    cctv = new Cctv(layers.uiWorld, app.renderer, world);

    paper = new TilingSprite({ texture: canvasTexture(GRIME.paper), width: view.w, height: view.h });
    paper.alpha = 0.9;
    layers.paper.addChild(paper);
    return app;
}

// --- GROUND: 4 x 4 tile pages, baked once with the Canvas tile routines ---
function bakeGround(px, py) {
    const tx0 = px * GROUND_TILES;
    const ty0 = py * GROUND_TILES;
    const x0 = tx0 * TILE;
    const y0 = ty0 * TILE;
    const size = (GROUND_PX + 2) * GROUND_RES;
    const canvas = makeCanvas(size, size);
    overlayTiles.length = 0;
    drawRegion(canvas, x0, y0, GROUND_RES, (g) => {
        const foliage = [];
        for (let ty = ty0; ty < Math.min(MAP_SIZE, ty0 + GROUND_TILES); ty++)
            for (let tx = tx0; tx < Math.min(MAP_SIZE, tx0 + GROUND_TILES); tx++) {
                drawGroundTile(tx, ty, mapGrid[ty][tx], tx * TILE, ty * TILE, 0, 0, null);
                const scar = worldOverlay.get(ty * MAP_SIZE + tx);
                if (scar) drawScar(g, scar, tx * TILE, ty * TILE);
                const fl = foliageGrid.get(ty * MAP_SIZE + tx);
                if (fl) foliage.push(...fl);
            }
        drawFoliageGround(g, foliage);
    });
    const sprites = [];
    const add = (cv, layer) => {
        const sp = new Sprite(canvasTexture(cv, true));
        sp.position.set(x0, y0);
        sp.scale.set(1 / GROUND_RES);
        layer.addChild(sp);
        sprites.push(sp);
    };
    add(canvas, layers.ground);
    if (overlayTiles.length) {
        // bridge guard-rails stand taller than a deck car: their own sprite on the deck layer
        const rails = makeCanvas(size, size);
        const tiles = overlayTiles.slice();
        drawRegion(rails, x0, y0, GROUND_RES, (g) => {
            for (let i = 0; i < tiles.length; i += 2) drawBridgeRails(g, tiles[i], tiles[i + 1]);
        });
        add(rails, layers.deck);
    }
    overlayTiles.length = 0;
    return {
        sprites,
        shown: true,
        destroy: () => sprites.forEach((s) => s.destroy({ texture: true, textureSource: true }))
    };
}

// Pages outside the view are hidden (visible flips only when a page crosses the edge, so the render group is not
// rebuilt every frame) and an idle page's GPU copy can be reclaimed; canvas sources re-upload when shown again.
function cullPages(cache, size, originOf, rects) {
    for (const [key, page] of cache.map) {
        const [ox, oy] = originOf(key);
        let show = false;
        for (const r of rects) if (ox < r.x1 && ox + size > r.x0 && oy < r.y1 && oy + size > r.y0) show = true;
        if (show === (page.shown !== false)) continue;
        page.shown = show;
        for (const sp of page.sprites || [page.sprite]) sp.visible = show;
    }
}

function updateGround(rects) {
    // A barrier broke (or healed): drop the ground page that bakes its tile so the fence / gate arm is re-drawn.
    // This is the only dynamic thing about the lot art - no per-frame draw is added anywhere.
    if (seenBarrierDirty !== barrierDirty.version) {
        seenBarrierDirty = barrierDirty.version;
        for (let i = 0; i < barrierDirty.n; i++) {
            const tile = barrierDirty.tiles[i];
            const btx = tile % MAP_SIZE;
            const bty = (tile / MAP_SIZE) | 0;
            const key = Math.floor(bty / GROUND_TILES) * PAGES_STRIDE + Math.floor(btx / GROUND_TILES);
            groundPages.delete(key);
        }
        barrierDirty.n = 0;
    }
    // A world scar changed tiles: re-bake only the pages that hold them
    if (seenTileDirty !== tileDirty.version) {
        seenTileDirty = tileDirty.version;
        for (const i of tileDirty.tiles) {
            const key =
                Math.floor(Math.floor(i / MAP_SIZE) / GROUND_TILES) * PAGES_STRIDE +
                Math.floor((i % MAP_SIZE) / GROUND_TILES);
            groundPages.delete(key);
        }
    }
    // Pages outside every view are hidden rather than re-baked (render-group friendly)
    cullPages(
        groundPages,
        GROUND_PX,
        (key) => [(key % PAGES_STRIDE) * GROUND_PX, Math.floor(key / PAGES_STRIDE) * GROUND_PX],
        rects
    );
    let budget = 8;
    for (const r of rects) {
        const minTY = Math.max(0, Math.floor(r.y0 / TILE));
        const maxTY = Math.min(MAP_SIZE - 1, Math.floor(r.y1 / TILE));
        const minTX = Math.max(0, Math.floor(r.x0 / TILE));
        const maxTX = Math.min(MAP_SIZE - 1, Math.floor(r.x1 / TILE));
        for (let py = Math.floor(minTY / GROUND_TILES); py <= Math.floor(maxTY / GROUND_TILES); py++)
            for (let px = Math.floor(minTX / GROUND_TILES); px <= Math.floor(maxTX / GROUND_TILES); px++) {
                const key = py * PAGES_STRIDE + px;
                if (!groundPages.has(key) && budget-- <= 0) continue; // spread first-sight bakes over a few frames
                groundPages.touch(key, () => bakeGround(px, py));
            }
    }
}

// --- DECALS: 512 px world pages on small canvases, drawn with the same code as the Canvas renderer ---
const decalKey = (px, py) => py * 4096 + px;
function bakeDecals(page, px, py) {
    const ox = px * PAGE_PX;
    const oy = py * PAGE_PX;
    drawRegion(page.canvas, ox, oy, DECAL_RES, (g) => {
        for (let ci = 0; ci < chunks.decalCount.length; ci++) {
            const cnt = chunks.decalCount[ci];
            if (!cnt) continue;
            const cx = (ci % CHUNKS_X) * CHUNK_PX;
            const cy = Math.floor(ci / CHUNKS_X) * CHUNK_PX;
            if (
                cx + CHUNK_PX + 128 < ox ||
                cx - 128 > ox + PAGE_PX ||
                cy + CHUNK_PX + 128 < oy ||
                cy - 128 > oy + PAGE_PX
            )
                continue;
            const start = ringStart(ci);
            for (let k = 0; k < cnt; k++) {
                const i = ci * RING + ((start + k) % RING);
                const type = ring.type[i];
                if (type === DT.NONE || type === DT.CORPSE_HEAD) continue;
                const dx = cx + ring.lx[i];
                const dy = cy + ring.ly[i];
                if (dx < ox - 40 || dx > ox + PAGE_PX + 40 || dy < oy - 40 || dy > oy + PAGE_PX + 40) continue;
                const size = ring.size[i];
                g.save();
                g.translate(dx, dy);
                g.rotate(ring.angle[i] * ANGLE_STEP);
                if (type === DT.CORPSE) {
                    const j = ci * RING + ((start + k + 1) % RING);
                    const head = k + 1 < cnt && ring.type[j] === DT.CORPSE_HEAD ? colorStr[ring.color[j]] : '#fed7aa';
                    GRIME.drawCorpse(g, size, colorStr[ring.color[i]], head);
                } else if (type === DT.SCRAPE) {
                    g.fillStyle = 'rgba(226, 218, 196, 0.3)';
                    g.fillRect(-size, -0.8, size * 2, 1.6);
                } else if (type === DT.SKID) {
                    g.fillStyle = 'rgba(20, 19, 15, 0.30)';
                    g.fillRect(-size, -2.5, size * 2, 5);
                } else {
                    g.fillStyle = colorStr[ring.color[i]];
                    g.beginPath();
                    g.arc(0, 0, size, 0, Math.PI * 2);
                    g.fill();
                }
                g.restore();
            }
        }
    });
    page.sprite.texture.source.update();
}

function updateDecals(rects) {
    cullPages(decalPages, PAGE_PX, (key) => [(key % 4096) * PAGE_PX, Math.floor(key / 4096) * PAGE_PX], rects);
    for (let ci = 0; ci < seenWrites.length; ci++) {
        if (seenWrites[ci] === ring.writes[ci]) continue;
        seenWrites[ci] = ring.writes[ci];
        const cx = (ci % CHUNKS_X) * CHUNK_PX;
        const cy = Math.floor(ci / CHUNKS_X) * CHUNK_PX;
        for (let py = Math.floor((cy - 128) / PAGE_PX); py <= Math.floor((cy + CHUNK_PX + 128) / PAGE_PX); py++)
            for (let px = Math.floor((cx - 128) / PAGE_PX); px <= Math.floor((cx + CHUNK_PX + 128) / PAGE_PX); px++)
                dirtyDecal.add(decalKey(Math.max(0, px), Math.max(0, py)));
    }
    if (!dirtyDecal.size && decalPages.size === 0 && !anyDecals()) return;
    let budget = 3;
    for (const r of rects)
        for (let py = Math.floor(Math.max(0, r.y0) / PAGE_PX); py <= Math.floor(r.y1 / PAGE_PX); py++)
            for (let px = Math.floor(Math.max(0, r.x0) / PAGE_PX); px <= Math.floor(r.x1 / PAGE_PX); px++) {
                const key = decalKey(px, py);
                const fresh = !decalPages.has(key);
                if ((fresh || dirtyDecal.has(key)) && budget-- <= 0) continue;
                const page = decalPages.touch(key, () => {
                    const canvas = makeCanvas(PAGE_PX * DECAL_RES, PAGE_PX * DECAL_RES);
                    const sprite = new Sprite(canvasTexture(canvas, true));
                    sprite.position.set(px * PAGE_PX, py * PAGE_PX);
                    sprite.scale.set(1 / DECAL_RES);
                    layers.decals.addChild(sprite);
                    return { canvas, sprite, destroy: () => sprite.destroy({ texture: true, textureSource: true }) };
                });
                if (fresh || dirtyDecal.has(key)) {
                    bakeDecals(page, px, py);
                    dirtyDecal.delete(key);
                }
            }
}
let anyFlag = false;
function anyDecals() {
    if (anyFlag) return true;
    for (let i = 0; i < ring.writes.length; i++) if (ring.writes[i]) return (anyFlag = true);
    return false;
}

// --- CHARACTERS: one small baked texture per look and walk frame, rotated into place ---
const charTex = new PageCache(900);
const CELL = 48;
function characterTexture(key, draw) {
    return charTex.touch(key, () => {
        const canvas = makeCanvas(CELL, CELL);
        drawRegion(canvas, -CELL / 2, -CELL / 2, 1, draw);
        const tex = canvasTexture(canvas, false);
        return { tex, destroy: () => tex.destroy(true) };
    }).tex;
}
let pedUsed = 0;
function drawWalker(x, y, angle, key, draw, knockdownT = 0, level = 0) {
    let sp = pedSprites[pedUsed];
    if (!sp) {
        sp = pedSprites[pedUsed] = new Sprite(Texture.EMPTY);
        sp.anchor.set(0.5);
        walkers.addChild(sp);
    }
    const parent = (level > 0 && upperLv[level]?.walkers) || walkers;
    if (sp.parent !== parent) parent.addChild(sp);
    pedUsed++;
    sp.visible = true;
    sp.texture = characterTexture(key, draw);
    sp.position.set(x, y);
    // Knocked down (PR 15): topple sideways, squash flat and flash — no new art, just the same sprite transformed
    const k = knockdownT > 0 ? Math.min(1, knockdownT / PED_KNOCKDOWN_T) : 0;
    sp.rotation = angle + 0.9 * k;
    sp.scale.set(1 + 0.3 * k, 1 - 0.35 * k);
    sp.tint = k > 0 ? 0xffc0b0 : 0xffffff;
}
const FRAMES = 12;
const bucket = (cycle) => Math.floor(((((cycle / 6.28318) % 1) + 1) % 1) * FRAMES);

function updateWalkers(halfW, halfH) {
    pedUsed = 0;
    for (const p of peds) {
        if ((Math.abs(p.x - camera.x) > halfW || Math.abs(p.y - camera.y) > halfH) && !inCctv(p.x, p.y, 48)) continue;
        if (p.onBarge && riverfx.underSpan(p.x, p.y)) continue; // aboard the barge beneath an overpass: hidden by the deck
        const mv = Math.hypot(p.x - (p._px ?? p.x), p.y - (p._py ?? p.y));
        p._px = p.x;
        p._py = p.y;
        p._ph = (p._ph || 0) + mv * 0.075;
        const moving = mv > 0.05;
        const skin = p.skin || '#fed7aa';
        const b = bucket(p._ph);
        const salt = ((p.x * 7) | 0) & 3;
        const key = `n|${p.color}|${skin}|${p.hair}|${moving ? b : -1}|${p.hair ? 0 : salt}`;
        drawWalker(
            p.x,
            p.y,
            p.angle,
            key,
            () => drawCharacter(0, 0, 0, p.color, skin, (b / FRAMES) * 6.28318, false, moving, salt, p.hair),
            p.knockdownT,
            p.level
        );
    }
    if (!player.inCar && player.deadTimer <= 0 && !(player.onBarge && riverfx.underSpan(player.x, player.y))) {
        const moving = player.walkCycle !== player._lastWC;
        player._lastWC = player.walkCycle;
        const b = bucket(player.walkCycle);
        const armed = player.weaponIdx > 0 && !player.lowReady; // visual-only: holstered indoors, weaponIdx untouched
        drawWalker(
            player.x,
            player.y,
            player.angle,
            `p|${moving ? b : -1}|${armed}`,
            () => drawCharacter(0, 0, 0, HAZARD, '#f1c9a0', (b / FRAMES) * 6.28318, true, moving),
            0,
            player.level
        );
    }
    for (let i = pedUsed; i < pedSprites.length; i++) {
        if (!pedSprites[i].visible) break;
        pedSprites[i].visible = false;
    }
}

// --- ITEMS: payphones, export board, pickups, mission ring: small canvases redrawn in place ---
function updateItems(nowSec, halfW, halfH) {
    itemMini.begin();
    bigMini.begin();
    for (const m of upperItems) m?.begin();
    const near = (o) => (Math.abs(o.x - camera.x) < halfW && Math.abs(o.y - camera.y) < halfH) || inCctv(o.x, o.y, 48);
    for (const ph of payphones) if (near(ph)) itemMini.draw(ph.x, ph.y, () => drawPayphone(ph, nowSec));
    for (const pk of pickups)
        if (near(pk)) (upperItems[pk.level] ?? itemMini).draw(pk.x, pk.y, () => drawPickup(pk, nowSec), 96);
    for (const f of firePools) if (near(f)) itemMini.draw(f.x, f.y, () => drawFirePool(f, nowSec), 110);
    const eb = LANDMARKS.exportBoard;
    if (eb && exportBoard && near(eb)) bigMini.draw(eb.x, eb.y, () => drawExportBoard());
    itemMini.end();
    bigMini.end();
    for (const m of upperItems) m?.end();

    for (const g of missionRings) g?.clear();
    if (mission.active) {
        const col = mission.kind === 'kill' ? ROUTE : HAZARD;
        const drop = mission.type === 'deliver_vehicle' || mission.type === 'tow_vehicle';
        const r = (drop ? 95 : 34) + Math.sin(nowSec * 6) * 4;
        const level = mission.targetLevel ?? 0;
        const g = missionRings[level] ?? missionRings[0];
        const ghost = level !== (player.level ?? 0); // the player is on another floor: draw a faint marker instead
        const alpha = ghost ? 0.22 : 1;
        if (g) {
            g.circle(mission.targetX, mission.targetY, r).fill({ color: col, alpha: 0.16 * alpha });
            g.circle(mission.targetX, mission.targetY, r).stroke({ width: 8, color: INK, alpha });
            g.circle(mission.targetX, mission.targetY, r).stroke({ width: 5, color: col, alpha });
        }
    }
    // spike strips and roadblock props: a screen-sized canvas, only while there are any in the world
    if (spikeStrips.length > 0 || roadblocks.length > 0) {
        const s = 0.75;
        const w = Math.ceil(halfW * 2 * s);
        const h = Math.ceil(halfH * 2 * s);
        if (!overlay.law || overlay.law.canvas.width !== w || overlay.law.canvas.height !== h) {
            overlay.law?.sprite.destroy({ texture: true, textureSource: true });
            const canvas = makeCanvas(w, h);
            const sprite = new Sprite(canvasTexture(canvas, true));
            layers.groundProps.addChild(sprite);
            overlay.law = { canvas, sprite };
        }
        const o = overlay.law;
        drawRegion(o.canvas, camera.x - halfW, camera.y - halfH, s, () => drawLawProps(nowSec, halfW, halfH));
        o.sprite.texture.source.update();
        o.sprite.position.set(camera.x - halfW, camera.y - halfH);
        o.sprite.scale.set(1 / s);
        o.sprite.visible = true;
    } else if (overlay.law) overlay.law.sprite.visible = false;
}

// --- HUD: nav arrows and danger chevrons are pooled sprites of baked glyphs (render/hud.js) ---
function updateHud(shakeX, shakeY, nowSec) {
    hud.begin();
    if (cutscene.active) return hud.end(); // the letterbox owns the screen: no nav arrows or chevrons
    drawNavigationArrows(shakeX, shakeY, hud.out);
    drawDangerChevrons(shakeX, shakeY, nowSec, hud.out);
    hud.end();
}

// --- FLOATING TEXT ---
function updateTexts(shakeX, shakeY) {
    const n = floatingTexts.count;
    while (textPool.length < n) {
        const t = new BitmapText({
            text: '',
            style: {
                fontFamily: 'Barlow Condensed',
                fontWeight: '700',
                fontSize: 24,
                fill: '#ffffff',
                stroke: { color: INK, width: 5 }
            }
        });
        t.anchor.set(0.5);
        layers.uiWorld.addChild(t);
        textPool.push(t);
    }
    for (let i = 0; i < textPool.length; i++) {
        const t = textPool[i];
        if (i >= n) {
            t.visible = false;
            continue;
        }
        t.visible = true;
        const txt = floatingTexts.text[i];
        if (t.text !== txt) t.text = txt;
        const fill = colorStr[floatingTexts.color[i]];
        if (t.style.fill !== fill) t.style.fill = fill;
        t.scale.set(floatingTexts.scale[i] || 1);
        t.alpha = Math.min(1, Math.max(0, floatingTexts.life[i] / floatingTexts.maxLife[i]) * 3);
        t.position.set(
            (floatingTexts.x[i] - camera.x) * camera.zoom + view.w * 0.5 + shakeX,
            (floatingTexts.y[i] - camera.y) * camera.zoom + view.h * 0.5 + shakeY
        );
    }
}

export function renderPixi() {
    const t0 = performance.now();
    const w = view.w;
    const h = view.h;
    if (app.screen.width !== w || app.screen.height !== h || app.renderer.resolution !== view.dpr) {
        app.renderer.resize(w, h, view.dpr);
        paper.width = w;
        paper.height = h;
        lighting.resize(w, h);
        shock.resize(w, h);
    }
    const nowSec = performance.now() * 0.001;
    worldClock.update();
    lighting.begin();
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

    mainRect.x0 = camera.x - halfW;
    mainRect.x1 = camera.x + halfW;
    mainRect.y0 = camera.y - halfH;
    mainRect.y1 = camera.y + halfH;
    const cctvOn = cctv.pick(nowSec);
    if (cctvOn) {
        const hw = cctvView.w / 2 / cctvView.zoom + TILE;
        const hh = cctvView.h / 2 / cctvView.zoom + TILE;
        cctvRect.x0 = cctvView.x - hw;
        cctvRect.x1 = cctvView.x + hw;
        cctvRect.y0 = cctvView.y - hh;
        cctvRect.y1 = cctvView.y + hh;
    }
    const views = cctvOn ? twoViews : oneView;
    updateGround(views);
    updateDecals(views);
    updateItems(nowSec, halfW, halfH);
    updateWalkers(halfW, halfH);
    garageView.update(player.inCar ? player.inCar.level : player.level, player.x, player.y);
    carLayer.update(nowSec);
    riverfx.update(nowSec);

    bulletPool.begin();
    for (const b of bullets) {
        if (b.lob) {
            // thrown weapon: a dark disc lifted by its arc height, with a burning / olive core
            const lift = b.y - (b.z || 0) * 0.6;
            const k = (5 * (1 + (b.z || 0) / 70)) / SHAPE.discR;
            bulletPool.put(b.x, lift, k, k, 0x14130f, 1);
            bulletPool.put(b.x, lift, k * 0.7, k * 0.7, b.weapon === 4 ? 0xff8a2a : 0x4d7c0f, 1);
            continue;
        }
        if (b.flame) {
            bulletPool.put(b.x, b.y, 4 / SHAPE.discR, 4 / SHAPE.discR, b.life > 0.09 ? 0xffd400 : 0xff8a2a, 0.85);
            continue;
        }
        if (b.explosive) {
            bulletPool.put(b.x, b.y, 6.5 / SHAPE.discR, 6.5 / SHAPE.discR, 0x14130f, 1);
            bulletPool.put(b.x, b.y, 5.5 / SHAPE.discR, 5.5 / SHAPE.discR, 0xd23a2a, 1);
        } else bulletPool.put(b.x, b.y, 3 / SHAPE.discR, 3 / SHAPE.discR, 0x14130f, 1);
    }
    bulletPool.end();
    discPool.begin();
    squarePool.begin();
    ringPool.begin();
    for (let i = 0; i < particles.count; i++) {
        const frac = particles.life[i] / particles.maxLife[i];
        const px = particles.x[i];
        const py = particles.y[i];
        if (!seen(px, py, 20)) continue;
        const size = particles.size[i];
        const flags = particles.flags[i];
        const alpha = Math.max(0, frac);
        const tint = tintOf(colorStr[particles.color[i]]);
        if (flags & PF.RING) {
            const k = (size + (1 - frac) * particles.grow[i]) / SHAPE.ringR;
            ringPool.put(px, py, k, k, tint, alpha);
        } else if (flags & PF.SQUARE) {
            const k = size / SHAPE.squareW;
            squarePool.put(px, py, k, k, tint, alpha);
        } else {
            const k = size / SHAPE.discR;
            discPool.put(px, py, k, k, tint, alpha);
        }
    }
    discPool.end();
    squarePool.end();
    ringPool.end();

    const t1 = performance.now();
    scene.update(shakeX, shakeY, minTX, maxTX, minTY, maxTY, nowSec);
    updateTexts(shakeX, shakeY);
    updateHud(shakeX, shakeY, nowSec);
    paper.tilePosition.set(-(camera.x * camera.zoom) % 256, -(camera.y * camera.zoom) % 256);
    lighting.gather(nowSec);
    shock.update(world);
    rainfx.update(nowSec, worldClock.ambient);
    lighting.render();
    cctv.render(nowSec, { px: world.x, py: world.y, scale: world.scale.x, pvx: world.pivot.x, pvy: world.pivot.y });
    const t2 = performance.now();
    calls = 0;
    app.renderer.render(app.stage);
    pixiStats.calls = calls;
    const t3 = performance.now();
    pixiStats.build += (t1 - t0 - pixiStats.build) * 0.1;
    pixiStats.scene += (t2 - t1 - pixiStats.scene) * 0.1;
    pixiStats.draw += (t3 - t2 - pixiStats.draw) * 0.1;
    if (!cutscene.active) drawRadar(nowSec);
}
