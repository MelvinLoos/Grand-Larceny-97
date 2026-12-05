import { DIR_VECS, LANDMARKS, bayByTile, isOnScreen, isRoadCell } from './city.js';
import {
    MAP_SIZE,
    DANGER_MAX_COUNT,
    DANGER_MAX_ETA,
    DANGER_MAX_MISS,
    DANGER_MIN_SPEED,
    METERS_PER_PX,
    PHONE_RING_PERIOD,
    PHONE_RING_ON,
    TILE,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_ROAD_H,
    T_ROAD_V,
    T_RAMP,
    T_ROAD_X,
    T_WATER
} from './config.js';
import { D_DOWNTOWN, D_HARBOR, D_MIDTOWN, D_PARKSIDE, districtAtTile, groundAt } from './districts.js';
import { BILLBOARDS } from './world/plan.js';
import { isArterialRoad } from './world/roadclass.js';
import { barriersAt } from './world/barriers.js';
// The drawing context of the routine being baked: these Canvas 2D routines are art generators for the Pixi renderer and
// only ever run onto offscreen canvases (see render/bake.js)
let ctx = null;
export function withCtx(c, fn) {
    const prev = ctx;
    ctx = c;
    try {
        return fn();
    } finally {
        ctx = prev;
    }
}
import { GRIME } from './grime.js';
import { drawBridgeDeck, drawRampTile, drawTileBarriers, drawWaterDecor, isRampCell } from './render-river.js';
import { LANDMARK_INTERIORS, SHELL, shopRectAW, shopToWorld } from './interiors.js';
import { drawSafehouseFloor } from './render/safehouse.js';
import {
    CURB,
    APRON,
    apron as apronKind,
    apronGroup,
    apronSide as apronEdge,
    curb as curbKind,
    curbSide as curbEdge
} from './world/grid.js';
import { BAY_INFO } from './shops.js';
import { skinOf } from './vehicles.js';
import { HAZARD, INK, PAPER, PARK, PHONE, ROUTE, STREETS_H, STREETS_V, WATER, shade } from './palette.js';
import {
    bays,
    bldgMeta,
    camera,
    cars,
    exportBoard,
    mapGrid,
    mission,
    payphones,
    player,
    roadblocks,
    spikeStrips,
    view
} from './state.js';

// --- 2.5D PERSPECTIVE RENDERER ---
export function worldToScreen(wx, wy, shakeX, shakeY) {
    return {
        x: (wx - camera.x) * camera.zoom + view.w * 0.5 + shakeX,
        y: (wy - camera.y) * camera.zoom + view.h * 0.5 + shakeY
    };
}

function tileCanvas(draw) {
    const c = document.createElement('canvas');
    c.width = c.height = 144;
    draw(c.getContext('2d'));
    return c;
}
let _brick = null;
function brickTile() {
    return (_brick ||= tileCanvas((g) => {
        g.fillStyle = '#8b5a45';
        g.fillRect(0, 0, 144, 144);
        g.strokeStyle = 'rgba(20, 19, 15, 0.35)';
        g.lineWidth = 2;
        for (let row = 0; row < 8; row++) {
            const yy = row * 18;
            g.beginPath();
            g.moveTo(0, yy);
            g.lineTo(144, yy);
            for (let xx = row % 2 ? 0 : 18; xx < 144; xx += 36) {
                g.moveTo(xx, yy);
                g.lineTo(xx, yy + 18);
            }
            g.stroke();
        }
        g.fillStyle = 'rgba(20, 19, 15, 0.16)'; // gutter down the middle
        g.fillRect(0, 66, 144, 12);
        g.drawImage(GRIME.walk[1], 0, 0, 144, 144);
    }));
}
// Yellow/black hazard stripes across the doorway, straddling the bay edge and the apron
function drawHazardThreshold(x, y, bay) {
    const v = DIR_VECS[bay.dir];
    const th = 20;
    const rx = v.dx > 0 ? x + TILE - th : x;
    const ry = v.dy > 0 ? y + TILE - th : y;
    const w = v.dx === 0 ? TILE : th;
    const h = v.dy === 0 ? TILE : th;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx, ry, w, h);
    ctx.clip();
    ctx.fillStyle = HAZARD;
    ctx.fillRect(rx, ry, w, h);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 9;
    ctx.beginPath();
    for (let k = -h; k < w + h; k += 24) {
        ctx.moveTo(rx + k, ry + h);
        ctx.lineTo(rx + k + h, ry);
    }
    ctx.stroke();
    ctx.restore();
}

let _bayFloor = null;
function bayFloorTile() {
    return (_bayFloor ||= tileCanvas((g) => {
        g.fillStyle = '#2d2c2e';
        g.fillRect(0, 0, 144, 144);
        g.drawImage(GRIME.road[2], 0, 0, 144, 144);
        g.fillStyle = 'rgba(30, 22, 14, 0.4)';
        g.beginPath();
        g.ellipse(70, 80, 30, 18, 0.4, 0, Math.PI * 2);
        g.fill();
    }));
}

// Hospital ER (red/white) or precinct motor-pool (yellow/black) kerb painted on the apron tile edge that faces the
// compound building. Side follows DIR_VECS: 2 = west edge, 3 = north edge.
function drawKerbPaint(kind, side, x, y) {
    const hot = kind === CURB.ER ? ROUTE : kind === CURB.FIRE ? '#e5532b' : HAZARD;
    const band = 10;
    const step = band * 1.8;
    ctx.save();
    const vertical = side === 2;
    const n = TILE;
    for (let d = 0; d < n; d += step) {
        ctx.fillStyle = (Math.round(d / step) & 1) === 0 ? hot : INK;
        const len = Math.min(step, n - d);
        if (vertical) ctx.fillRect(x, y + d, band, len);
        else ctx.fillRect(x + d, y, len, band);
    }
    ctx.fillStyle = 'rgba(20, 19, 15, 0.35)';
    if (vertical) ctx.fillRect(x + band, y, 1.5, TILE);
    else ctx.fillRect(x, y + band, TILE, 1.5);
    ctx.restore();
}

// --- COMPOUND LOT ART (PR 13b) ---
// Painted straight into the 4x4-tile ground page by drawGroundTile, so the tarmac, stalls, stencils and hazard
// hatching cost exactly nothing per frame. Every edge shared with another tile of the same lot group is seamless (a
// 2x2 impound yard is one asphalt pad, never a concrete cross), and only a true outer edge gets the 16 px sidewalk
// rim. `mouth` (DIR_VECS) is the drive-out side: flush asphalt, no rim, no kerb.
const APRON_ASPHALT = '#34373d';
const APRON_CONCRETE = '#c9cbc6';
const APRON_RIM = 16;

function apronNeighbourGroup(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return 0;
    return apronGroup(apronKind[ty * MAP_SIZE + tx]);
}

// Three 4 px yellow bay lines and a yellow/black kerb block; the `openSide` (DIR_VECS) stays open toward the exit.
function drawStall(g, x0, y0, w, h, openSide) {
    g.fillStyle = HAZARD;
    const L = 4;
    if (openSide !== 3) g.fillRect(x0, y0, w, L); // N
    if (openSide !== 1) g.fillRect(x0, y0 + h - L, w, L); // S
    if (openSide !== 2) g.fillRect(x0, y0, L, h); // W
    if (openSide !== 0) g.fillRect(x0 + w - L, y0, L, h); // E
    const kx = openSide === 1 ? x0 : x0 + w - 14;
    const ky = openSide === 3 ? y0 : y0 + h - 14;
    g.fillStyle = INK;
    g.fillRect(kx, ky, 14, 14);
    g.fillStyle = HAZARD;
    for (let k = 0; k < 14; k += 6) g.fillRect(kx + k, ky, 3, 14);
}

function drawHazardHatch(g, x, y, w, h) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.fillStyle = HAZARD;
    g.fillRect(x, y, w, h);
    g.strokeStyle = INK;
    g.lineWidth = 6;
    g.beginPath();
    for (let k = -h; k < w + h; k += 18) {
        g.moveTo(x + k, y + h);
        g.lineTo(x + k + h, y);
    }
    g.stroke();
    g.restore();
}

// PR 22 open-air parking lot: district-tinted asphalt with crisp white stall separators. Every lot tile draws the same
// 72 px striping rhythm, so adjacent tiles join seamlessly into one painted pad; only true outer edges get a sidewalk
// rim, and the avenue-side mouth stays flush.
function drawParkingLotTile(paint, mouth, tx, ty, x, y, walk) {
    const group = apronGroup(paint);
    const seal = [
        apronNeighbourGroup(tx + 1, ty) === group,
        apronNeighbourGroup(tx, ty + 1) === group,
        apronNeighbourGroup(tx - 1, ty) === group,
        apronNeighbourGroup(tx, ty - 1) === group
    ];
    const open = (d) => seal[d] || d === mouth;
    const ix0 = open(2) ? 0 : APRON_RIM;
    const iy0 = open(3) ? 0 : APRON_RIM;
    const ix1 = open(0) ? TILE + 1 : TILE - APRON_RIM;
    const iy1 = open(1) ? TILE + 1 : TILE - APRON_RIM;
    const harbor = paint === APRON.LOT_HARBOR;
    const base = harbor ? '#4a4740' : '#34373d';
    if (ix0 || iy0 || ix1 <= TILE || iy1 <= TILE) {
        ctx.fillStyle = walk;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
    }
    const px = x + ix0;
    const py = y + iy0;
    const w = ix1 - ix0;
    const h = iy1 - iy0;
    ctx.fillStyle = base;
    ctx.fillRect(px, py, w, h);
    ctx.drawImage(GRIME[harbor ? 'concrete' : 'road'][(tx * 5 + ty * 11) & 3], px, py, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, w, h);
    ctx.clip();
    // stall separators every 72 px, aligned to absolute world x so tile joins stay continuous
    ctx.fillStyle = 'rgba(240, 240, 232, 0.82)';
    for (let gx = Math.ceil(px / 72) * 72; gx <= px + w; gx += 72) ctx.fillRect(gx, py + 12, 3, h - 24);
    // drive aisle: a faint white dashed centre line through the lot's mid row
    ctx.fillStyle = 'rgba(240, 240, 232, 0.32)';
    for (let k = 10; k < w; k += 30) ctx.fillRect(px + k, py + h * 0.5 - 1, 16, 3);
    // mouth: a white drive-out arrow toward the avenue
    if (mouth === 1) {
        const cx = px + w / 2;
        ctx.fillStyle = 'rgba(240, 240, 232, 0.72)';
        ctx.beginPath();
        ctx.moveTo(cx, py + h - 12);
        ctx.lineTo(cx - 13, py + h - 36);
        ctx.lineTo(cx - 4, py + h - 36);
        ctx.lineTo(cx - 4, py + h - 58);
        ctx.lineTo(cx + 4, py + h - 58);
        ctx.lineTo(cx + 4, py + h - 36);
        ctx.lineTo(cx + 13, py + h - 36);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();
}

// One layered tile of the ER forecourt / impound yard. `walk` is the district pavement colour used for the rim.
function drawApronTile(paint, mouth, tx, ty, x, y, walk) {
    if (paint >= APRON.LOT_DOWNTOWN) return drawParkingLotTile(paint, mouth, tx, ty, x, y, walk);
    const group = apronGroup(paint);
    const seal = [
        apronNeighbourGroup(tx + 1, ty) === group, // E
        apronNeighbourGroup(tx, ty + 1) === group, // S
        apronNeighbourGroup(tx - 1, ty) === group, // W
        apronNeighbourGroup(tx, ty - 1) === group // N
    ];
    const open = (d) => seal[d] || d === mouth;
    const ix0 = open(2) ? 0 : APRON_RIM;
    const iy0 = open(3) ? 0 : APRON_RIM;
    const ix1 = open(0) ? TILE + 1 : TILE - APRON_RIM;
    const iy1 = open(1) ? TILE + 1 : TILE - APRON_RIM;
    const er = group === 1;
    const pale = er || group === 3; // concrete forecourts read light; the impound yard reads asphalt

    if (paint === APRON.PLAZA) {
        // clean plaza slab at the RESPAWN doorstep: crisp 3x3 pavers, ink casing, no tarmac
        ctx.fillStyle = walk;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        ctx.strokeStyle = 'rgba(20, 19, 15, 0.16)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let k = 1; k < 3; k++) {
            ctx.moveTo(x + (TILE * k) / 3, y);
            ctx.lineTo(x + (TILE * k) / 3, y + TILE);
            ctx.moveTo(x, y + (TILE * k) / 3);
            ctx.lineTo(x + TILE, y + (TILE * k) / 3);
        }
        ctx.stroke();
        ctx.strokeStyle = 'rgba(20, 19, 15, 0.34)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 8, y + 8, TILE - 16, TILE - 16);
        return;
    }

    const w = ix1 - ix0;
    const h = iy1 - iy0;
    const px = x + ix0;
    const py = y + iy0;
    // sidewalk rim on the closed edges, then the lot surface
    if (ix0 || iy0 || ix1 <= TILE || iy1 <= TILE) {
        ctx.fillStyle = walk;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
    }
    ctx.fillStyle = pale ? APRON_CONCRETE : APRON_ASPHALT;
    ctx.fillRect(px, py, w, h);
    ctx.drawImage(GRIME[pale ? 'concrete' : 'road'][(tx * 5 + ty * 11) & 3], px, py, w, h);

    if (paint === APRON.ER_BAY) {
        // red/white ambulance box under PARKED_CAR
        const bw = 104;
        const bh = 120;
        const bx = px + (w - bw) / 2;
        const by = py + (h - bh) / 2;
        ctx.fillStyle = 'rgba(236, 230, 210, 0.5)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = ROUTE;
        ctx.lineWidth = 4;
        ctx.strokeRect(bx + 2, by + 2, bw - 4, bh - 4);
        ctx.fillStyle = ROUTE;
        for (let k = 0; k < bw - 8; k += 16) ctx.fillRect(bx + 4 + k, by + bh - 10, 8, 6);
        ctx.fillStyle = INK;
        ctx.font = 'italic 900 34px "Archivo", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('ER', bx + bw / 2, by + bh * 0.3);
        ctx.fillStyle = ROUTE;
        ctx.fillRect(bx + bw / 2 - 7, by + bh * 0.5, 14, 38);
        ctx.fillRect(bx + bw / 2 - 19, by + bh * 0.5 + 12, 38, 14);
        drawStall(ctx, px + 6, py + 6, w - 12, h - 12, mouth);
    } else if (paint === APRON.ER_LANE) {
        // red cross drop-off lane pointing at the ER doors
        const cx = px + w / 2;
        ctx.strokeStyle = 'rgba(210, 58, 42, 0.55)';
        ctx.lineWidth = 8;
        ctx.beginPath();
        for (let k = 0; k < 3; k++) {
            const cy = py + 28 + k * 40;
            ctx.moveTo(px + 16, cy + 20);
            ctx.lineTo(cx, cy);
            ctx.lineTo(px + w - 16, cy + 20);
        }
        ctx.stroke();
        ctx.fillStyle = ROUTE;
        ctx.globalAlpha = 0.85;
        ctx.fillRect(cx - 6, py + h - 66, 12, 36);
        ctx.fillRect(cx - 18, py + h - 54, 36, 12);
        ctx.globalAlpha = 1;
    } else if (paint === APRON.ER_DRIVE) {
        // pale concrete driveway with a dashed centre line to the south avenue
        ctx.fillStyle = 'rgba(236, 230, 210, 0.55)';
        for (let k = 12; k < h; k += 34) ctx.fillRect(px + w / 2 - 2, py + k, 4, 18);
    } else if (paint === APRON.FIRE_BAY) {
        // fire engine stall: red/white bay box under PARKED_CAR, bold FD stencil, stall lines
        const bw = Math.min(w - 12, 120);
        const bh = Math.min(h - 12, 130);
        const bx = px + (w - bw) / 2;
        const by = py + (h - bh) / 2;
        ctx.fillStyle = 'rgba(236, 230, 210, 0.45)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = ROUTE;
        ctx.lineWidth = 4;
        ctx.strokeRect(bx + 2, by + 2, bw - 4, bh - 4);
        ctx.fillStyle = HAZARD;
        for (let k = 0; k < bw - 8; k += 16) ctx.fillRect(bx + 4 + k, by + bh - 10, 8, 6);
        ctx.fillStyle = INK;
        ctx.font = 'italic 900 34px "Archivo", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('FD', bx + bw / 2, by + bh * 0.42);
        drawStall(ctx, px + 6, py + 6, w - 12, h - 12, mouth);
    } else if (paint === APRON.FIRE_APRON) {
        // red/yellow KEEP CLEAR diagonal apron markings + a drive-out arrow at the street mouth
        ctx.save();
        ctx.beginPath();
        ctx.rect(px, py, w, h);
        ctx.clip();
        const step = 34;
        ctx.lineWidth = 14;
        for (let k = -h; k < w + h; k += step) {
            const red = (Math.round((k + h) / step) & 1) === 0;
            ctx.strokeStyle = red ? 'rgba(210, 58, 42, 0.32)' : 'rgba(242, 194, 27, 0.32)';
            ctx.beginPath();
            ctx.moveTo(px + k, py + h);
            ctx.lineTo(px + k + h, py);
            ctx.stroke();
        }
        ctx.restore();
        ctx.fillStyle = 'rgba(20, 19, 15, 0.72)';
        ctx.font = 'italic 900 15px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('KEEP CLEAR', px + w / 2, py + h * 0.32);
        ctx.fillText('FD', px + w / 2, py + h * 0.6);
        if (mouth === 1) {
            ctx.fillStyle = 'rgba(242, 194, 27, 0.9)';
            const ax = px + w / 2;
            const ay = py + h - 34;
            ctx.beginPath();
            ctx.moveTo(ax, ay + 22);
            ctx.lineTo(ax + 11, ay);
            ctx.lineTo(ax - 11, ay);
            ctx.closePath();
            ctx.fill();
        }
    } else if (paint === APRON.IMPOUND_SLOT || paint === APRON.IMPOUND_BAY) {
        drawStall(ctx, px + 14, py + 14, w - 28, h - 28, mouth);
        if (paint === APRON.IMPOUND_SLOT) {
            ctx.fillStyle = 'rgba(242, 194, 27, 0.9)';
            ctx.font = 'italic 900 13px "Barlow Condensed", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('IMPOUND', px + w / 2, py + h - 26);
        }
    } else if (paint === APRON.IMPOUND_LANE) {
        // hazard hatching along the mouth, then the lot stencil and drive-out arrows
        if (mouth === 1) drawHazardHatch(ctx, px, py + h - 14, w, 14);
        else if (mouth === 0) drawHazardHatch(ctx, px + w - 14, py, 14, h);
        ctx.fillStyle = 'rgba(242, 194, 27, 0.85)';
        ctx.font = 'italic 900 20px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('IMPOUND', px + w / 2, py + h * 0.4);
        ctx.fillStyle = 'rgba(236, 230, 210, 0.8)';
        for (let k = 0; k < 2; k++) {
            const ax = px + w * (0.36 + k * 0.28);
            const ay = py + h * 0.66;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax + 9, ay + 20);
            ctx.lineTo(ax - 9, ay + 20);
            ctx.closePath();
            ctx.fill();
        }
    }
    // ink casing around the pad, but never across a seamless neighbour edge or the open mouth
    ctx.strokeStyle = 'rgba(20, 19, 15, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 1, py + 1, w - 2, h - 2);
}

