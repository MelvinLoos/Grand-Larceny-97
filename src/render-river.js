import { MAP_SIZE, TILE, T_RAMP } from './config.js';
import { cv } from './foliage.js';
import { GRIME } from './grime.js';
import { HAZARD, INK, WATER } from './palette.js';
import { RIVER, isChannel } from './river.js';
import { QUAYS } from './sim/barge.js';
import { barriersAt } from './world/barriers.js';
import { INLETS, RIVER_SLIPS, WATER_DECOR } from './world/plan.js';
import { bldgMeta, mapGrid } from './state.js';

// --- RIVER, BRIDGES, SEAWALLS & THE BROKEN DRAWBRIDGE (ground + overlay passes) ---
// Everything is flat rect art with ink casings, snapped to whole pixels: no per-frame allocation.
const T = TILE;
const LIP = T / 2;
const STEEL = '#8f9aa6';
const STEEL_HI = '#c3ccd5';
const CONCRETE = '#b9b2a0';
const AMBER = '#ffb000';
const isBridge = (tx, ty) => bldgMeta[ty]?.[tx]?.kind === 'bridge';

// Bridge and ramp tiles whose guardrails are drawn after the cars (rails stand taller than a deck car)
export const overlayTiles = [];

// Water tiles: river tint, glints, wave scanlines, seawall shadow, piers under the bridges, slipways
export function drawWaterDecor(g, tx, ty, x, y, nowMs) {
    const t = nowMs * 0.001;
    const river = isChannel(tx, ty);
    if (river) {
        g.fillStyle = 'rgba(16, 96, 112, 0.22)';
        g.fillRect(x, y, T + 1, T + 1);
    }
    // wave scanlines drifting down the channel
    g.fillStyle = 'rgba(236, 244, 240, 0.10)';
    for (let k = 0; k < 2; k++) {
        const yy = (((t * 14 + k * 72 + tx * 31 + ty * 17) % T) + T) % T;
        g.fillRect(x, Math.round(y + yy), T + 1, 2);
    }
    // specular glints
    for (let k = 0; k < 5; k++) {
        const h = ((tx * 73856093) ^ (ty * 19349663) ^ (k * 83492791)) >>> 0;
        const s = Math.sin(t * 2.3 + (h & 255) * 0.05);
        if (s < 0.62) continue;
        g.fillStyle = s > 0.9 ? '#f2f8f6' : '#9fd8e6';
        g.fillRect(Math.round(x + (h % 118)), Math.round(y + ((h >> 8) % 136)), s > 0.9 ? 12 : 8, 2);
    }

    // The bridge above casts its shadow south onto the water. Piers belong only to the outer bank columns: the centre
    // channel (tx 28) stays 100% open water so the barge never sails through a concrete pillar (PR 17).
    if (isBridge(tx, ty - 1)) {
        g.fillStyle = 'rgba(8, 28, 48, 0.30)';
        g.fillRect(x, y, T + 1, 34);
        g.fillStyle = 'rgba(8, 28, 48, 0.16)';
        g.fillRect(x, y + 34, T + 1, 14);
        if (tx !== RIVER.x0 + 1) drawPier(g, x + 56, y, false);
    }
    if (isBridge(tx, ty + 1) && tx !== RIVER.x0 + 1) drawPier(g, x + 56, y + T - 30, true);

    if (ty === MAP_SIZE - 1 && RIVER.slips.includes(tx)) drawSlipway(g, x, y);
    drawPermanentPiers(g, tx, y);
    drawMarina(g, tx, ty, x, y);
    drawNavAids(g, tx, ty, x, y);
}