// A cutaway shop's baked interior floor plan, clipped to one ground tile so a 2x1 shop bakes correctly even across a
// 4x4 page boundary. Drawn under the extruded mass; revealed when Scene fades the roof/walls (cutA -> 0.06).
// --- THE BELTWAY PASSING LANE (pass 2) ---
// APRON.HWY_PASS is plain asphalt between the two tracks with white dashed lane lines; APRON.HWY_REFUGE is the hatched
// concrete median where a pedestrian (or the player) crosses between them. Ground art only: the tile type is T_ALLEY.
const isHighwayApron = (v) => v === APRON.HWY_PASS || v === APRON.HWY_REFUGE;
const hwApronAt = (tx, ty) => isHighwayApron(apronKind[ty * MAP_SIZE + tx]);
function drawHighwayPass(tx, ty, x, y) {
    const gd = groundAt(tx, ty);
    const refuge = apronKind[ty * MAP_SIZE + tx] === APRON.HWY_REFUGE;
    const horiz = hwApronAt(tx - 1, ty) || hwApronAt(tx + 1, ty) || isRoadCell(tx - 1, ty) || isRoadCell(tx + 1, ty);
    ctx.fillStyle = refuge ? '#b9b6a8' : shade(gd.road, 0.86);
    ctx.fillRect(x, y, TILE + 1, TILE + 1);
    ctx.drawImage(GRIME[gd.concrete || refuge ? 'concrete' : 'road'][(tx * 5 + ty * 11) & 3], x, y, TILE + 1, TILE + 1);
    if (refuge) {
        // yellow-and-ink hatching with a clear crossing lane down the middle of the median
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, TILE + 1, TILE + 1);
        ctx.clip();
        ctx.strokeStyle = 'rgba(224, 176, 32, 0.85)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        for (let k = -TILE; k < TILE * 2; k += 26) {
            ctx.moveTo(x + k, y + TILE);
            ctx.lineTo(x + k + TILE, y);
        }
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = INK;
        if (horiz) {
            ctx.fillRect(x, y, TILE + 1, 4);
            ctx.fillRect(x, y + TILE - 4, TILE + 1, 4);
        } else {
            ctx.fillRect(x, y, 4, TILE + 1);
            ctx.fillRect(x + TILE - 4, y, 4, TILE + 1);
        }
        return;
    }
    ctx.fillStyle = 'rgba(236, 236, 226, 0.85)';
    if (horiz) for (let d = 12; d < TILE; d += 36) ctx.fillRect(x + d, y + TILE * 0.5 - 2, 20, 4);
    if (!horiz || hwApronAt(tx, ty - 1) || hwApronAt(tx, ty + 1))
        for (let d = 12; d < TILE; d += 36) ctx.fillRect(x + TILE * 0.5 - 2, y + d, 4, 20);
}

function drawShopShutter(g, r) {
    g.fillStyle = '#3a3d43';
    g.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    g.fillStyle = 'rgba(20, 19, 15, 0.45)';
    for (let y = r.y0 + 2; y < r.y1 - 1; y += 4) g.fillRect(r.x0 + 1, y, r.x1 - r.x0 - 2, 1.5);
}
function drawShopFloor(g, shop, tx, ty) {
    g.save();
    g.beginPath();
    g.rect(tx * TILE, ty * TILE, TILE, TILE);
    g.clip();
    const pal = shop.pal;
    const r = shop.rect;
    g.fillStyle = pal.shell;
    g.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    const ix = shopRectAW(shop, SHELL, SHELL, shop.L - SHELL, shop.D - SHELL);
    g.fillStyle = pal.floor;
    g.fillRect(ix.x0, ix.y0, ix.x1 - ix.x0, ix.y1 - ix.y0);
    g.fillStyle = pal.floorAlt;
    const ch = 16;
    for (let yy = ix.y0; yy < ix.y1; yy += ch)
        for (let xx = ix.x0; xx < ix.x1; xx += ch)
            if (((((xx - ix.x0) / ch) | 0) + (((yy - ix.y0) / ch) | 0)) & 1) g.fillRect(xx, yy, ch, ch);
    const cr = shopRectAW(shop, shop.counter.a0, shop.counter.d0, shop.counter.a1, shop.counter.d1);
    g.fillStyle = pal.counter;
    g.fillRect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
    g.strokeStyle = INK;
    g.lineWidth = 1.5;
    g.strokeRect(cr.x0, cr.y0, cr.x1 - cr.x0, cr.y1 - cr.y0);
    const reg = shopToWorld(shop, shop.registerA, shop.registerD);
    g.fillStyle = '#ffd400';
    g.fillRect(reg.x - 4, reg.y - 4, 8, 8);
    if (shop.racks)
        for (const rk of shop.racks) {
            const p = shopToWorld(shop, rk.a, rk.d);
            g.fillStyle = INK;
            g.fillRect(p.x - 9, p.y - 5, 18, 10);
            g.fillStyle = '#8f9aa6';
            g.fillRect(p.x - 7, p.y - 3, 14, 6);
            g.fillStyle = rk.accent || '#ffd400';
            g.fillRect(p.x - 6, p.y - 2, 12, 2);
        }
    const dr = shopRectAW(shop, shop.door.a0, 0, shop.door.a1, SHELL);
    g.fillStyle = pal.floorAlt;
    g.fillRect(dr.x0, dr.y0, dr.x1 - dr.x0, dr.y1 - dr.y0);
    // Striped street awning over the doorway + a bright neon entrance mat on the sidewalk.
    const band = shopRectAW(shop, shop.door.a0 - 6, 0, shop.door.a1 + 6, SHELL);
    const stripe = 8;
    for (let sx = band.x0; sx < band.x1; sx += stripe) {
        g.fillStyle = ((sx / stripe) | 0) % 2 ? pal.neon : '#1f2430';
        g.fillRect(sx, band.y0, Math.min(stripe, band.x1 - sx), band.y1 - band.y0);
    }
    const mat = shopRectAW(shop, shop.door.a0, -16, shop.door.a1, 0);
    g.fillStyle = 'rgba(20, 19, 15, 0.35)';
    g.fillRect(mat.x0 - 1, mat.y0 - 1, mat.x1 - mat.x0 + 2, mat.y1 - mat.y0 + 2);
    g.globalAlpha = 0.5;
    g.fillStyle = pal.neon;
    g.fillRect(mat.x0, mat.y0, mat.x1 - mat.x0, mat.y1 - mat.y0);
    g.globalAlpha = 1;
    if (shop.state === 'robbed') {
        drawShopShutter(g, dr);
        for (const w of shop.windows) drawShopShutter(g, shopRectAW(shop, w.a0, 0, w.a1, SHELL));
    }
    g.restore();
}

// PR 19: the Neon Galleria's baked concourse floor plan (checker tile, central fountain, columns, kiosk bases, snack bar).
function drawMallFloor(g, mall, tx, ty) {
    g.save();
    g.beginPath();
    g.rect(tx * TILE, ty * TILE, TILE, TILE);
    g.clip();
    const r = mall.rect;
    g.fillStyle = '#2b3550';
    g.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    const ix = { x0: r.x0 + SHELL, y0: r.y0 + SHELL, x1: r.x1 - SHELL, y1: r.y1 - SHELL };
    g.fillStyle = '#cdd3d8';
    g.fillRect(ix.x0, ix.y0, ix.x1 - ix.x0, ix.y1 - ix.y0);
    g.fillStyle = '#b9c0c7';
    const ch = 24;
    for (let yy = ix.y0; yy < ix.y1; yy += ch)
        for (let xx = ix.x0; xx < ix.x1; xx += ch)
            if (((((xx - ix.x0) / ch) | 0) + (((yy - ix.y0) / ch) | 0)) & 1) g.fillRect(xx, yy, ch, ch);
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    g.fillStyle = 'rgba(34,229,255,0.12)';
    g.beginPath();
    g.arc(cx, cy, 158, 0, Math.PI * 2);
    g.fill();
    // central fountain / planter
    const f = mall.fountain;
    g.fillStyle = '#2a5a72';
    g.fillRect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0);
    g.strokeStyle = '#9fd6e6';
    g.lineWidth = 4;
    g.strokeRect(f.x0 + 2, f.y0 + 2, f.x1 - f.x0 - 4, f.y1 - f.y0 - 4);
    g.fillStyle = '#7fc4d8';
    g.beginPath();
    g.arc((f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, 18, 0, Math.PI * 2);
    g.fill();
    // structural columns
    for (const c of mall.columns) {
        g.fillStyle = '#3a455e';
        g.fillRect(c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0);
        g.strokeStyle = INK;
        g.lineWidth = 1.5;
        g.strokeRect(c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0);
    }
    // L-shaped concrete planter benches + food-court tables (cover).
    for (const p of mall.planters || []) {
        g.fillStyle = '#3f6b4a';
        g.fillRect(p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0);
        g.strokeStyle = INK;
        g.lineWidth = 1.5;
        g.strokeRect(p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0);
    }
    for (const t of mall.tables || []) {
        g.fillStyle = '#6a4a2a';
        g.fillRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
        g.strokeStyle = INK;
        g.lineWidth = 1;
        g.strokeRect(t.x0, t.y0, t.x1 - t.x0, t.y1 - t.y0);
    }
    // kiosk bases + labels
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const k of mall.kiosks) {
        g.fillStyle = k.atm ? '#7a5a2a' : '#4a5568';
        g.fillRect(k.base.x0, k.base.y0, k.base.x1 - k.base.x0, k.base.y1 - k.base.y0);
        g.strokeStyle = INK;
        g.lineWidth = 1.5;
        g.strokeRect(k.base.x0, k.base.y0, k.base.x1 - k.base.x0, k.base.y1 - k.base.y0);
        g.fillStyle = '#ffd400';
        g.font = '700 9px "Barlow Condensed", sans-serif';
        g.fillText(k.id === 'atm' ? 'ATM' : k.label, (k.base.x0 + k.base.x1) / 2, (k.base.y0 + k.base.y1) / 2 + 1);
    }
    // food-court snack counter
    const sc = mall.snackCounter;
    g.fillStyle = '#6a4a2a';
    g.fillRect(sc.x0, sc.y0, sc.x1 - sc.x0, sc.y1 - sc.y0);
    g.fillStyle = '#ffd400';
    g.font = '700 9px "Barlow Condensed", sans-serif';
    g.fillText('SNACKS', (sc.x0 + sc.x1) / 2, (sc.y0 + sc.y1) / 2 + 1);
    drawMallEntrances(g, mall);
    g.restore();
}

// The Galleria's four doorways, stamped onto the baked floor plan so the shell stops reading as one dark ring: the
// concourse floor runs out through the 12 px band, both cut ends catch the neon trim, and a lit ENTER mat sits on the
// apron outside. Mirrors drawShopFloor's awning + entrance mat.
function drawMallEntrances(g, mall) {
    if (mall.state === 'robbed') return; // sealed: the shell is solid again and shellCuts() yields no openings
    const NEON = '#22e5ff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const p of mall.portals) {
        const o = p.open;
        const w = o.x1 - o.x0;
        const h = o.y1 - o.y0;
        const ns = p.dir === 3 || p.dir === 1; // N/S portal: the opening spans x, the shell band is 12 px tall
        // 1. the floor flows out through the shell band, treaded like a threshold
        g.fillStyle = '#e2ebf1';
        g.fillRect(o.x0, o.y0, w, h);
        g.fillStyle = '#c3cdd5';
        for (let k = 0; k < 2; k++) {
            if (ns) g.fillRect(o.x0, o.y0 + 3 + k * 5, w, 2);
            else g.fillRect(o.x0 + 3 + k * 5, o.y0, 2, h);
        }
        // 2. neon jamb at both cut ends of the band: a soft halo, then the hot tube
        g.globalAlpha = 0.3;
        g.fillStyle = NEON;
        if (ns) {
            g.fillRect(o.x0 - 4, o.y0, 11, h);
            g.fillRect(o.x1 - 7, o.y0, 11, h);
        } else {
            g.fillRect(o.x0, o.y0 - 4, w, 11);
            g.fillRect(o.x0, o.y1 - 7, w, 11);
        }
        g.globalAlpha = 1;
        g.fillStyle = NEON;
        if (ns) {
            g.fillRect(o.x0, o.y0, 3, h);
            g.fillRect(o.x1 - 3, o.y0, 3, h);
        } else {
            g.fillRect(o.x0, o.y0, w, 3);
            g.fillRect(o.x0, o.y1 - 3, w, 3);
        }
        // 3. entrance mat on the apron, captioned ENTER and read along the direction of travel
        const mat = ns
            ? {
                  x0: o.x0 + 10,
                  y0: p.dir === 3 ? o.y0 - 20 : o.y1 + 4,
                  x1: o.x1 - 10,
                  y1: p.dir === 3 ? o.y0 - 4 : o.y1 + 20
              }
            : {
                  x0: p.dir === 2 ? o.x0 - 20 : o.x1 + 4,
                  y0: o.y0 + 8,
                  x1: p.dir === 2 ? o.x0 - 4 : o.x1 + 20,
                  y1: o.y1 - 8
              };
        g.fillStyle = 'rgba(20, 19, 15, 0.35)';
        g.fillRect(mat.x0 - 1, mat.y0 - 1, mat.x1 - mat.x0 + 2, mat.y1 - mat.y0 + 2);
        g.globalAlpha = 0.5;
        g.fillStyle = NEON;
        g.fillRect(mat.x0, mat.y0, mat.x1 - mat.x0, mat.y1 - mat.y0);
        g.globalAlpha = 1;
        g.save();
        g.translate((mat.x0 + mat.x1) / 2, (mat.y0 + mat.y1) / 2);
        if (!ns) g.rotate(-Math.PI / 2);
        g.fillStyle = INK;
        g.font = '700 9px "Barlow Condensed", sans-serif';
        g.fillText('ENTER', 0, 0.5);
        g.restore();
    }
}

// PR 19: the Neon Bay Reserve's baked marble hall, teller line, vault room, vault door and (when blown) rear breach.
function drawBankFloor(g, bank, tx, ty) {
    g.save();
    g.beginPath();
    g.rect(tx * TILE, ty * TILE, TILE, TILE);
    g.clip();
    const r = bank.rect;
    g.fillStyle = '#b8ae98';
    g.fillRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    g.fillStyle = '#e9e1d0';
    g.fillRect(r.x0 + SHELL, r.y0 + SHELL, r.x1 - r.x0 - 2 * SHELL, r.y1 - r.y0 - 2 * SHELL);
    g.fillStyle = '#d8cfbb';
    const ch = 22;
    for (let yy = r.y0 + SHELL; yy < r.y1 - SHELL; yy += ch)
        for (let xx = r.x0 + SHELL; xx < r.x1 - SHELL; xx += ch)
            if (((((xx - r.x0) / ch) | 0) + (((yy - r.y0) / ch) | 0)) & 1) g.fillRect(xx, yy, ch, ch);
    const v = bank.vault;
    g.fillStyle = '#3a3f4a';
    g.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
    for (const w of bank.wallRects) {
        g.fillStyle = '#6a6250';
        g.fillRect(w[0], w[1], w[2] - w[0], w[3] - w[1]);
    }
    const vd = bank.vaultDoorRect;
    if (bank.vaultState === 'open') {
        g.fillStyle = '#20242c';
        g.fillRect(vd.x0, vd.y0, vd.x1 - vd.x0, vd.y1 - vd.y0);
    } else {
        g.fillStyle = '#5a6270';
        g.fillRect(vd.x0, vd.y0, vd.x1 - vd.x0, vd.y1 - vd.y0);
        g.strokeStyle = INK;
        g.lineWidth = 2;
        g.strokeRect(vd.x0 + 1, vd.y0 + 1, vd.x1 - vd.x0 - 2, vd.y1 - vd.y0 - 2);
        g.fillStyle = '#9aa3b2';
        g.beginPath();
        g.arc((vd.x0 + vd.x1) / 2, (vd.y0 + vd.y1) / 2, 4, 0, Math.PI * 2);
        g.fill();
    }
    // South forecourt: granite steps + flanking pillars + a crimson/gold runner from the sidewalk through the brass door.
    const dcx = (r.x0 + r.x1) / 2;
    g.fillStyle = '#cfc7b4';
    g.fillRect(r.x0 + 16, r.y1, r.x1 - r.x0 - 32, 20);
    g.fillStyle = '#b9b09a';
    g.fillRect(r.x0 + 24, r.y1 + 20, r.x1 - r.x0 - 48, 16);
    g.fillStyle = '#d8cfbb';
    for (const px of [r.x0 + 60, r.x1 - 60]) g.fillRect(px - 8, r.y1 - 8, 16, 34);
    g.fillStyle = '#7a1620';
    g.fillRect(dcx - 34, r.y1 + 8, 68, 56);
    g.fillRect(dcx - 30, r.y1 - 64, 60, 72);
    g.fillStyle = '#ffd400';
    g.fillRect(dcx - 34, r.y1 + 8, 4, 56);
    g.fillRect(dcx + 30, r.y1 + 8, 4, 56);
    // Police crime-scene shutters across every portal while the bank is sealed for its lockdown.
    if (bank.state === 'robbed') {
        for (const p of bank.portals) {
            g.fillStyle = '#3a3d43';
            g.fillRect(p.open.x0, p.open.y0, p.open.x1 - p.open.x0, p.open.y1 - p.open.y0);
            g.fillStyle = 'rgba(20,19,15,0.45)';
            if (p.open.x1 - p.open.x0 >= p.open.y1 - p.open.y0)
                for (let yy = p.open.y0 + 2; yy < p.open.y1 - 1; yy += 4)
                    g.fillRect(p.open.x0 + 1, yy, p.open.x1 - p.open.x0 - 2, 1.5);
            else
                for (let xx = p.open.x0 + 2; xx < p.open.x1 - 1; xx += 4)
                    g.fillRect(xx, p.open.y0 + 1, 1.5, p.open.y1 - p.open.y0 - 2);
        }
    }
    if (bank.rearBreached) {
        const br = bank.rearBreachRect;
        g.fillStyle = '#141009';
        g.fillRect(br.x0, br.y0, br.x1 - br.x0, br.y1 - br.y0);
        g.fillStyle = 'rgba(120,90,50,0.55)';
        for (let k = 0; k < 5; k++) g.fillRect(br.x0 + 2 + k * 9, br.y0 + 2, 4, br.y1 - br.y0 - 4);
    }
    if (bank.bundles)
        for (const b of bank.bundles) {
            if (b.taken) continue;
            g.fillStyle = b.gold ? '#ffd400' : '#8bd17c';
            g.fillRect(b.x - 9, b.y - 6, 18, 12);
            g.strokeStyle = INK;
            g.lineWidth = 1;
            g.strokeRect(b.x - 9, b.y - 6, 18, 12);
        }
    g.restore();
}

// Loading-bay markings for the Reserve Bank's rear brick service alley (T_ALLEY tiles in the bank's north row).
function drawBankAlleyMark(tx, ty) {
    const bank = LANDMARK_INTERIORS.find((i) => i.kind === 'bank');
    if (!bank || !bank.blockRect) return;
    const br = bank.blockRect;
    const wx = tx * TILE;
    const wy = ty * TILE;
    if (wy < br.y0 || wy >= br.y0 + TILE || wx < br.x0 || wx >= br.x1) return; // only the bank's north alley row
    // hazard chevron band along the vault rear wall (south edge of the alley row)
    ctx.fillStyle = 'rgba(255,176,32,0.85)';
    for (let k = 0; k < TILE; k += 22) {
        ctx.beginPath();
        ctx.moveTo(wx + k, wy + TILE - 14);
        ctx.lineTo(wx + k + 11, wy + TILE - 14);
        ctx.lineTo(wx + k + 22, wy + TILE - 2);
        ctx.closePath();
        ctx.fill();
    }
    const vs = bank.vanSpot;
    if (Math.floor(vs.x / TILE) !== tx) return; // stencil + stall only on the loading-bay tile
    ctx.save();
    ctx.strokeStyle = 'rgba(255,210,0,0.7)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(vs.x - 42, vs.y - 40, 84, 80);
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,210,0,0.92)';
    ctx.font = '700 11px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ARMORED LOADING ONLY', vs.x, wy + 14);
    ctx.restore();
}

// --- SHORELINE AUTOTILE (pass 1 / A1) ---
// Shallows, foam and stepped corners on every water tile that meets land. Pure ground art: it reads mapGrid / bldgMeta
// only, stays inside its own tile (a baked 4x4 page never bleeds) and sits UNDER the seawall barriers, which are drawn
// after it. Flat bands and square notches only: no gradients, no arcs, so it matches the flat-shaded buildings.
const SHORE_WALL = 16; // seawall parapet width inside the water tile (river.js BANK_W): the shallows start behind it
const SHORE_STEPS = [
    { d: 46, color: 'rgba(120, 205, 215, 0.12)' },
    { d: 30, color: 'rgba(150, 225, 230, 0.14)' }
];
const isShoreLand = (tx, ty) => {
    const t = mapGrid[ty]?.[tx];
    return t !== undefined && t !== T_WATER && t !== T_RAMP && bldgMeta[ty]?.[tx]?.kind !== 'bridge';
};
// A broken foam cell: keyed by world position, so the dashes run on unbroken across tile (and page) borders
const foamCell = (cx, cy, k) => (((cx * 73856093) ^ (cy * 19349663) ^ (k * 83492791)) >>> 0) % 5 !== 0;
function drawShoreline(tx, ty, x, y) {
    const n = isShoreLand(tx, ty - 1);
    const e = isShoreLand(tx + 1, ty);
    const s = isShoreLand(tx, ty + 1);
    const w = isShoreLand(tx - 1, ty);
    const ne = isShoreLand(tx + 1, ty - 1);
    const se = isShoreLand(tx + 1, ty + 1);
    const sw = isShoreLand(tx - 1, ty + 1);
    const nw = isShoreLand(tx - 1, ty - 1);
    if (!(n || e || s || w || ne || se || sw || nw)) {
        ctx.fillStyle = 'rgba(6, 30, 72, 0.12)'; // open water: a shade deeper away from the coast
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        return;
    }
    for (const { d, color } of SHORE_STEPS) {
        const a = d - SHORE_WALL;
        ctx.fillStyle = color;
        ctx.beginPath(); // one path per step: overlapping rects fill as a union, so corners never double their alpha
        if (n) ctx.rect(x, y + SHORE_WALL, TILE + 1, a);
        if (s) ctx.rect(x, y + TILE - d, TILE + 1, a);
        if (w) ctx.rect(x + SHORE_WALL, y, a, TILE + 1);
        if (e) ctx.rect(x + TILE - d, y, a, TILE + 1);
        // land on a diagonal only: a square notch hugging that corner
        if (nw && !n && !w) ctx.rect(x, y, a, a);
        if (ne && !n && !e) ctx.rect(x + TILE - a, y, a, a);
        if (sw && !s && !w) ctx.rect(x, y + TILE - a, a, a);
        if (se && !s && !e) ctx.rect(x + TILE - a, y + TILE - a, a, a);
        ctx.fill();
    }
    ctx.fillStyle = 'rgba(236, 244, 240, 0.55)'; // foam: a broken light line right behind the seawall
    for (let k = 0; k < TILE; k += 12) {
        const cx = tx * 12 + k / 12;
        const cy = ty * 12 + k / 12;
        if (n && foamCell(cx, ty, 1)) ctx.fillRect(x + k, y + SHORE_WALL, 12, 3);
        if (s && foamCell(cx, ty, 2)) ctx.fillRect(x + k, y + TILE - SHORE_WALL - 3, 12, 3);
        if (w && foamCell(tx, cy, 3)) ctx.fillRect(x + SHORE_WALL, y + k, 3, 12);
        if (e && foamCell(tx, cy, 4)) ctx.fillRect(x + TILE - SHORE_WALL - 3, y + k, 3, 12);
    }
}