// --- MARINA, CHANNEL BUOYS AND SLIP BEACONS (pass 1 / A6) ---
// Static ground art baked with the page: nothing here is a barrier, a collider or part of the barge's path. Hulls sit
// only in the interior row of the Parkside cove, buoys hug the channel banks outside the shallows, and a red / green
// beacon pair marks the mouth of each river slip. Placement is hash-driven from the plan data, so it needs no RNG.
const COVE = INLETS.find((r) => r.id === WATER_DECOR.marina);
const HULLS = ['#f2efe4', '#d23a2a', '#2f6db5', '#e8c46a', '#f2efe4'];
const PORT = '#d23a2a';
const STARBOARD = '#2fa84f';
// slip mouths: the tiles on the cut bank avenue at each end of the slip, red to the north and green to the south
const BEACONS = RIVER_SLIPS.filter((r) => WATER_DECOR.beaconSlips.includes(r.id)).flatMap((r) => [
    { tx: r.cutArterials[0], ty: r.y0, north: true },
    { tx: r.cutArterials[0], ty: r.y1, north: false }
]);

function drawMarina(g, tx, ty, x, y) {
    if (!COVE || tx < COVE.x0 || tx > COVE.x1 || ty <= COVE.y0 || ty >= COVE.y1) return;
    const h = ((tx * 73856093) ^ (ty * 19349663)) >>> 0;
    if (h % 3 !== 0) return;
    const bx = x + 22 + ((h >> 3) % 36);
    const by = y + 40 + ((h >> 9) % 48);
    g.fillStyle = 'rgba(8, 28, 48, 0.3)';
    g.fillRect(bx + 3, by + 4, 60, 26);
    g.fillStyle = 'rgba(236, 244, 240, 0.5)'; // wake
    g.fillRect(bx - 14, by + 11, 12, 3);
    g.beginPath();
    g.moveTo(bx, by);
    g.lineTo(bx + 46, by);
    g.lineTo(bx + 66, by + 13);
    g.lineTo(bx + 46, by + 26);
    g.lineTo(bx, by + 26);
    g.closePath();
    g.fillStyle = HULLS[(h >> 14) % HULLS.length];
    g.fill();
    g.strokeStyle = INK;
    g.lineWidth = 2;
    g.stroke();
    g.fillStyle = '#f7f4ea'; // cabin
    g.fillRect(bx + 12, by + 6, 22, 14);
    g.lineWidth = 1.5;
    g.strokeRect(bx + 12, by + 6, 22, 14);
}