// --- ROAD HIERARCHY (pass 1 / B1) ---
// Primary arterials (world/roadclass.js) read first: darker asphalt and a solid double-yellow centre line. Local streets
// get lighter asphalt and a faded dash. Colour and paint only: the lane coordinates (LANE_OFFSET) are untouched.
const ARTERIAL_LINE = 'rgba(232, 184, 36, 0.92)';
const LOCAL_DASH = 'rgba(201, 198, 180, 0.55)';

// --- STREET FURNITURE (pass 1 / D4) ---
// Flat decals on plain pavement beside an arterial: a glass bus shelter (seen from above) on a mid-block face, and a
// forecourt canopy on some Midtown / Harbor corner lots. Ground art only: a tile that holds any barrier (signal poles,
// fences) or any meta is skipped, and the hash picks which tiles qualify, so the layout is stable without any RNG.
function drawBusShelter(x, y, d) {
    const horiz = d === 1 || d === 3; // road to the N / S: the shelter lies along that kerb
    const w = horiz ? 46 : 22;
    const h = horiz ? 22 : 46;
    let px = x + (TILE - w) / 2;
    let py = y + (TILE - h) / 2;
    if (d === 0) px = x + TILE - w - 8;
    else if (d === 2) px = x + 8;
    else if (d === 1) py = y + TILE - h - 8;
    else py = y + 8;
    ctx.fillStyle = 'rgba(20, 19, 15, 0.16)';
    ctx.fillRect(px + 3, py + 3, w, h);
    ctx.fillStyle = 'rgba(176, 222, 232, 0.7)';
    ctx.fillRect(px, py, w, h);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px, py, w, h);
    ctx.fillStyle = 'rgba(20, 19, 15, 0.3)'; // bench slats
    if (horiz) ctx.fillRect(px + 6, py + h / 2 - 1, w - 12, 3);
    else ctx.fillRect(px + w / 2 - 1, py + 6, 3, h - 12);
    ctx.fillStyle = '#1d4f9a'; // route roundel at the end of the shelter
    ctx.beginPath();
    ctx.arc(horiz ? px + w + 8 : px + w / 2, horiz ? py + h / 2 : py + h + 8, 5, 0, Math.PI * 2);
    ctx.fill();
}

function drawGasCanopy(x, y, di) {
    const cx = x + 22;
    const cy = y + 40;
    const w = 100;
    const h = 62;
    ctx.fillStyle = 'rgba(20, 19, 15, 0.18)';
    ctx.fillRect(cx + 4, cy + 4, w, h);
    ctx.fillStyle = di === D_HARBOR ? '#cfc8b4' : '#dcd2c2';
    ctx.fillRect(cx, cy, w, h);
    ctx.fillStyle = ROUTE; // brand fascia
    ctx.fillRect(cx, cy, w, 9);
    ctx.fillStyle = 'rgba(20, 19, 15, 0.22)'; // the two pump islands show through as ridges
    ctx.fillRect(cx + 18, cy + 24, 6, 30);
    ctx.fillRect(cx + w - 24, cy + 24, 6, 30);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.strokeRect(cx, cy, w, h);
}

function drawStreetFurniture(tx, ty, x, y) {
    if (bldgMeta[ty][tx] || barriersAt(tx, ty)) return;
    let roads = 0;
    let art = -1;
    for (let d = 0; d < 4; d++) {
        const nx = tx + DIR_VECS[d].dx;
        const ny = ty + DIR_VECS[d].dy;
        const nt = mapGrid[ny]?.[nx];
        if (nt !== T_ROAD_H && nt !== T_ROAD_V && nt !== T_ROAD_X) continue;
        roads++;
        if (art < 0 && isArterialRoad(nx, ny, nt)) art = d;
    }
    if (art < 0) return;
    const h = ((tx * 73856093) ^ (ty * 19349663)) >>> 0;
    const di = districtAtTile(tx, ty);
    if (roads >= 2) {
        if ((di === D_HARBOR || di === D_MIDTOWN) && h % 17 === 0) drawGasCanopy(x, y, di);
    } else if (h % 7 === 0) drawBusShelter(x, y, art);
}

// One ground tile at world (x, y). Bakers pass `out = null`; the live renderer collects building tiles in `out`.
export function drawGroundTile(tx, ty, t, x, y, nowMs, nowSec0, visibleBuildings) {
    if (t === T_WATER) {
        ctx.fillStyle = WATER;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        ctx.drawImage(GRIME.water[(tx + ty) & 1], x, y, TILE + 1, TILE + 1);
        ctx.strokeStyle = 'rgba(236, 230, 210, 0.30)';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < 3; k++) {
            const wx = x + 16 + ((k * 47 + tx * 31 + ty * 17) % 78) + Math.sin(nowMs * 0.0012 + tx * 1.3 + ty + k) * 6;
            const wy = y + 30 + k * 42;
            ctx.moveTo(wx, wy);
            ctx.lineTo(wx + 26, wy);
        }
        ctx.stroke();
        ctx.lineCap = 'butt';
        drawShoreline(tx, ty, x, y);
        drawWaterDecor(ctx, tx, ty, x, y, nowMs);
        drawTileBarriers(ctx, tx, ty);
        const edgeH = ty === 0 || ty === MAP_SIZE - 1,
            edgeV = tx === 0 || tx === MAP_SIZE - 1;
        if ((edgeH && tx % 4 === 2 && !edgeV) || (edgeV && ty % 4 === 2 && !edgeH)) {
            ctx.fillStyle = 'rgba(236, 230, 210, 0.85)';
            ctx.font = 'italic 900 46px "Archivo", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
                edgeH ? String.fromCharCode(65 + (tx - 2) / 4) : String((ty - 2) / 4 + 1),
                x + TILE * 0.5,
                y + TILE * 0.5
            );
        }
    } else if (t === T_GRASS) {
        ctx.fillStyle = PARK;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        ctx.drawImage(GRIME.grass[(tx * 3 + ty * 5) % 3], x, y, TILE + 1, TILE + 1);
    } else if (t === T_PAVEMENT || t === T_BLDG) {
        const gd = groundAt(tx, ty);
        ctx.fillStyle = gd.walk;
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        ctx.drawImage(GRIME.walk[(tx * 7 + ty * 3) & 3], x, y, TILE + 1, TILE + 1);
        ctx.strokeStyle = 'rgba(20, 19, 15, 0.12)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + 2, y + 2, TILE - 4, TILE - 4);
        if (gd.tiled) {
            // Crisp tiled plaza: 3x3 slabs
            ctx.strokeStyle = 'rgba(20, 19, 15, 0.14)';
            ctx.beginPath();
            for (let k = 1; k < 3; k++) {
                ctx.moveTo(x + (TILE * k) / 3, y);
                ctx.lineTo(x + (TILE * k) / 3, y + TILE);
                ctx.moveTo(x, y + (TILE * k) / 3);
                ctx.lineTo(x + TILE, y + (TILE * k) / 3);
            }
            ctx.stroke();
        }
        if (t === T_BLDG) {
            const meta = bldgMeta[ty][tx];
            visibleBuildings?.push({ tx, ty, meta });
            if (meta?.interior) {
                const inr = meta.interior;
                if (inr.kind === 'mall') drawMallFloor(ctx, inr, tx, ty);
                else if (inr.kind === 'bank') drawBankFloor(ctx, inr, tx, ty);
                else if (inr.kind === 'safehouse') drawSafehouseFloor(ctx, inr, tx, ty);
                else drawShopFloor(ctx, inr, tx, ty);
            }
            // glass panes + counter kiosks live on the building tile, and so do the PR 22.4 signal posts standing on
            // any building's sidewalk strip (plain buildings included)
            drawTileBarriers(ctx, tx, ty);
        } else {
            // purpose-built compound lot art, then the ER / motor-pool kerb band on the building-facing edge
            const lot = apronKind[ty * MAP_SIZE + tx];
            if (lot) drawApronTile(lot, apronEdge[ty * MAP_SIZE + tx], tx, ty, x, y, gd.walk);
            const kerb = curbKind[ty * MAP_SIZE + tx];
            if (kerb) drawKerbPaint(kerb, curbEdge[ty * MAP_SIZE + tx], x, y);
            if (!lot && !kerb && t === T_PAVEMENT) drawStreetFurniture(tx, ty, x, y);
            drawTileBarriers(ctx, tx, ty); // fences, wickets and bollards live on pavement tiles
        }
    } else if (t === T_ALLEY && bldgMeta[ty][tx]?.kind === 'bridge') {
        drawBridgeDeck(ctx, tx, ty, x, y); // the Beltway's passing-lane deck over the channel
    } else if (t === T_ALLEY && isHighwayApron(apronKind[ty * MAP_SIZE + tx])) {
        drawHighwayPass(tx, ty, x, y);
    } else if (t === T_ALLEY) {
        ctx.drawImage(brickTile(), x, y, TILE + 1, TILE + 1);
        drawBankAlleyMark(tx, ty);
    } else if (t === T_BAY) {
        const bay = bayByTile.get(ty * MAP_SIZE + tx);
        const lot = apronKind[ty * MAP_SIZE + tx];
        if (lot) {
            // compound forecourt / impound pad: the lot art replaces the dark mechanic-garage floor entirely
            const gd = groundAt(tx, ty);
            drawApronTile(lot, apronEdge[ty * MAP_SIZE + tx], tx, ty, x, y, gd.walk);
        } else ctx.drawImage(bayFloorTile(), x, y, TILE + 1, TILE + 1);
        if (bay) {
            drawHazardThreshold(x, y, bay);
            visibleBuildings?.push({ tx, ty, meta: bay.meta, bay });
        }
        drawTileBarriers(ctx, tx, ty); // the fenced impound yard's gate stands on T_BAY ground
    } else if (t === T_RAMP) {
        drawRampTile(ctx, tx, ty, x, y, nowSec0);
        drawTileBarriers(ctx, tx, ty);
    } else if (t === T_ROAD_H && bldgMeta[ty][tx]?.kind === 'bridge') {
        drawBridgeDeck(ctx, tx, ty, x, y);
    } else if (t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X) {
        const gd = groundAt(tx, ty);
        const curb = gd.walk;
        const arterial = isArterialRoad(tx, ty, t);
        ctx.fillStyle = shade(gd.road, arterial ? 0.88 : 1.1);
        ctx.fillRect(x, y, TILE + 1, TILE + 1);
        ctx.drawImage(GRIME[gd.concrete ? 'concrete' : 'road'][(tx * 5 + ty * 11) & 3], x, y, TILE + 1, TILE + 1);
        ctx.fillStyle = arterial ? ARTERIAL_LINE : LOCAL_DASH;
        if (t === T_ROAD_H) {
            if (arterial) {
                ctx.fillRect(x, y + TILE * 0.5 - 5, TILE + 1, 3);
                ctx.fillRect(x, y + TILE * 0.5 + 2, TILE + 1, 3);
            } else for (let d = 12; d < TILE; d += 36) ctx.fillRect(x + d, y + TILE * 0.5 - 2, 20, 4);
            // a track has no kerb on its passing-lane side: the lane is open asphalt
            const kN = !hwApronAt(tx, ty - 1);
            const kS = !hwApronAt(tx, ty + 1);
            ctx.fillStyle = curb;
            if (kN) ctx.fillRect(x, y, TILE + 1, 10);
            if (kS) ctx.fillRect(x, y + TILE - 10, TILE + 1, 10);
            ctx.fillStyle = INK;
            if (kN) ctx.fillRect(x, y + 9, TILE + 1, 2.5);
            if (kS) ctx.fillRect(x, y + TILE - 11.5, TILE + 1, 2.5);
            if (tx % 4 === 0 && STREETS_H[(ty - 2) / 4 + 1]) {
                ctx.fillStyle = 'rgba(236, 230, 210, 0.45)';
                ctx.font = '700 17px "Barlow Condensed", sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(STREETS_H[(ty - 2) / 4 + 1], x + TILE * 0.5, y + 26);
            }
        } else if (t === T_ROAD_V) {
            if (arterial) {
                ctx.fillRect(x + TILE * 0.5 - 5, y, 3, TILE + 1);
                ctx.fillRect(x + TILE * 0.5 + 2, y, 3, TILE + 1);
            } else for (let d = 12; d < TILE; d += 36) ctx.fillRect(x + TILE * 0.5 - 2, y + d, 4, 20);
            const kW = !hwApronAt(tx - 1, ty);
            const kE = !hwApronAt(tx + 1, ty);
            ctx.fillStyle = curb;
            if (kW) ctx.fillRect(x, y, 10, TILE + 1);
            if (kE) ctx.fillRect(x + TILE - 10, y, 10, TILE + 1);
            ctx.fillStyle = INK;
            if (kW) ctx.fillRect(x + 9, y, 2.5, TILE + 1);
            if (kE) ctx.fillRect(x + TILE - 11.5, y, 2.5, TILE + 1);
            if (ty % 4 === 0 && STREETS_V[(tx - 2) / 4 + 1]) {
                ctx.save();
                ctx.translate(x + 26, y + TILE * 0.5);
                ctx.rotate(-Math.PI / 2);
                ctx.fillStyle = 'rgba(236, 230, 210, 0.45)';
                ctx.font = '700 17px "Barlow Condensed", sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(STREETS_V[(tx - 2) / 4 + 1], 0, 0);
                ctx.restore();
            }
        } else {
            // Junction: zebra crossings only where a road arrives, kerb where the side is closed (T / corner)
            const rN = isRoadCell(tx, ty - 1),
                rS = isRoadCell(tx, ty + 1),
                rW = isRoadCell(tx - 1, ty) || isRampCell(tx - 1, ty),
                rE = isRoadCell(tx + 1, ty) || isRampCell(tx + 1, ty);
            ctx.fillStyle = 'rgba(236, 230, 210, 0.35)';
            for (let z = 20; z < TILE - 20; z += 18) {
                if (rN) ctx.fillRect(x + z, y + 4, 10, 14);
                if (rS) ctx.fillRect(x + z, y + TILE - 18, 10, 14);
                if (rW) ctx.fillRect(x + 4, y + z, 14, 10);
                if (rE) ctx.fillRect(x + TILE - 18, y + z, 14, 10);
            }
            // closed sides get a kerb, except a side that opens onto the Beltway's passing lane
            const cN = !rN && !hwApronAt(tx, ty - 1);
            const cS = !rS && !hwApronAt(tx, ty + 1);
            const cW = !rW && !hwApronAt(tx - 1, ty);
            const cE = !rE && !hwApronAt(tx + 1, ty);
            if (cN || cS || cW || cE) {
                ctx.fillStyle = curb;
                if (cN) ctx.fillRect(x, y, TILE + 1, 10);
                if (cS) ctx.fillRect(x, y + TILE - 10, TILE + 1, 10);
                if (cW) ctx.fillRect(x, y, 10, TILE + 1);
                if (cE) ctx.fillRect(x + TILE - 10, y, 10, TILE + 1);
                ctx.fillStyle = INK;
                if (cN) ctx.fillRect(x, y + 9, TILE + 1, 2.5);
                if (cS) ctx.fillRect(x, y + TILE - 11.5, TILE + 1, 2.5);
                if (cW) ctx.fillRect(x + 9, y, 2.5, TILE + 1);
                if (cE) ctx.fillRect(x + TILE - 11.5, y, 2.5, TILE + 1);
            }
        }
        // a bascule crossing arm stands on the road itself (PR 16): it must be baked like any other barrier
        drawTileBarriers(ctx, tx, ty);
    }
}

// --- BOROUGH ROOF VOCABULARY (pass 1 / C2) ---
// Plain buildings (no compound, interior, emblem or roof detail) get a roof that tells the borough apart by silhouette
// and not just by colour. Everything is baked into the cached roof texture, deterministic from the tile hash (no RNG).
const tileHash = (tx, ty) => ((tx * 73856093) ^ (ty * 19349663)) >>> 0;
// Roof axis of one tile: its longer side, or a stable per-tile coin flip when it is (nearly) square
const roofAlongX = (b, rw, rh) => (Math.abs(rw - rh) > 6 ? rw >= rh : (tileHash(b.tx, b.ty) & 1) === 0);

// Parkside: a pitched roof, ridge down the long axis, lit and shaded slopes, shingle courses, the odd chimney
function drawPitchedRoof(b, x0, y0, rw, rh) {
    const ax = roofAlongX(b, rw, rh);
    ctx.fillStyle = 'rgba(255, 244, 220, 0.17)';
    if (ax) ctx.fillRect(x0, y0, rw, rh / 2);
    else ctx.fillRect(x0, y0, rw / 2, rh);
    ctx.fillStyle = 'rgba(20, 19, 15, 0.2)';
    if (ax) ctx.fillRect(x0, y0 + rh / 2, rw, rh / 2);
    else ctx.fillRect(x0 + rw / 2, y0, rw / 2, rh);
    ctx.strokeStyle = 'rgba(20, 19, 15, 0.13)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = 9; k < (ax ? rh : rw) / 2 - 2; k += 9)
        for (const sgn of [-1, 1]) {
            if (ax) {
                ctx.moveTo(x0 + 2, y0 + rh / 2 + sgn * k);
                ctx.lineTo(x0 + rw - 2, y0 + rh / 2 + sgn * k);
            } else {
                ctx.moveTo(x0 + rw / 2 + sgn * k, y0 + 2);
                ctx.lineTo(x0 + rw / 2 + sgn * k, y0 + rh - 2);
            }
        }
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (ax) {
        ctx.moveTo(x0, y0 + rh / 2);
        ctx.lineTo(x0 + rw, y0 + rh / 2);
    } else {
        ctx.moveTo(x0 + rw / 2, y0);
        ctx.lineTo(x0 + rw / 2, y0 + rh);
    }
    ctx.stroke();
    if (tileHash(b.tx, b.ty) % 3 === 0) {
        ctx.fillStyle = shade(b.meta.roof, 0.6);
        ctx.lineWidth = 1.5;
        const cx = ax ? x0 + rw * 0.68 - 6 : x0 + rw / 2 - 6;
        const cy = ax ? y0 + rh / 2 - 6 : y0 + rh * 0.68 - 6;
        ctx.fillRect(cx, cy, 12, 12);
        ctx.strokeRect(cx, cy, 12, 12);
    }
}

// Harbor: corrugated sheet roofs; sawtooth skylights on half of them, turbine vents on the rest
function drawShedRoof(b, x0, y0, rw, rh) {
    const ax = roofAlongX(b, rw, rh);
    ctx.strokeStyle = 'rgba(20, 19, 15, 0.2)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let k = 8; k < (ax ? rw : rh) - 2; k += 9) {
        if (ax) {
            ctx.moveTo(x0 + k, y0 + 2);
            ctx.lineTo(x0 + k, y0 + rh - 2);
        } else {
            ctx.moveTo(x0 + 2, y0 + k);
            ctx.lineTo(x0 + rw - 2, y0 + k);
        }
    }
    ctx.stroke();
    if (b.meta.style % 2 === 0) {
        for (let k = 14; k < (ax ? rw : rh) - 20; k += 28) {
            ctx.fillStyle = 'rgba(190, 232, 238, 0.55)'; // the glazed face of the tooth
            if (ax) ctx.fillRect(x0 + k, y0 + 4, 7, rh - 8);
            else ctx.fillRect(x0 + 4, y0 + k, rw - 8, 7);
            ctx.fillStyle = 'rgba(20, 19, 15, 0.18)'; // its shaded slope
            if (ax) ctx.fillRect(x0 + k + 7, y0 + 4, 12, rh - 8);
            else ctx.fillRect(x0 + 4, y0 + k + 7, rw - 8, 12);
        }
    } else {
        ctx.lineWidth = 1.5;
        for (const f of [0.3, 0.7]) {
            ctx.beginPath();
            ctx.arc(x0 + rw * (ax ? f : 0.5), y0 + rh * (ax ? 0.5 : f), Math.min(rw, rh) * 0.09 + 3, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(20, 19, 15, 0.25)';
            ctx.fill();
            ctx.strokeStyle = INK;
            ctx.stroke();
        }
    }
}

// Downtown: curtain-wall sheen across the plate, and an HVAC bank on the roofs that carry no helipad / plant / pool
function drawTowerRoof(b, x0, y0, rw, rh) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, rw, rh);
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.beginPath();
    ctx.moveTo(x0, y0 + rh * 0.55);
    ctx.lineTo(x0 + rw * 0.45, y0);
    ctx.lineTo(x0 + rw * 0.62, y0);
    ctx.lineTo(x0, y0 + rh * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.beginPath();
    ctx.moveTo(x0 + rw * 0.55, y0 + rh);
    ctx.lineTo(x0 + rw, y0 + rh * 0.45);
    ctx.lineTo(x0 + rw, y0 + rh * 0.62);
    ctx.lineTo(x0 + rw * 0.72, y0 + rh);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    if (b.meta.style !== 3) return;
    ctx.fillStyle = shade(b.meta.roof, 0.78);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 3; i++) {
        const ux = x0 + rw * (0.16 + i * 0.27);
        const uy = y0 + rh * 0.66;
        const uw = rw * 0.2;
        const uh = rh * 0.16;
        ctx.fillRect(ux, uy, uw, uh);
        ctx.strokeRect(ux, uy, uw, uh);
        ctx.beginPath();
        ctx.arc(ux + uw / 2, uy + uh / 2, Math.min(uw, uh) * 0.32, 0, Math.PI * 2);
        ctx.stroke();
    }
}

// Midtown: tar-and-gravel roofs, and billboard frames on the first block row facing the crosstown expressway
function drawMidtownRoof(b, x0, y0, rw, rh) {
    ctx.fillStyle = 'rgba(14, 12, 18, 0.22)';
    ctx.fillRect(x0, y0, rw, rh);
    let r = tileHash(b.tx, b.ty) || 1;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    for (let i = 0; i < 16; i++) {
        r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
        const fx = (r & 0xffff) / 0xffff;
        r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
        const fy = (r & 0xffff) / 0xffff;
        ctx.fillRect(x0 + 4 + fx * (rw - 10), y0 + 4 + fy * (rh - 10), 2, 2);
    }
    if (!BILLBOARDS.rows.includes(b.ty)) return;
    const bw = rw * 0.76;
    const bh = rh * 0.24;
    const bx = x0 + rw * 0.12;
    const by = y0 + rh * 0.1;
    ctx.fillStyle = 'rgba(20, 19, 15, 0.3)';
    ctx.fillRect(bx + 3, by + 3, bw, bh);
    ctx.fillStyle = '#191722';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = b.meta.neon || '#ff2bd6';
    ctx.globalAlpha = 0.9;
    ctx.fillRect(bx + 3, by + 3, bw - 6, bh - 6);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.fillStyle = '#191722';
    ctx.fillRect(bx + bw * 0.2, by + bh, 5, rh * 0.12);
    ctx.fillRect(bx + bw * 0.8 - 5, by + bh, 5, rh * 0.12);
}

function drawRoofVocab(di, b, x0, y0, rw, rh) {
    if (di === D_PARKSIDE) drawPitchedRoof(b, x0, y0, rw, rh);
    else if (di === D_HARBOR) drawShedRoof(b, x0, y0, rw, rh);
    else if (di === D_DOWNTOWN) drawTowerRoof(b, x0, y0, rw, rh);
    else if (di === D_MIDTOWN) drawMidtownRoof(b, x0, y0, rw, rh);
}

// The roof plate of a building drawn at (x0, y0), rw x rh (screen px): colour plate, grime, trim, neon, helipad/AC/pool.
// `bayFront` (optional) draws a garage front between the trim and the roof detail.
export function drawRoofTop(b, x0, y0, rw, rh, bayFront) {
    ctx.fillStyle = b.meta.roof;
    ctx.fillRect(x0 - 1.5, y0 - 1, rw, rh); // colour plate printed slightly off the ink plate
    ctx.drawImage(GRIME.roof[(b.tx * 7 + b.ty * 13) & 3], x0, y0, rw, rh);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, y0, rw, rh);

    // Cutaway shop / landmark: a big neon sign painted into the roof plate. The font is WIDTH-FITTED so long names
    // (NEON GALLERIA) never clip off the roof canvas, and the Mall gets a glazed teal skylight cross behind the title.
    if (b.meta.interior && b.meta.signText) {
        const cx = x0 + rw * 0.5;
        const cy = y0 + rh * 0.5;
        if (b.meta.kind === 'mall') {
            const bw = rw * 0.82;
            const bh = rw * 0.16;
            ctx.save();
            ctx.fillStyle = 'rgba(34,229,255,0.16)';
            ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
            ctx.fillRect(cx - bh / 2, cy - rw * 0.4, bh, rw * 0.8);
            ctx.strokeStyle = 'rgba(160,240,255,0.5)';
            ctx.lineWidth = 2;
            for (let k = -3; k <= 3; k++) {
                ctx.beginPath();
                ctx.moveTo(cx + (bw / 7) * k, cy - bh / 2);
                ctx.lineTo(cx + (bw / 7) * k, cy + bh / 2);
                ctx.stroke();
            }
            ctx.restore();
        }
        const maxW = rw * 0.82;
        let fs = Math.round(Math.min(rw, rh) * 0.22);
        ctx.font = `900 ${fs}px "Archivo", sans-serif`;
        while (fs > 10 && ctx.measureText(b.meta.signText).width > maxW) {
            fs--;
            ctx.font = `900 ${fs}px "Archivo", sans-serif`;
        }
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(3, Math.round(fs * 0.12));
        ctx.strokeStyle = INK;
        ctx.strokeText(b.meta.signText, cx, cy);
        ctx.fillStyle = b.meta.neon || '#ffd400';
        ctx.fillText(b.meta.signText, cx, cy);
        ctx.restore();
    }

    if (b.meta.kind === 'container') {
        ctx.strokeStyle = 'rgba(20, 19, 15, 0.38)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let k = 1; k < 6; k++) {
            ctx.moveTo(x0 + (rw * k) / 6, y0);
            ctx.lineTo(x0 + (rw * k) / 6, y0 + rh);
        }
        ctx.stroke();
        return;
    }

    const pad = Math.max(4, rw * 0.09);
    ctx.strokeStyle = 'rgba(20, 19, 15, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0 + pad, y0 + pad, rw - pad * 2, rh - pad * 2);
    if (b.meta.neon) {
        // Neon roof trim: wide soft halo + hot core
        ctx.strokeStyle = b.meta.neon;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 7;
        ctx.strokeRect(x0 + pad, y0 + pad, rw - pad * 2, rh - pad * 2);
        ctx.globalAlpha = 1;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(x0 + pad, y0 + pad, rw - pad * 2, rh - pad * 2);
    }

    ctx.globalAlpha = 1;
    bayFront?.();
    const plain =
        b.meta.kind === 'building' &&
        !b.meta.compound &&
        !b.meta.interior &&
        !b.meta.roofDetail &&
        !b.meta.emblem &&
        !b.meta.canopy &&
        !b.meta.curb;
    const di = plain ? districtAtTile(b.tx, b.ty) : -1;
    // Parkside and Harbor roofs REPLACE the generic helipad / plant / pool dressing: a pool or a helipad on a rowhouse or
    // a shed reads wrong. Downtown and Midtown keep it and gain detail on top.
    const owned = di === D_PARKSIDE || di === D_HARBOR;

    if (!owned && b.meta.style === 0) {
        drawHelipad(x0, y0, rw, rh);
    } else if (!owned && b.meta.style === 1) {
        ctx.fillStyle = shade(b.meta.roof, 0.72);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.5;
        ctx.fillRect(x0 + rw * 0.2, y0 + rh * 0.22, rw * 0.22, rh * 0.22);
        ctx.strokeRect(x0 + rw * 0.2, y0 + rh * 0.22, rw * 0.22, rh * 0.22);
        ctx.fillRect(x0 + rw * 0.55, y0 + rh * 0.55, rw * 0.25, rh * 0.22);
        ctx.strokeRect(x0 + rw * 0.55, y0 + rh * 0.55, rw * 0.25, rh * 0.22);
    } else if (!owned && b.meta.style === 2) {
        ctx.fillStyle = WATER;
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.5;
        ctx.fillRect(x0 + rw * 0.25, y0 + rh * 0.25, rw * 0.5, rh * 0.5);
        ctx.strokeRect(x0 + rw * 0.25, y0 + rh * 0.25, rw * 0.5, rh * 0.5);
    }

    if (plain) drawRoofVocab(di, b, x0, y0, rw, rh);
    if (b.meta.canopy) drawCanopyBand(b.meta.canopy, x0, y0, rw, rh);
    if (b.meta.roofDetail) drawRoofDetail(b.meta.roofDetail, x0, y0, rw, rh);
    if (b.meta.curb) drawRoofCurb(b.meta.curb, x0, y0, rw, rh);
    // The Galleria's roof plate spans the whole block, so it also covers its own sidewalk ring: the doorways must be
    // painted up here as well or they are invisible from the street (and from behind the wheel).
    if (b.meta.kind === 'mall') drawMallRoofEntrances(b.meta.interior, b.fp || b.meta.fp, x0, y0, rw, rh);
    // Emblems LAST, on top of the rooftop plant / vents / bay headers, so the station mark is never obscured
    if (b.meta.emblem === 'cross') drawCrossEmblem(x0, y0, rw, rh);
    else if (b.meta.emblem === 'helipad') drawHelipad(x0, y0, rw, rh);
    else if (b.meta.emblem === 'firehouse') drawFireShield(x0, y0, rw, rh);
}