function drawBeacon(g, cx, cy, color) {
    g.fillStyle = 'rgba(8, 28, 48, 0.3)';
    g.beginPath();
    g.arc(cx + 4, cy + 4, 11, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#e8e4d8';
    g.strokeStyle = INK;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, 10, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = color;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(cx, cy, 6, 0, Math.PI * 2);
    g.fill();
    g.stroke();
}

function drawBuoy(g, cx, cy, color) {
    g.fillStyle = 'rgba(8, 28, 48, 0.3)';
    g.beginPath();
    g.arc(cx + 3, cy + 3, 9, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = color;
    g.strokeStyle = INK;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, 8, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#f2f8f6';
    g.fillRect(cx - 8, cy - 1.5, 16, 3);
}

const nearDeck = (ty) => [...RIVER.decks, ...RIVER.passRows, RIVER.broken].some((d) => Math.abs(ty - d) <= 1);
const onPier = (wx, wy) =>
    QUAYS.some((q) => wx > q.pier.x0 - 16 && wx < q.pier.x1 + 16 && wy > q.pier.y0 - 16 && wy < q.pier.y1 + 16);

function drawNavAids(g, tx, ty, x, y) {
    for (const b of BEACONS)
        if (b.tx === tx && b.ty === ty)
            drawBeacon(g, x + T / 2, b.north ? y + 58 : y + T - 58, b.north ? PORT : STARBOARD);
    if (!isChannel(tx, ty) || ty % 6 !== 3 || nearDeck(ty)) return;
    if (tx === RIVER.x0 && !onPier(x + 58, y + T / 2)) drawBuoy(g, x + 58, y + T / 2, PORT);
    else if (tx === RIVER.x1 && !onPier(x + T - 58, y + T / 2)) drawBuoy(g, x + T - 58, y + T / 2, STARBOARD);
}

// A permanent concrete/timber Ro-Ro pier: deck slab, plank joints, hazard kerbs, a head capstone and a berth plate.
// Drawn from the QUAYS rects so the same art shows on every tile the pier crosses (PR 17).
function drawPermanentPiers(g, tx, y) {
    const x = tx * T;
    for (const q of QUAYS) {
        const p = q.pier;
        const ix0 = Math.max(x, p.x0);
        const ix1 = Math.min(x + T, p.x1);
        const iy0 = Math.max(y, p.y0);
        const iy1 = Math.min(y + T, p.y1);
        if (ix1 <= ix0 || iy1 <= iy0) continue;
        g.fillStyle = '#a8a291';
        g.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
        g.fillStyle = 'rgba(20, 19, 15, 0.14)';
        for (let k = p.x0 + 8; k < p.x1; k += 11) {
            const a = Math.max(ix0, k);
            const b = Math.min(ix1, k + 1);
            if (b > a) g.fillRect(a, iy0 + 3, b - a, iy1 - iy0 - 6);
        }
        // shadow on the water side, then the hazard kerbs along both long edges
        g.fillStyle = 'rgba(8, 28, 48, 0.28)';
        if (p.y0 >= y && p.y0 < y + T) g.fillRect(ix0, p.y0 - 4, ix1 - ix0, 4);
        if (p.y1 > y && p.y1 <= y + T) g.fillRect(ix0, p.y1, ix1 - ix0, 4);
        for (let k = ix0, i = Math.round(ix0 / 12); k < ix1; k += 12, i++) {
            const w = Math.min(12, ix1 - k);
            if (p.y0 >= y && p.y0 < y + T) {
                g.fillStyle = i & 1 ? INK : HAZARD;
                g.fillRect(k, p.y0, w, 6);
            }
            if (p.y1 > y && p.y1 <= y + T) {
                g.fillStyle = i & 1 ? INK : HAZARD;
                g.fillRect(k, p.y1 - 6, w, 6);
            }
        }
        // head capstone at the river end
        if (q.headX >= ix0 && q.headX < ix1) {
            g.fillStyle = '#9a9588';
            g.fillRect(q.headX - 4, iy0, 8, iy1 - iy0);
            g.fillStyle = 'rgba(236, 230, 210, 0.5)';
            g.fillRect(q.headX - 1, iy0, 2, iy1 - iy0);
        }
        // berth plate on the row containing the pier centre
        const cy = (p.y0 + p.y1) / 2;
        if (y <= cy && cy < y + T) {
            g.fillStyle = 'rgba(236, 230, 210, 0.6)';
            g.font = 'italic 900 22px "Archivo", sans-serif';
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText(q.id === 'north' ? 'N1' : 'S1', (p.x0 + p.x1) / 2, cy);
        }
    }
}

function drawPier(g, x, y, nearBridgeAbove) {
    g.fillStyle = INK;
    g.fillRect(x - 2, y - 2, 36, 34);
    g.fillStyle = '#9a9588';
    g.fillRect(x, y, 32, 30);
    g.fillStyle = '#b9b2a0';
    g.fillRect(x, y, 32, 5);
    g.fillStyle = 'rgba(20, 19, 15, 0.25)';
    g.fillRect(x + 22, y, 10, 30);
    g.fillStyle = 'rgba(242, 248, 246, 0.8)'; // foam where the water meets the pillar
    g.fillRect(x - 3, nearBridgeAbove ? y - 4 : y + 27, 38, 3);
}

function drawSlipway(g, x, y) {
    g.fillStyle = INK;
    g.fillRect(x + 6, y - 2, T - 12, 92);
    g.fillStyle = '#a8a291';
    g.fillRect(x + 9, y, T - 18, 88);
    g.fillStyle = 'rgba(20, 19, 15, 0.28)';
    for (let k = 10; k < 88; k += 11) g.fillRect(x + 9, y + k, T - 18, 2);
    g.fillStyle = 'rgba(16, 96, 112, 0.45)'; // the wet end disappears under the surface
    g.fillRect(x + 9, y + 62, T - 18, 26);
}

// Ground-level street furniture lying in a water tile: seawall parapets, ladders, bollards, sawhorses
export function drawTileBarriers(g, tx, ty) {
    const list = barriersAt(tx, ty);
    if (!list) return;
    for (const b of list) {
        if (b.broken || b.open || b.kind === 'rail' || b.level > 0) continue; // retracted arms (bascule / berth) are passable; stacked-floor barriers are drawn by render/garages.js
        const w = b.x1 - b.x0;
        const h = b.y1 - b.y0;
        if (b.kind === 'wall' || b.kind === 'ladder') {
            // shadow on the water side (the parapet is the dark edge of the quay)
            if (b.d !== undefined) {
                g.fillStyle = 'rgba(8, 28, 48, 0.30)';
                if (b.d === 0) g.fillRect(b.x0 - 18, b.y0, 18, h);
                else if (b.d === 2) g.fillRect(b.x1, b.y0, 18, h);
                else if (b.d === 1) g.fillRect(b.x0, b.y0 - 18, w, 18);
                else g.fillRect(b.x0, b.y1, w, 18);
            }
            g.fillStyle = CONCRETE;
            g.fillRect(b.x0, b.y0, w, h);
            g.strokeStyle = INK;
            g.lineWidth = 2;
            g.strokeRect(b.x0 + 1, b.y0 + 1, w - 2, h - 2);
            g.fillStyle = 'rgba(236, 230, 210, 0.55)'; // lit top edge, land side
            if (b.d === 0) g.fillRect(b.x1 - 5, b.y0 + 2, 3, h - 4);
            else if (b.d === 2) g.fillRect(b.x0 + 2, b.y0 + 2, 3, h - 4);
            else if (b.d === 1) g.fillRect(b.x0 + 2, b.y1 - 5, w - 4, 3);
            else g.fillRect(b.x0 + 2, b.y0 + 2, w - 4, 3);
            if (b.kind === 'ladder') drawLadder(g, b);
            else {
                g.fillStyle = 'rgba(20, 19, 15, 0.22)';
                if (w > h) for (let k = 36; k < w; k += 36) g.fillRect(b.x0 + k, b.y0 + 2, 2, h - 4);
                else for (let k = 36; k < h; k += 36) g.fillRect(b.x0 + 2, b.y0 + k, w - 4, 2);
            }
        } else if (b.kind === 'bollard') {
            g.fillStyle = 'rgba(8, 28, 48, 0.25)';
            g.fillRect(b.d === 0 ? b.x0 - 14 : b.x1, b.y0, 14, h);
            for (let yy = b.y0 + 8; yy < b.y1 - 4; yy += 26) {
                const cx = (b.x0 + b.x1) / 2;
                g.fillStyle = INK;
                g.fillRect(cx - 7, yy - 1, 14, 14);
                g.fillStyle = '#8b5a45';
                g.fillRect(cx - 5, yy + 1, 10, 10);
                g.fillStyle = '#c89a6a';
                g.fillRect(cx - 5, yy + 1, 10, 3);
            }
        } else if (b.kind === 'sawhorse') {
            g.fillStyle = INK;
            g.fillRect(b.x0 - 1, b.y0 - 1, w + 2, h + 2);
            for (let yy = b.y0, i = 0; yy < b.y1; yy += 14, i++) {
                g.fillStyle = i & 1 ? '#f4efe0' : '#e8731f';
                g.fillRect(b.x0 + 1, yy, w - 2, Math.min(14, b.y1 - yy));
            }
        } else if (b.kind === 'fence') {
            drawFence(g, b, w, h);
        } else if (b.kind === 'gate') {
            drawGate(g, b, w, h);
        } else if (b.kind === 'glass') {
            drawGlass(g, b, w, h);
        } else if (b.kind === 'atrium') {
            drawGlass(g, b, w, h); // the mall's 68 px smashable atrium glazing
        } else if (b.kind === 'counter') {
            drawCounter(g, b, w, h);
        } else if (b.kind === 'wheelstop') {
            // PR 22 lot wheel stop: a pale concrete block with a shaded south face
            g.fillStyle = INK;
            g.fillRect(b.x0 - 1, b.y0 - 1, w + 2, h + 2);
            g.fillStyle = '#b9b2a0';
            g.fillRect(b.x0, b.y0, w, h);
            g.fillStyle = 'rgba(236, 230, 210, 0.7)';
            g.fillRect(b.x0, b.y0, w, Math.max(2, h * 0.35));
        } else if (b.kind === 'signal') {
            // PR 22.5: the merged dual-lens housing is drawn per frame in the scene pass, so the baked page carries
            // only its contact shadow; once smashed it also carries the fallen backboard and mast along the approach
            // it used to face (b.d = the lens nearest the stop line).
            const cx = (b.x0 + b.x1) / 2;
            const cy = (b.y0 + b.y1) / 2;
            const ex = Math.max(10, b.x1 - b.x0);
            const ey = Math.max(10, b.y1 - b.y0);
            if (b.broken) {
                const ang = b.d === 0 ? 0 : b.d === 1 ? Math.PI * 0.5 : b.d === 2 ? Math.PI : -Math.PI * 0.5;
                const ux = Math.cos(ang);
                const uy = Math.sin(ang);
                g.fillStyle = 'rgba(20, 19, 15, 0.22)';
                g.beginPath();
                g.arc(cx, cy, Math.max(10, Math.max(ex, ey) * 0.5), 0, Math.PI * 2);
                g.fill();
                g.lineCap = 'round';
                // the mast, snapped off at the kerb
                g.strokeStyle = 'rgba(20, 19, 15, 0.5)';
                g.lineWidth = 4;
                g.beginPath();
                g.moveTo(cx - ux * 6, cy - uy * 6);
                g.lineTo(cx + ux * 20, cy + uy * 20);
                g.stroke();
                g.strokeStyle = '#5b5f66';
                g.lineWidth = 2;
                g.beginPath();
                g.moveTo(cx - ux * 4, cy - uy * 4);
                g.lineTo(cx + ux * 18, cy + uy * 18);
                g.stroke();
                g.lineCap = 'butt';
                // the backboard on its side, its two lens wells dead
                g.save();
                g.translate(cx + ux * 16, cy + uy * 16);
                g.rotate(ang);
                g.fillStyle = '#262a30';
                g.fillRect(-13, -5, 26, 10);
                g.fillStyle = '#0d0f12';
                g.fillRect(-8, -2.5, 5, 5);
                g.fillRect(3, -2.5, 5, 5);
                g.restore();
                g.fillStyle = '#3d4148';
                g.fillRect(cx - 3, cy - 3, 6, 6);
            } else {
                g.fillStyle = 'rgba(20, 19, 15, 0.22)';
                g.fillRect(b.x0 - 1, b.y0 + 2, ex + 3, ey + 2);
                g.fillStyle = 'rgba(20, 19, 15, 0.14)';
                g.fillRect(b.x0 - 2.5, b.y0 + 4, ex + 5, ey + 3);
            }
        }
    }
}

// Chain-link security fence: a light mesh band with ink casing and posts. Post spacing is anchored to the absolute
// world coordinate, so segments that meet at a tile boundary continue the same rhythm. A climbable segment is the
// pedestrian wicket and gets green posts + a single rail so it reads as a way in on foot.
function drawFence(g, b, w, h) {
    const horiz = w > h;
    const wicket = b.climb;
    g.fillStyle = wicket ? 'rgba(63, 143, 94, 0.85)' : 'rgba(196, 205, 213, 0.8)';
    g.fillRect(b.x0, b.y0, w, h);
    g.fillStyle = 'rgba(20, 19, 15, 0.4)';
    if (horiz) for (let k = 2; k < w; k += 5) g.fillRect(b.x0 + k, b.y0, 1, h);
    else for (let k = 2; k < h; k += 5) g.fillRect(b.x0, b.y0 + k, w, 1);
    g.strokeStyle = INK;
    g.lineWidth = 1;
    g.strokeRect(b.x0 + 0.5, b.y0 + 0.5, w - 1, h - 1);
    // posts
    g.fillStyle = INK;
    if (horiz) {
        for (let p = Math.ceil(b.x0 / 28) * 28; p <= b.x1 - 4; p += 28) g.fillRect(p - 1, b.y0 - 1, 4, h + 2);
        g.fillRect(b.x0 - 1, b.y0 - 1, 3, h + 2);
        g.fillRect(b.x1 - 2, b.y0 - 1, 3, h + 2);
    } else {
        for (let p = Math.ceil(b.y0 / 28) * 28; p <= b.y1 - 4; p += 28) g.fillRect(b.x0 - 1, p - 1, w + 2, 4);
        g.fillRect(b.x0 - 1, b.y0 - 1, w + 2, 3);
        g.fillRect(b.x0 - 1, b.y1 - 2, w + 2, 3);
    }
    if (wicket) {
        // one rail instead of mesh: the pedestrian gate
        g.fillStyle = INK;
        if (horiz) g.fillRect(b.x0 + 2, (b.y0 + b.y1) / 2 - 1, w - 4, 2);
        else g.fillRect((b.x0 + b.x1) / 2 - 1, b.y0 + 2, 2, h - 4);
    }
}

// Security gate arm: yellow/black barred arm between two posts. The stripe phase comes from the absolute world
// coordinate, so the two tile-halves of one gate line up as a single arm across the mouth.
function drawGate(g, b, w, h) {
    const arm = 6;
    const horiz = w > h;
    const step = arm * 2;
    g.fillStyle = INK;
    g.fillRect(b.x0, b.y0, w, h);
    if (horiz) {
        for (let x = b.x0, i = Math.round(b.x0 / step); x < b.x1; x += step, i++) {
            g.fillStyle = i & 1 ? '#14130f' : HAZARD;
            g.fillRect(x, b.y0 + 1, Math.min(step, b.x1 - x), Math.max(1, h - 2));
        }
    } else {
        for (let y = b.y0, i = Math.round(b.y0 / step); y < b.y1; y += step, i++) {
            g.fillStyle = i & 1 ? '#14130f' : HAZARD;
            g.fillRect(b.x0 + 1, y, Math.max(1, w - 2), Math.min(step, b.y1 - y));
        }
    }
    g.fillStyle = '#8f9aa6'; // end posts
    if (horiz) {
        g.fillRect(b.x0 - 2, b.y0 - 3, 5, h + 6);
        g.fillRect(b.x1 - 3, b.y0 - 3, 5, h + 6);
    } else {
        g.fillRect(b.x0 - 3, b.y0 - 2, w + 6, 5);
        g.fillRect(b.x0 - 3, b.y1 - 3, w + 6, 5);
    }
}

// Floor-to-ceiling plate glass: a faint cyan pane in an ink frame with a specular streak. Broken panes are skipped
// upstream (the `b.broken` guard), so only intact windows are drawn.
function drawGlass(g, b, w, h) {
    g.fillStyle = 'rgba(150,224,255,0.26)';
    g.fillRect(b.x0, b.y0, w, h);
    g.strokeStyle = INK;
    g.lineWidth = 2;
    g.strokeRect(b.x0 + 1, b.y0 + 1, w - 2, h - 2);
    g.strokeStyle = 'rgba(20,19,15,0.4)';
    g.lineWidth = 1;
    if (w >= h) for (let x = b.x0 + 12; x < b.x1 - 4; x += 14) g.strokeRect(x, b.y0 + 2, 1, h - 4);
    else for (let y = b.y0 + 12; y < b.y1 - 4; y += 14) g.strokeRect(b.x0 + 2, y, w - 4, 1);
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(b.x0 + w * 0.2, b.y0 + h * 0.85);
    g.lineTo(b.x0 + w * 0.55, b.y0 + h * 0.15);
    g.stroke();
}

// Waist-high shop counter: a dark body with a lit top lip.
function drawCounter(g, b, w, h) {
    g.fillStyle = INK;
    g.fillRect(b.x0 - 1, b.y0 - 1, w + 2, h + 2);
    g.fillStyle = '#5a3d2c';
    g.fillRect(b.x0, b.y0, w, h);
    g.fillStyle = 'rgba(236,230,210,0.35)';
    if (w >= h) g.fillRect(b.x0 + 2, b.y0 + 2, w - 4, 3);
    else g.fillRect(b.x0 + 2, b.y0 + 2, 3, h - 4);
}

function drawLadder(g, b) {
    const horiz = b.d === 0 || b.d === 2; // rails run into the water, perpendicular to the wall
    g.fillStyle = INK;
    if (horiz) {
        const wx = b.d === 0 ? b.x0 - 14 : b.x0;
        const len = b.x1 - b.x0 + 14;
        g.fillRect(wx - 1, b.y0 + 5, len + 2, 6);
        g.fillRect(wx - 1, b.y1 - 11, len + 2, 6);
        g.fillStyle = HAZARD;
        g.fillRect(wx, b.y0 + 6, len, 4);
        g.fillRect(wx, b.y1 - 10, len, 4);
        g.fillStyle = INK;
        for (let k = 3; k < len; k += 6) g.fillRect(wx + k, b.y0 + 10, 2, b.y1 - b.y0 - 20);
    } else {
        const wy = b.d === 1 ? b.y0 - 14 : b.y0;
        const len = b.y1 - b.y0 + 14;
        g.fillRect(b.x0 + 5, wy - 1, 6, len + 2);
        g.fillRect(b.x1 - 11, wy - 1, 6, len + 2);
        g.fillStyle = HAZARD;
        g.fillRect(b.x0 + 6, wy, 4, len);
        g.fillRect(b.x1 - 10, wy, 4, len);
    }
}

// Steel deck: asphalt on a grated plate, expansion joints, yellow centre dashes
export function drawBridgeDeck(g, tx, ty, x, y) {
    g.fillStyle = '#58606a';
    g.fillRect(x, y, T + 1, T + 1);
    g.drawImage(GRIME.concrete[(tx * 5 + ty * 11) & 3], x, y, T + 1, T + 1);
    for (const jx of [0, LIP]) {
        g.fillStyle = INK;
        g.fillRect(x + jx, y + 10, 4, T - 20);
        g.fillStyle = 'rgba(236, 230, 210, 0.35)';
        g.fillRect(x + jx + 4, y + 10, 2, T - 20);
    }
    // the Beltway's passing-lane rows carry white lane dashes; every other deck keeps its yellow centre line
    g.fillStyle = RIVER.passRows.includes(ty) ? 'rgba(236, 236, 226, 0.85)' : HAZARD;
    for (let d = 12; d < T; d += 36) g.fillRect(x + d, y + T / 2 - 2, 20, 4);
    overlayTiles.push(tx, ty);
}

// Guardrails (cars on the deck pass under them in the draw order): girder bar, lit edge, posts
function drawRail(g, x, y, w, top) {
    g.fillStyle = 'rgba(0, 0, 0, 0.22)';
    g.fillRect(x, top ? y + 8 : y - 5, w, 5);
    g.fillStyle = INK;
    g.fillRect(x, y, w, 8);
    g.fillStyle = STEEL;
    g.fillRect(x, y + 1, w, 6);
    g.fillStyle = STEEL_HI;
    g.fillRect(x, top ? y + 1 : y + 5, w, 2);
    g.fillStyle = INK;
    for (let k = 6; k < w; k += 36) g.fillRect(x + k, y + 2, 4, 4);
}

export function drawBridgeRails(g, tx, ty) {
    // PR 16: the bascule spans draw their guardrails dynamically (render/riverfx.js), so an open leaf can hide them
    // without invalidating a 4x4 ground page. Fixed spans and the broken drawbridge's stubs are baked here.
    const x = tx * T;
    const y = ty * T;
    if (isBridge(tx, ty)) {
        // A fixed span (high-clearance overpass) is baked here: rails on every edge that faces open water, none between
        // the lanes of one crossing. The three bascules are skipped; riverfx draws theirs live so they can hide.
        if (RIVER.bridges.includes(ty)) return;
        const deckRow = (r) => RIVER.decks.includes(r) || RIVER.passRows.includes(r);
        if (!deckRow(ty - 1)) drawRail(g, x, y, T, true);
        if (!deckRow(ty + 1)) drawRail(g, x, y + T - 8, T, false);
        return;
    }
    const sx = tx === RIVER.x0 ? x : x + LIP;
    drawRail(g, sx, y, LIP, true);
    drawRail(g, sx, y + T - 8, LIP, false);
}

// Broken drawbridge half: hazard-chevron ramp stub, jagged lip, flashing amber beacons, open water beyond
export function drawRampTile(g, tx, ty, x, y, nowSec) {
    g.fillStyle = WATER;
    g.fillRect(x, y, T + 1, T + 1);
    g.drawImage(GRIME.water[(tx + ty) & 1], x, y, T + 1, T + 1);
    g.fillStyle = 'rgba(16, 96, 112, 0.22)';
    g.fillRect(x, y, T + 1, T + 1);
    const west = tx === RIVER.x0;
    const dir = west ? 1 : -1; // direction of travel towards the lip
    const sx = west ? x : x + LIP;
    const lipX = west ? sx + LIP : sx;

    g.fillStyle = 'rgba(8, 28, 48, 0.32)'; // the cut-off span's shadow on the river
    g.fillRect(west ? lipX : lipX - 22, y, 22, T);

    g.save();
    g.beginPath();
    g.rect(sx, y, LIP, T);
    g.clip();
    g.fillStyle = HAZARD;
    g.fillRect(sx, y, LIP, T);
    g.strokeStyle = INK;
    g.lineWidth = 12;
    g.beginPath();
    for (let a = sx - 40; a < sx + LIP + 40; a += 30) {
        g.moveTo(a, y);
        g.lineTo(a + dir * 36, y + T / 2);
        g.lineTo(a, y + T);
    }
    g.stroke();
    // the stub tilts up: dark at the foot, bright at the lip
    const grad = g.createLinearGradient(west ? sx : sx + LIP, 0, west ? sx + LIP : sx, 0);
    grad.addColorStop(0, 'rgba(20, 19, 15, 0.38)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.12)');
    g.fillStyle = grad;
    g.fillRect(sx, y, LIP, T);
    g.restore();
    g.fillStyle = INK;
    g.fillRect(west ? lipX - 5 : lipX, y, 5, T);
    // snapped girder teeth sticking out over the water
    g.fillStyle = '#3a3f46';
    for (let k = 4; k < T - 14; k += 26) {
        g.beginPath();
        g.moveTo(lipX, y + k);
        g.lineTo(lipX + dir * (8 + ((k * 7) % 11)), y + k + 11);
        g.lineTo(lipX, y + k + 22);
        g.closePath();
        g.fill();
    }
    // amber beacons, alternating
    const on = Math.floor(nowSec * 2.5) % 2;
    for (let i = 0; i < 2; i++) {
        const bx = lipX - dir * 14;
        const by = i ? y + T - 22 : y + 14;
        const lit = (i + on) % 2 === 0;
        if (lit) {
            g.fillStyle = 'rgba(255, 176, 0, 0.30)';
            g.fillRect(bx - 12, by - 12, 32, 32);
        }
        g.fillStyle = INK;
        g.fillRect(bx - 1, by - 1, 10, 10);
        g.fillStyle = lit ? AMBER : '#5a3a00';
        g.fillRect(bx + 1, by + 1, 6, 6);
    }
    overlayTiles.push(tx, ty);
}

// Sinking cars: the car silhouette tinted deep teal
export function tealOf(skin) {
    if (skin.teal) return skin.teal;
    const c = cv(skin.tw, skin.th);
    const g = c.getContext('2d');
    g.drawImage(skin.mask, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#17566a';
    g.fillRect(0, 0, c.width, c.height);
    return (skin.teal = c);
}

// Scale the context about the car: loom closer while airborne, shrink as it goes under
export function applyAirScale(g, c) {
    const loom = 1 + Math.min(0.32, Math.max(0, c.z / 120));
    const k = loom * (1 - 0.25 * Math.min(1, c.sink || 0));
    g.scale(k, k);
}

export const isRampCell = (tx, ty) => mapGrid[ty]?.[tx] === T_RAMP;