// The Galleria's roofline entrances. The roof plate spans meta.fp (the whole 1008 px block, 48 px wider than the
// building rect), so a doorway cut in the shell is covered from above. Each portal therefore gets: a recessed opening
// on the shell edge, a bright cyan canopy projecting over the pavement and an ink arrow aimed at the concourse. Baked
// into the roof texture, so it costs nothing per frame.
function drawMallRoofEntrances(mall, fp, x0, y0, rw, rh) {
    if (!mall || !fp || mall.state === 'robbed') return;
    const kx = rw / (fp.x1 - fp.x0);
    const ky = rh / (fp.y1 - fp.y0);
    const NEON = '#22e5ff';
    for (const p of mall.portals) {
        const o = p.open;
        const ns = p.dir === 3 || p.dir === 1;
        const bx0 = x0 + (o.x0 - fp.x0) * kx;
        const by0 = y0 + (o.y0 - fp.y0) * ky;
        const bw = (o.x1 - o.x0) * kx;
        const bh = (o.y1 - o.y0) * ky;
        // 1. the opening: dark throat with the pale door leaves standing in it
        ctx.fillStyle = '#0d1a22';
        ctx.fillRect(bx0, by0, bw, bh);
        const leaf = p.glassRect
            ? {
                  x0: x0 + (p.glassRect.x0 - fp.x0) * kx,
                  x1: x0 + (p.glassRect.x1 - fp.x0) * kx,
                  y0: by0,
                  y1: by0 + bh
              }
            : ns
              ? { x0: bx0 + 6, x1: bx0 + bw - 6, y0: by0 + 1, y1: by0 + bh - 1 }
              : { x0: bx0 + 1, x1: bx0 + bw - 1, y0: by0 + 6, y1: by0 + bh - 6 };
        ctx.fillStyle = '#bfe9f4';
        ctx.fillRect(leaf.x0, leaf.y0, leaf.x1 - leaf.x0, leaf.y1 - leaf.y0);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let k = 1; k < 4; k++) {
            if (ns) {
                const sx = leaf.x0 + ((leaf.x1 - leaf.x0) * k) / 4;
                ctx.moveTo(sx, leaf.y0);
                ctx.lineTo(sx, leaf.y1);
            } else {
                const sy = leaf.y0 + ((leaf.y1 - leaf.y0) * k) / 4;
                ctx.moveTo(leaf.x0, sy);
                ctx.lineTo(leaf.x1, sy);
            }
        }
        ctx.stroke();
        ctx.strokeStyle = NEON;
        ctx.lineWidth = 2;
        ctx.strokeRect(bx0 + 1, by0 + 1, bw - 2, bh - 2);
        // 2. entrance porch: a lit glazed hall reached through the door, wide enough to read at street zoom
        const dp = ns ? 72 : 44;
        const porch = ns
            ? {
                  x0: bx0 - 20,
                  x1: bx0 + bw + 20,
                  y0: p.dir === 3 ? by0 + bh : by0 - dp,
                  y1: p.dir === 3 ? by0 + bh + dp : by0
              }
            : {
                  x0: p.dir === 2 ? bx0 + bw : bx0 - dp,
                  x1: p.dir === 2 ? bx0 + bw + dp : bx0,
                  y0: by0 - 10,
                  y1: by0 + bh + 10
              };
        ctx.fillStyle = 'rgba(34,229,255,0.16)';
        ctx.fillRect(porch.x0, porch.y0, porch.x1 - porch.x0, porch.y1 - porch.y0);
        ctx.strokeStyle = 'rgba(160,240,255,0.75)';
        ctx.lineWidth = 2;
        ctx.strokeRect(porch.x0, porch.y0, porch.x1 - porch.x0, porch.y1 - porch.y0);
        ctx.strokeStyle = 'rgba(160,240,255,0.35)';
        ctx.lineWidth = 1;
        if (ns)
            for (let k = 1; k < 5; k++) {
                const gx = porch.x0 + ((porch.x1 - porch.x0) * k) / 5;
                ctx.beginPath();
                ctx.moveTo(gx, porch.y0);
                ctx.lineTo(gx, porch.y1);
                ctx.stroke();
            }
        else
            for (let k = 1; k < 3; k++) {
                const gy = porch.y0 + ((porch.y1 - porch.y0) * k) / 3;
                ctx.beginPath();
                ctx.moveTo(porch.x0, gy);
                ctx.lineTo(porch.x1, gy);
                ctx.stroke();
            }
        // 3. canopy over the pavement, cyan so the entrance is the brightest thing on the dark roof plate
        const dep = ns ? 24 : 18;
        const inset = 8;
        const can = ns
            ? {
                  x0: bx0 + inset,
                  y0: p.dir === 3 ? by0 - dep : by0 + bh,
                  x1: bx0 + bw - inset,
                  y1: p.dir === 3 ? by0 : by0 + bh + dep
              }
            : {
                  x0: p.dir === 2 ? bx0 - dep : bx0 + bw,
                  y0: by0 + inset,
                  x1: p.dir === 2 ? bx0 : bx0 + bw + dep,
                  y1: by0 + bh - inset
              };
        ctx.fillStyle = NEON;
        ctx.fillRect(can.x0, can.y0, can.x1 - can.x0, can.y1 - can.y0);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(can.x0, can.y0, can.x1 - can.x0, can.y1 - can.y0);
        // 4. a chunky ink arrow on the canopy, aimed through the door at the concourse
        ctx.save();
        ctx.translate((can.x0 + can.x1) / 2, (can.y0 + can.y1) / 2);
        ctx.rotate(p.dir === 3 ? Math.PI / 2 : p.dir === 1 ? -Math.PI / 2 : p.dir === 2 ? 0 : Math.PI);
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.moveTo(7, 0);
        ctx.lineTo(0.5, -3.4);
        ctx.lineTo(0.5, -1.4);
        ctx.lineTo(-7, -1.4);
        ctx.lineTo(-7, 1.4);
        ctx.lineTo(0.5, 1.4);
        ctx.lineTo(0.5, 3.4);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        // 5. ENTRANCE lettering inside the porch: the word does the work a 24 px awning cannot. Only the two grand
        // N/S bays are captioned — an E/W porch would crowd the roof title, and a side door is told by its canopy.
        if (ns) {
            ctx.save();
            ctx.translate((porch.x0 + porch.x1) / 2, p.dir === 3 ? porch.y0 + dp - 16 : porch.y1 - dp + 16);
            ctx.font = '900 20px "Archivo", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = INK;
            ctx.strokeText('ENTRANCE', 0, 0);
            ctx.fillStyle = '#eafcff';
            ctx.fillText('ENTRANCE', 0, 0);
            ctx.restore();
        }
    }
}

// Warm ambulance-bay canopy: a solid band along the apron-facing (south + east) roof edges, chevroned in white so it
// reads as a canopy rather than another hazard kerb.
function drawCanopyBand(color, x0, y0, rw, rh) {
    const band = Math.max(5, Math.min(rw, rh) * 0.08);
    ctx.fillStyle = color;
    ctx.fillRect(x0 + rw - band, y0, band, rh);
    ctx.fillRect(x0, y0 + rh - band, rw, band);
    ctx.fillStyle = 'rgba(244, 239, 224, 0.85)';
    for (let d = band * 0.6; d < rh; d += band * 1.6) ctx.fillRect(x0 + rw - band + 1, y0 + d, band - 2, band * 0.5);
    for (let d = band * 0.6; d < rw; d += band * 1.6) ctx.fillRect(x0 + d, y0 + rh - band + 1, band * 0.5, band - 2);
}

// Barred skylight / vent strip: a pale glass slot with ink bars over it
function drawBarredStrip(x, y, w, h) {
    ctx.fillStyle = 'rgba(207, 230, 245, 0.75)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = INK;
    if (w > h) for (let k = 3; k < w - 2; k += 6) ctx.fillRect(x + k, y, 2, h);
    else for (let k = 3; k < h - 2; k += 6) ctx.fillRect(x, y + k, w, 2);
    ctx.strokeRect(x, y, w, h);
}

// Rooftop machinery that turns a flat plate into a silhouette: elevator penthouse, ER vents, police comm mast and the
// booking wing's barred skylights. Drawn in the baked roof texture, so it costs nothing per frame.
function drawRoofDetail(kind, x0, y0, rw, rh) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = INK;
    if (kind === 'penthouse') {
        // parked in the top-left corner so the central roof stays clear for the hospital red cross
        const w = rw * 0.34;
        const h = rh * 0.18;
        const px = x0 + rw * 0.12;
        const py = y0 + rh * 0.1;
        ctx.fillStyle = 'rgba(20, 19, 15, 0.18)';
        ctx.fillRect(px + 3, py + 3, w, h); // drop shadow: the hut stands up
        ctx.fillStyle = shade('#eef2f5', 0.86);
        ctx.fillRect(px, py, w, h);
        ctx.strokeRect(px, py, w, h);
        ctx.strokeRect(px + w * 0.3, py + h * 0.34, w * 0.4, h * 0.32); // hatch
        for (const fx of [0.12, 0.72]) {
            ctx.fillStyle = INK;
            ctx.beginPath();
            ctx.arc(px + w * fx, py + h * 1.45, Math.max(2, h * 0.16), 0, Math.PI * 2);
            ctx.fill();
        }
        drawBarredStrip(px, py + h * 1.85, w * 0.55, Math.max(3, h * 0.2));
    } else if (kind === 'erVents') {
        const w = rw * 0.5;
        for (let i = 0; i < 3; i++)
            drawBarredStrip(x0 + rw * 0.18, y0 + rh * (0.22 + i * 0.2), w, Math.max(3, rh * 0.07));
    } else if (kind === 'skylights') {
        const w = rw * 0.46;
        for (let i = 0; i < 3; i++)
            drawBarredStrip(x0 + rw * 0.3, y0 + rh * (0.2 + i * 0.22), w, Math.max(3, rh * 0.08));
    } else if (kind === 'mast') {
        const cx = x0 + rw * 0.78;
        const cy = y0 + rh * 0.22;
        const r = Math.max(3, Math.min(rw, rh) * 0.05);
        ctx.fillStyle = shade('#31465f', 0.7);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        for (let i = 0; i < 3; i++) {
            const a = -Math.PI * 0.75 + i * 0.5;
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(a) * r * 3.4, cy + Math.sin(a) * r * 3.4);
        }
        ctx.stroke();
        ctx.fillStyle = 'rgba(233, 236, 240, 0.85)'; // corner spotlights
        for (const [fx, fy] of [
            [0.14, 0.14],
            [0.86, 0.86]
        ])
            ctx.fillRect(x0 + rw * fx - 2, y0 + rh * fy - 2, 4, 4);
    } else if (kind === 'bell') {
        // siren / bell hut on the hose-drying drill tower roof
        const w = rw * 0.44;
        const h = rh * 0.34;
        const bx = x0 + rw * 0.28;
        const by = y0 + rh * 0.3;
        ctx.fillStyle = 'rgba(20, 19, 15, 0.28)';
        ctx.fillRect(bx + 2, by + 2, w, h);
        ctx.fillStyle = shade('#7c241d', 1.25);
        ctx.fillRect(bx, by, w, h);
        ctx.strokeStyle = INK;
        ctx.strokeRect(bx, by, w, h);
        ctx.fillStyle = HAZARD;
        ctx.beginPath();
        ctx.arc(bx + w / 2, by + h * 0.55, Math.max(3, w * 0.3), Math.PI, 0);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(bx + w / 2, by + h * 0.72, Math.max(1.5, w * 0.06), 0, Math.PI * 2);
        ctx.fill();
    }
}

// Helipad roundel: an ink circle with a big italic H. Shared by the generic roof style 0 and police precincts.
function drawHelipad(x0, y0, rw, rh) {
    ctx.strokeStyle = 'rgba(20, 19, 15, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x0 + rw * 0.5, y0 + rh * 0.5, rw * 0.28, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(20, 19, 15, 0.55)';
    ctx.font = `italic 900 ${Math.max(10, Math.floor(rw * 0.3))}px "Archivo", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('H', x0 + rw * 0.5, y0 + rh * 0.5);
}

// Hospital: a bold Red Cross on the clinical-white plate, ink-stroked so it reads at every zoom
function drawCrossEmblem(x0, y0, rw, rh) {
    const arm = Math.min(rw, rh) * 0.2;
    const long = Math.min(rw, rh) * 0.62;
    const cx = x0 + rw * 0.5;
    const cy = y0 + rh * 0.68; // seated on the lower/street-facing half of the tall slab, clear of the penthouse
    ctx.fillStyle = ROUTE;
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2, arm * 0.16);
    ctx.beginPath();
    ctx.rect(cx - arm * 0.5, cy - long * 0.5, arm, long);
    ctx.rect(cx - long * 0.5, cy - arm * 0.5, long, arm);
    ctx.fill();
    ctx.stroke();
}

// Firehouse: a bold flame-orange shield with a white F, distinct from the hospital cross and precinct P
function drawFireShield(x0, y0, rw, rh) {
    const w = Math.min(rw, rh) * 0.5;
    const cx = x0 + rw * 0.5;
    const cy = y0 + rh * 0.42;
    const top = cy - w * 0.6;
    ctx.fillStyle = '#e5532b';
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2, w * 0.1);
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.55, top);
    ctx.lineTo(cx + w * 0.55, top);
    ctx.lineTo(cx + w * 0.55, cy);
    ctx.quadraticCurveTo(cx + w * 0.55, cy + w * 0.55, cx, cy + w * 0.72);
    ctx.quadraticCurveTo(cx - w * 0.55, cy + w * 0.55, cx - w * 0.55, cy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff6ec';
    ctx.font = `900 ${Math.max(10, Math.floor(w * 0.9))}px "Archivo", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('F', cx, cy + w * 0.08);
}

// Red/white ER kerb or yellow/black motor-pool kerb, painted as a hazard band along the apron-facing roof edges
function drawRoofCurb(kind, x0, y0, rw, rh) {
    const hot = kind === CURB.ER ? ROUTE : kind === CURB.FIRE ? '#e5532b' : HAZARD;
    const band = Math.max(4, Math.min(rw, rh) * 0.055);
    ctx.save();
    ctx.lineWidth = 0;
    const stripes = (sx, sy, w, h) => {
        const step = band * 2.4;
        for (let d = 0; d < w + h; d += step) {
            ctx.fillStyle = (Math.round(d / step) & 1) === 0 ? hot : INK;
            if (w > h) ctx.fillRect(sx + d, sy, Math.min(step, w - d), h);
            else ctx.fillRect(sx, sy + d, w, Math.min(step, h - d));
        }
    };
    stripes(x0 + rw - band, y0, band, rh); // east edge
    stripes(x0, y0 + rh - band, rw, band); // south edge
    ctx.restore();
}

// Fixed sidewalk booth: grounded, never bobs. Ringing/available phones are cyan with sound waves;
// while a job is running (or you're in a car) the booth goes quiet and grey.
export function drawPayphone(ph, nowSec) {
    const live = !mission.active;
    const ringPhase = ph.ringPhase % PHONE_RING_PERIOD;
    const ringing = live && ringPhase < PHONE_RING_ON + 0.35; // arcs linger a beat past the last bell
    ctx.save();
    if (!live) ctx.globalAlpha = 0.5;
    ctx.translate(ph.x, ph.y);
    ctx.scale(1.3, 1.3);
    ctx.translate(-ph.x, -ph.y);
    ctx.fillStyle = 'rgba(20, 19, 15, 0.3)';
    ctx.fillRect(ph.x - 7, ph.y - 6, 22, 24);
    if (live) {
        const g = ctx.createRadialGradient(ph.x, ph.y, 4, ph.x, ph.y, 30);
        g.addColorStop(0, 'rgba(53, 200, 224, 0.28)');
        g.addColorStop(1, 'rgba(53, 200, 224, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(ph.x, ph.y, 30, 0, Math.PI * 2);
        ctx.fill();
    }
    // frame
    ctx.fillStyle = '#2a2d33';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(ph.x - 9, ph.y - 14, 18, 26, 3);
    ctx.fill();
    ctx.stroke();
    // header strip
    ctx.fillStyle = live ? PHONE : '#7b7f86';
    ctx.fillRect(ph.x - 8, ph.y - 13, 16, 7);
    ctx.fillStyle = INK;
    ctx.font = '700 6px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PHONE', ph.x, ph.y - 9.5);
    // glass + handset
    ctx.fillStyle = '#14161a';
    ctx.fillRect(ph.x - 6, ph.y - 4, 12, 12);
    ctx.fillStyle = live ? HAZARD : '#8a8d93';
    ctx.fillRect(ph.x - 4, ph.y - 2, 3, 8);
    ctx.fillRect(ph.x + 1, ph.y - 2, 3, 8);
    ctx.fillRect(ph.x - 4, ph.y - 2, 8, 2);
    ctx.restore();
    if (!live) return;

    if (ringing) {
        ctx.save();
        ctx.strokeStyle = PHONE;
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        for (let i = 0; i < 3; i++) {
            const t = (((ringPhase * 1.8 + i / 3) % 1) + 1) % 1;
            ctx.globalAlpha = (1 - t) * 0.9;
            const r = 18 + t * 28;
            for (const side of [0, Math.PI]) {
                ctx.beginPath();
                ctx.arc(ph.x, ph.y - 2, r, side - 0.6, side + 0.6);
                ctx.stroke();
            }
        }
        ctx.restore();
    }
    if (Math.hypot(player.x - ph.x, player.y - ph.y) < 170) {
        const bob = Math.sin(nowSec * 6) * 2;
        const label = player.inCar ? 'ON FOOT' : 'CALL';
        const by = ph.y - 44 + bob;
        ctx.save();
        ctx.font = '700 13px "Barlow Condensed", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const w = ctx.measureText(label).width + 14;
        ctx.fillStyle = PAPER;
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(ph.x - w / 2, by - 9, w, 18, 6);
        ctx.moveTo(ph.x - 4, by + 9);
        ctx.lineTo(ph.x, by + 14);
        ctx.lineTo(ph.x + 4, by + 9);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.fillText(label, ph.x, by + 1);
        ctx.restore();
    }
}

// Floating arcade pickup: color-coded pulsing ground ring, hover bob and an occasional glint
export function drawPickup(pk, nowSec) {
    const seed = pk.seed || 0;
    // A temporary drop (enemy weapon) blinks out over its last 4 s, exactly like a cash wad.
    if (pk.ttl !== undefined && pk.ttl <= 4 && Math.sin(nowSec * 20) < 0) return;
    if (pk.timer > 0) {
        // collected: only a faint dashed mark shows the spot will come back
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.arc(pk.x, pk.y + 3, 14, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        return;
    }
    const bounce = Math.sin(nowSec * 5 + seed) * 3;
    const ringR = 22 + Math.sin(nowSec * 4 + seed) * 3;
    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = pk.color;
    ctx.beginPath();
    ctx.arc(pk.x, pk.y + 3, ringR, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = pk.color;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = 'rgba(20, 19, 15, 0.3)';
    ctx.beginPath();
    ctx.arc(pk.x + 2, pk.y + 5, 16 - bounce * 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pk.x, pk.y + bounce, 16, 0, Math.PI * 2);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(pk.x, pk.y + bounce, 13.5, 0, Math.PI * 2);
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.strokeStyle = pk.color;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.font = '700 13px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
        pk.kind === 'weapon' ? WEAPON_TAG[pk.slot] || 'GUN' : PICKUP_LABEL[pk.kind] || '?',
        pk.x,
        pk.y + bounce + 1
    );

    // glint: a 4-point sparkle for ~0.25s every 2.4s
    const gp = (nowSec + seed) % 2.4;
    if (gp < 0.25) {
        const sz = 7 * Math.sin((gp / 0.25) * Math.PI);
        const gx = pk.x + 10;
        const gy = pk.y + bounce - 11;
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, gy - sz);
        ctx.lineTo(gx + sz * 0.25, gy - sz * 0.25);
        ctx.lineTo(gx + sz, gy);
        ctx.lineTo(gx + sz * 0.25, gy + sz * 0.25);
        ctx.lineTo(gx, gy + sz);
        ctx.lineTo(gx - sz * 0.25, gy + sz * 0.25);
        ctx.lineTo(gx - sz, gy);
        ctx.lineTo(gx - sz * 0.25, gy - sz * 0.25);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
    }
}

const PICKUP_LABEL = { armor: 'ARM', health: 'HP', bribe: '$', cash: '$' };
// Three-letter badges for weapon drops / stashes, indexed by weapon slot.
const WEAPON_TAG = ['FST', 'PST', 'SHG', 'SMG', 'MOL', 'GRN', 'FLM', 'RKT'];

// Flickering burning-ground patch (molotov puddle / flamethrower embers). Purely decorative, bounded to 24 pools.
export function drawFirePool(pool, nowSec) {
    const t = nowSec * 7 + (pool.seq || 0) * 1.7;
    const r = pool.r;
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#1c1611';
    ctx.beginPath();
    ctx.arc(pool.x, pool.y, r * 0.92, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + Math.sin(t * 0.6 + i) * 0.4;
        const rr = r * (0.35 + 0.35 * (0.5 + 0.5 * Math.sin(t + i * 2.1)));
        const fx = pool.x + Math.cos(a) * r * 0.42;
        const fy = pool.y + Math.sin(a) * r * 0.42;
        const h = 10 + 8 * (0.5 + 0.5 * Math.sin(t * 1.3 + i * 1.7));
        ctx.globalAlpha = 0.75;
        ctx.fillStyle = i % 3 === 0 ? '#ffd400' : i % 2 ? '#ff8a2a' : '#ff5a1f';
        ctx.beginPath();
        ctx.moveTo(fx - rr * 0.35, fy + rr * 0.25);
        ctx.quadraticCurveTo(fx, fy - h, fx + rr * 0.35, fy + rr * 0.25);
        ctx.closePath();
        ctx.fill();
    }
    ctx.restore();
}

// Persistent wanted-car checklist beside the export bay
const BOARD_ROWS = [
    ['hellcrab', 'HELLCRAB GTS'],
    ['blitz', 'BLITZ V8'],
    ['cabbie', 'CABBIE'],
    ['bumbler', 'BUMBLER']
];
export function drawExportBoard() {
    const { x, y } = LANDMARKS.exportBoard;
    if (Math.abs(x - camera.x) > view.w / camera.zoom || Math.abs(y - camera.y) > view.h / camera.zoom) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(20, 19, 15, 0.3)';
    ctx.fillRect(-52, -50, 112, 108);
    ctx.fillStyle = INK;
    ctx.fillRect(-56, -54, 112, 108);
    ctx.fillStyle = HAZARD;
    ctx.fillRect(-56, -54, 112, 20);
    ctx.fillStyle = INK;
    ctx.font = 'italic 900 14px "Archivo", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('EXPORT ORDERS', 0, -43);
    ctx.textAlign = 'left';
    ctx.font = '700 13px "Barlow Condensed", sans-serif';
    BOARD_ROWS.forEach(([key, label], i) => {
        const ry = -20 + i * 20;
        ctx.strokeStyle = HAZARD;
        ctx.lineWidth = 2;
        ctx.strokeRect(-48, ry - 6, 12, 12);
        if (exportBoard[key]) {
            ctx.strokeStyle = '#6ee787';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(-46, ry);
            ctx.lineTo(-42, ry + 4);
            ctx.lineTo(-37, ry - 6);
            ctx.stroke();
        }
        ctx.fillStyle = exportBoard[key] ? '#6ee787' : PAPER;
        ctx.fillText(label, -30, ry + 1);
    });
    ctx.restore();
}

const lerpPt = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const leanPt = (p, vpSx, vpSy, h) => ({ x: p.x + (p.x - vpSx) * h, y: p.y + (p.y - vpSy) * h });

// Roller shutter (slides up as it opens), door housing and the neon shop sign, always at full alpha
export function drawBayFront(b, s00, s10, s11, s01, vpSx, vpSy, h) {
    const bay = b.bay;
    const info = BAY_INFO[bay.type];
    // entrance edge corners in screen space (dir 0 E, 1 S, 2 W, 3 N)
    const [e0, e1] = [
        [s10, s11],
        [s11, s01],
        [s01, s00],
        [s00, s10]
    ][bay.dir];
    const door = Math.min(0.12, h * 0.8);
    const top0 = leanPt(e0, vpSx, vpSy, door);
    const top1 = leanPt(e1, vpSx, vpSy, door);
    // shutter panel: lower edge rises as it opens
    const lo = bay.shutter * door;
    if (bay.shutter < 0.98) {
        const a0 = leanPt(e0, vpSx, vpSy, lo);
        const a1 = leanPt(e1, vpSx, vpSy, lo);
        ctx.fillStyle = '#9aa1a8';
        ctx.beginPath();
        ctx.moveTo(a0.x, a0.y);
        ctx.lineTo(a1.x, a1.y);
        ctx.lineTo(top1.x, top1.y);
        ctx.lineTo(top0.x, top0.y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(20, 19, 15, 0.55)';
        ctx.lineWidth = 1.5;
        for (let k = 1; k < 7; k++) {
            const t = k / 7;
            const p = lerpPt(a0, top0, t);
            const q = lerpPt(a1, top1, t);
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
        }
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.stroke();
    }
    // door housing
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(top0.x, top0.y);
    ctx.lineTo(top1.x, top1.y);
    ctx.stroke();
    // red buzzer flash on a rejection
    if (bay.state === 'reject' && Math.floor(performance.now() / 150) % 2 === 0) {
        const m = lerpPt(top0, top1, 0.5);
        ctx.fillStyle = '#ff2a2a';
        ctx.beginPath();
        ctx.arc(m.x, m.y, 9 * Math.max(0.6, camera.zoom), 0, Math.PI * 2);
        ctx.fill();
    }
    // neon awning sign on the roof lip above the door
    const r0 = leanPt(e0, vpSx, vpSy, h);
    const r1 = leanPt(e1, vpSx, vpSy, h);
    const m = lerpPt(r0, r1, 0.5);
    const fs = Math.max(9, 17 * camera.zoom);
    ctx.font = `italic 900 ${fs}px "Archivo", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(info.label).width + 14;
    const pulse = 0.8 + Math.sin(performance.now() * 0.008 + bay.tx) * 0.2;
    ctx.fillStyle = INK;
    ctx.fillRect(Math.round(m.x - tw / 2), Math.round(m.y - fs * 0.7), Math.round(tw), Math.round(fs * 1.4));
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = info.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(
        Math.round(m.x - tw / 2) + 1,
        Math.round(m.y - fs * 0.7) + 1,
        Math.round(tw) - 2,
        Math.round(fs * 1.4) - 2
    );
    ctx.fillStyle = info.color;
    ctx.fillText(info.label, m.x, m.y + 1);
    ctx.globalAlpha = 1;
}

export function drawCharacter(
    x,
    y,
    angle,
    shirtColor,
    headColor,
    cycle = 0,
    isPlayer = false,
    moving = true,
    salt = 0,
    hair = null
) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const armed = isPlayer && player.weaponIdx > 0 && !player.lowReady;
    if (isPlayer && GRIME.drawPlayer(ctx, cycle, moving, armed)) {
        // gun drawn in the sprite's hand
    } else if (hair && GRIME.drawNpc(ctx, cycle, moving, shirtColor, hair, headColor)) {
        // recoloured NPC sprite
    } else {
        GRIME.drawPed(ctx, cycle, performance.now() * 0.001, salt, shirtColor, headColor, moving);
        if (armed) {
            ctx.fillStyle = '#27272a';
            ctx.fillRect(4, 2, 11, 3.5);
        }
    }
    ctx.restore();
}
export function carGrime(c) {
    if (c._grime) return c._grime;
    c._gs = c._gs || ((Math.random() * 1e9) | 0) + 1;
    const skin = skinOf(c);
    const R = 2,
        w = skin ? skin.dw : c.spec.w,
        l = c.spec.l,
        cv = document.createElement('canvas');
    cv.width = Math.ceil(l * R);
    cv.height = Math.ceil(w * R);
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    let a = c._gs;
    const r = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    g.scale(R, R);
    g.save();
    g.beginPath();
    g.roundRect(0, 0, l, w, c.spec.isTank ? 3 : 7);
    g.clip();
    for (let i = 0; i < 90; i++) {
        g.fillStyle = `rgba(20,19,15,${(r() * 0.22).toFixed(2)})`;
        g.fillRect(r() * l, r() * w, 0.8 + r() * 1.2, 0.8 + r());
    }
    for (let i = 0; i < 2; i++) {
        // oil stains, heavier toward the engine end
        const x = l * (0.65 + r() * 0.3),
            y = r() * w,
            k = 5 + r() * 6;
        const gr = g.createRadialGradient(x, y, 0, x, y, k);
        gr.addColorStop(0, 'rgba(30,22,14,0.35)');
        gr.addColorStop(1, 'rgba(30,22,14,0)');
        g.fillStyle = gr;
        g.fillRect(x - k, y - k, k * 2, k * 2);
    }
    const rusty = r() < 0.7;
    if (rusty)
        for (let i = 0; i < 4; i++) {
            // rust creeping in from the edges
            const x = r() < 0.5 ? r() * l : r() < 0.5 ? 1 : l - 1,
                y = x <= 1 || x >= l - 1 ? r() * w : r() < 0.5 ? 1 : w - 1,
                k = 3 + r() * 5;
            const gr = g.createRadialGradient(x, y, 0, x, y, k);
            gr.addColorStop(0, 'rgba(140,70,25,0.55)');
            gr.addColorStop(1, 'rgba(140,70,25,0)');
            g.fillStyle = gr;
            g.fillRect(x - k, y - k, k * 2, k * 2);
        }
    g.strokeStyle = 'rgba(20,19,15,0.25)';
    g.lineWidth = 0.8; // scratches
    for (let i = 0; i < 3; i++) {
        const x = r() * l,
            y = r() * w;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + (r() - 0.5) * 14, y + (r() - 0.5) * 6);
        g.stroke();
    }
    g.restore();
    if (skin) {
        // Keep the grime inside the sprite's silhouette (sprite art is nose-up, the grime canvas nose-right)
        g.save();
        g.globalCompositeOperation = 'destination-in';
        g.translate(l / 2, w / 2);
        g.rotate(Math.PI / 2);
        g.drawImage(skin.mask, -skin.dw / 2, -skin.dh / 2, skin.dw, skin.dh);
        g.restore();
    }
    return (c._grime = cv);
}

// Car bomb: satchel on the roof; once armed it blinks red/orange, faster as the fuse runs down
export function drawCarBomb(c, nowSec, l) {
    if (!c.hasBomb || c.hp <= 0) return;
    const x = -l * 0.1;
    ctx.fillStyle = INK;
    ctx.fillRect(x, -5, 10, 10);
    let col = '#5a1a1a';
    let glow = false;
    if (c.bombArmed) {
        const s = Math.sin(nowSec * (16 + (5 - Math.min(5, c.bombTimer)) * 8));
        col = s > 0 ? '#ff2a2a' : '#ff8a2a';
        glow = s > 0;
    }
    ctx.fillStyle = col;
    ctx.fillRect(x + 3, -2, 4, 4);
    if (c.bombArmed) {
        ctx.fillRect(x, -5, 2, 2);
        ctx.fillRect(x + 8, 3, 2, 2);
    }
    if (glow) {
        ctx.globalAlpha = 0.35;
        ctx.beginPath();
        ctx.arc(x + 5, 0, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
    }
}

// Spike strips (glittering steel) and wooden police sawhorses laid out by roadblocks
export function drawLawProps(nowSec, halfW, halfH) {
    for (const s of spikeStrips) {
        if (Math.abs(s.x - camera.x) > halfW + 60 || Math.abs(s.y - camera.y) > halfH + 60) continue;
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.angle);
        const L = s.len;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
        ctx.fillRect(-L / 2 + 2, -2.5, L, 7);
        ctx.fillStyle = '#4b5563';
        ctx.fillRect(-L / 2, -3.5, L, 7);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1;
        ctx.strokeRect(-L / 2, -3.5, L, 7);
        let i = 0;
        for (let x = -L / 2 + 3; x < L / 2 - 2; x += 5, i++) {
            ctx.fillStyle = '#e5e7eb';
            ctx.beginPath();
            ctx.moveTo(x, -3.5);
            ctx.lineTo(x + 2, -7.5);
            ctx.lineTo(x + 4, -3.5);
            ctx.moveTo(x, 3.5);
            ctx.lineTo(x + 2, 7.5);
            ctx.lineTo(x + 4, 3.5);
            ctx.fill();
            if (Math.sin(nowSec * 6 + i * 1.7) > 0.85) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(x + 1, -1, 2, 2); // glint
            }
        }
        ctx.restore();
    }
    for (const rb of roadblocks) {
        for (const pr of rb.props) {
            if (pr.hit && pr.life <= 0) continue;
            if (Math.abs(pr.x - camera.x) > halfW + 40 || Math.abs(pr.y - camera.y) > halfH + 40) continue;
            ctx.save();
            ctx.translate(pr.x, pr.y);
            ctx.rotate(pr.angle);
            if (pr.hit) ctx.globalAlpha = Math.max(0, pr.life / 0.8);
            ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
            ctx.fillRect(-14, -2, 30, 9);
            ctx.fillStyle = '#f5f1e6';
            ctx.fillRect(-15, -4, 30, 8);
            ctx.fillStyle = '#e8731a';
            for (let k = 0; k < 4; k++) ctx.fillRect(-15 + k * 8, -4, 4, 8);
            ctx.strokeStyle = INK;
            ctx.lineWidth = 1;
            ctx.strokeRect(-15, -4, 30, 8);
            ctx.fillStyle = INK;
            ctx.fillRect(-12, -6, 2, 3);
            ctx.fillRect(10, -6, 2, 3);
            ctx.restore();
        }
    }
}

// Orbiting Navigation Arrows around Player!
// Gold = go there, red = kill/destroy it, cyan = a ringing payphone. The arrow reads out live meters and
// hands off to a bouncing chevron over the target once it is on screen.
let navBlend = 0;
let navLastT = 0;
export function drawNavigationArrows(shakeX, shakeY, out) {
    const pScreen = worldToScreen(player.x, player.y, shakeX, shakeY);
    const now = performance.now() * 0.001;
    const dt = Math.min(0.1, now - navLastT);
    navLastT = now;

    // 1. Main arrow -> active mission target OR nearest payphone
    let targetX = null;
    let targetY = null;
    let arrowColor;

    if (mission.active) {
        targetX = mission.targetX;
        targetY = mission.targetY;
        arrowColor = mission.kind === 'kill' ? ROUTE : HAZARD;
    } else {
        // Point at a booth that actually hands out a job. The runner stamps `ph.hasJob` while no mission is active, so the
        // renderer stays free of mission imports and a failed job (or a respawn across town) still guides you to work.
        let bestD = Infinity;
        let fallbackD = Infinity;
        let fallback = null;
        for (const ph of payphones) {
            const d = Math.hypot(ph.x - player.x, ph.y - player.y);
            if (ph.hasJob && d < bestD) {
                bestD = d;
                targetX = ph.x;
                targetY = ph.y;
            }
            if (d < fallbackD) {
                fallbackD = d;
                fallback = ph;
            }
        }
        if (targetX === null && fallback) {
            targetX = fallback.x;
            targetY = fallback.y;
        }
        arrowColor = PHONE;
    }

    if (targetX === null) {
        navBlend = 0;
    } else {
        const dist = Math.hypot(targetX - player.x, targetY - player.y);
        // Level-aware readout: a target on another garage deck says which way the floor is (▲2 / ▼1).
        const tLevel = mission.active ? (mission.targetLevel ?? 0) : 0;
        const pLevel = player.level ?? 0;
        const floorTag = tLevel > pLevel ? ` ▲${tLevel - pLevel}` : tLevel < pLevel ? ` ▼${pLevel - tLevel}` : '';
        const label = `${Math.round(dist * METERS_PER_PX)}m${floorTag}`;
        // only job targets hand off to a chevron; a booth already has its own waves + CALL bubble
        const handoff = mission.active && isOnScreen(targetX, targetY, -60);
        navBlend += ((handoff ? 1 : 0) - navBlend) * Math.min(1, dt * 8);
        if (dist > 95 && navBlend < 0.99) {
            out.arrow(
                pScreen.x,
                pScreen.y,
                Math.atan2(targetY - player.y, targetX - player.x),
                68,
                arrowColor,
                label,
                1 - navBlend
            );
        }
        if (navBlend > 0.01) {
            const sp = worldToScreen(targetX, targetY, shakeX, shakeY);
            out.chevron(sp.x, sp.y - 46 - Math.abs(Math.sin(now * 6)) * 8, arrowColor, label, navBlend);
        }
    }

    // 2. Blue Arrow -> Nearest Spray-B-Gone bay when Wanted!
    if (Math.floor(player.wanted) >= 1) {
        let bestSp = null;
        let bestD = Infinity;
        for (const sp of bays) {
            if (sp.type !== 'spray') continue;
            const d = Math.hypot(sp.ex - player.x, sp.ey - player.y);
            if (d < bestD) {
                bestD = d;
                bestSp = sp;
            }
        }
        if (bestSp && bestD > 95) {
            out.arrow(pScreen.x, pScreen.y, Math.atan2(bestSp.ey - player.y, bestSp.ex - player.x), 86, WATER);
        }
    }
}

// On foot, a fast car that will run you down and is still off screen gets a red edge chevron pointing at it
export function drawDangerChevrons(shakeX, shakeY, nowSec, out) {
    if (player.inCar || player.deadTimer > 0) return;
    const threats = [];
    for (const c of cars) {
        if (c.hp <= 0 || c.airborne || c.sink > 0) continue;
        const speed = Math.hypot(c.vx, c.vy);
        if (speed < DANGER_MIN_SPEED) continue;
        const ux = c.vx / speed;
        const uy = c.vy / speed;
        const rx = player.x - c.x;
        const ry = player.y - c.y;
        const along = rx * ux + ry * uy;
        if (along <= 0) continue; // driving away
        const eta = along / speed;
        if (eta >= DANGER_MAX_ETA || Math.abs(rx * uy - ry * ux) >= DANGER_MAX_MISS) continue;
        if (isOnScreen(c.x, c.y, 0)) continue; // already visible: the player can see it coming
        threats.push({ c, eta });
    }
    if (!threats.length) return;
    threats.sort((a, b) => a.eta - b.eta);
    const cx = view.w * 0.5;
    const cy = view.h * 0.5;
    const mx = 30;
    const myTop = Math.max(30, view.insetTop + 24);
    for (const { c, eta } of threats.slice(0, DANGER_MAX_COUNT)) {
        const sp = worldToScreen(c.x, c.y, shakeX, shakeY);
        const dx = sp.x - cx;
        const dy = sp.y - cy;
        // Where the ray from the screen centre to the car leaves the (HUD-inset) view rectangle
        const t = Math.min(
            (cx - mx) / Math.max(1e-3, Math.abs(dx)),
            (dy < 0 ? cy - myTop : cy - 30) / Math.max(1e-3, Math.abs(dy))
        );
        const blink = 0.65 + 0.35 * Math.sin(nowSec * 22);
        out.arrow(cx + dx * t, cy + dy * t, Math.atan2(dy, dx), 0, '#ff3b30', null, eta < 0.6 ? 1 : blink);
    }
}

// Bouncing downward chevron glyph centred on the origin (the Pixi HUD bakes it once per colour)
export function drawChevronGlyph(color) {
    ctx.fillStyle = color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 14);
    ctx.lineTo(-13, -4);
    ctx.lineTo(-5, -4);
    ctx.lineTo(-5, -10);
    ctx.lineTo(5, -10);
    ctx.lineTo(5, -4);
    ctx.lineTo(13, -4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
}

export function drawDistancePill(x, y, label) {
    ctx.font = '700 15px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - 9, w, 18, 6);
    ctx.fill();
    ctx.fillStyle = PAPER;
    ctx.fillText(label, x, y + 1);
}

// Arrow glyph centred on the origin, pointing along +x (the Pixi HUD bakes it once per colour)
export function drawArrowGlyph(color) {
    ctx.scale(1.25, 1.25);
    ctx.shadowColor = 'rgba(20, 19, 15, 0.35)';
    ctx.shadowOffsetY = 3;
    ctx.shadowBlur = 4;
    ctx.fillStyle = color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(-8, -9);
    ctx.lineTo(-3, 0);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.stroke();
}
