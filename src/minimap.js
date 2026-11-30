import {
    DISTRICT_SPLIT,
    MAP_SIZE,
    TILE,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_WATER,
    isSolidTile
} from './config.js';
import { LANDMARKS } from './city.js';
import { DISTRICTS, districtAtTile } from './districts.js';
import { HAZARD, INK, PAPER, ROUTE, WATER } from './palette.js';
import { RIVER } from './river.js';
import { QUAYS, barge } from './sim/barge.js';
import { bays, bldgMeta, game, mapGrid, mission, payphones, player } from './state.js';
import { APRON, apron } from './world/grid.js';
import { BAY_INFO } from './shops.js';
import { INTERIORS, LANDMARK_INTERIORS } from './interiors.js';
import { simClock } from './sim/clock.js';
import { refreshSurfaces } from './records.js';

// --- RADAR + FOLD-OUT CITY MAP ---
const PX = 4; // baked pixels per tile
let bake = null;

function bakeCity() {
    const c = document.createElement('canvas');
    c.width = c.height = MAP_SIZE * PX;
    const g = c.getContext('2d');
    for (let ty = 0; ty < MAP_SIZE; ty++) {
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            const t = mapGrid[ty][tx];
            const d = DISTRICTS[districtAtTile(tx, ty)];
            let col;
            const river = tx >= RIVER.x0 && tx <= RIVER.x1 && ty > 0 && ty < MAP_SIZE - 1;
            if (t === T_WATER)
                col = river ? '#2a86b4' : WATER; // the harbor channel reads a shade brighter
            else if (t === T_RAMP) col = HAZARD;
            else if (bldgMeta[ty][tx]?.kind === 'bridge') col = '#eee8d4';
            else if (t === T_GRASS) col = '#79a957';
            else if (t === T_BLDG) col = bldgMeta[ty][tx]?.roof || '#888';
            else if (t === T_ALLEY) col = '#8b5a45';
            else if (t === T_BAY) {
                // compound forecourt / impound yard reads as a paved lot, not as a mechanic-garage floor
                const lot = apron[ty * MAP_SIZE + tx];
                col = lot >= APRON.IMPOUND_SLOT ? '#3a3d43' : lot ? '#b6b8b3' : '#2d2c2e';
            } else if (t === T_PAVEMENT) col = d.ground.walk;
            else col = d.ground.road;
            g.fillStyle = col;
            g.fillRect(tx * PX, ty * PX, PX, PX);
            if (bldgMeta[ty][tx]?.kind === 'bridge') {
                g.fillStyle = INK; // bridge casings
                g.fillRect(tx * PX, ty * PX, PX, 1);
                g.fillRect(tx * PX, ty * PX + PX - 1, PX, 1);
            }
            if (isSolidTile(t) && t === T_BLDG) {
                g.fillStyle = 'rgba(20,19,15,0.25)';
                g.fillRect(tx * PX, ty * PX + PX - 1, PX, 1);
            }
        }
    }
    // Permanent Ro-Ro piers are ground art, not mapGrid tiles: paint their concrete slabs so they show on the radar
    // and the fold-out map too (PR 17).
    for (const q of QUAYS) {
        const p = q.pier;
        const x = (p.x0 / TILE) * PX;
        const y = (p.y0 / TILE) * PX;
        const w = ((p.x1 - p.x0) / TILE) * PX;
        const h = ((p.y1 - p.y0) / TILE) * PX;
        g.fillStyle = '#c9c3b2';
        g.fillRect(x, y, w, h);
        g.fillStyle = INK; // head capstone so the two staggered pier heads read clearly
        g.fillRect((q.headX / TILE) * PX - 1, y, 2, h);
    }
    return c;
}

const ICONS = () => [
    ...bays.map((b) => ({ x: b.x, y: b.y, kind: b.type })),
    ...payphones.map((p) => ({ x: p.x, y: p.y, kind: 'phone' })),
    ...LANDMARKS.hospitals.map((h) => ({ x: h.x, y: h.y, kind: 'hospital' })),
    ...LANDMARKS.precincts.map((p) => ({ x: p.x, y: p.y, kind: 'precinct' })),
    ...LANDMARKS.firehouses.map((f) => ({ x: f.x, y: f.y, kind: 'firehouse' })),
    ...INTERIORS.map((s) => ({
        x: (s.rect.x0 + s.rect.x1) / 2,
        y: (s.rect.y0 + s.rect.y1) / 2,
        kind: s.kind === 'gun_shop' ? 'gunshop' : s.state === 'robbed' ? 'storeoff' : 'store'
    })),
    ...LANDMARK_INTERIORS.filter((i) => i.kind === 'mall').map((i) => ({
        x: (i.rect.x0 + i.rect.x1) / 2,
        y: (i.rect.y0 + i.rect.y1) / 2,
        kind: 'mall'
    })),
    ...LANDMARK_INTERIORS.filter((i) => i.kind === 'bank').map((i) => ({
        x: (i.rect.x0 + i.rect.x1) / 2,
        y: (i.rect.y0 + i.rect.y1) / 2,
        kind: i.lockdownUntil > 0 && simClock.now < i.lockdownUntil ? 'bankoff' : 'bank'
    })),
    { x: RIVER.star.x, y: RIVER.star.y, kind: 'stunt' },
    { x: barge.x, y: barge.y, kind: 'barge' },
    ...(mission.active ? [{ x: mission.targetX, y: mission.targetY, kind: 'target' }] : [])
];

// Draws one icon at (x, y) in canvas px; size is the icon radius. Shared by the radar, the fold-out map and the legend.
export function drawIcon(g, kind, x, y, r, t) {
    const pulse = 1 + Math.sin(t * 5 + x) * 0.18;
    if (kind === 'phone') {
        g.fillStyle = mission.active ? 'rgba(20, 19, 15, 0.35)' : '#35c8e0';
        g.fillRect(x - r * 0.4, y - r * 0.4, r * 0.8, r * 0.8);
        return;
    }
    if (kind === 'stunt') {
        // stunt-jump star on the broken drawbridge
        g.beginPath();
        for (let i = 0; i < 10; i++) {
            const rr = (i & 1 ? 0.5 : 1.15) * r;
            const a = -Math.PI / 2 + (i * Math.PI) / 5;
            g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
        }
        g.closePath();
        g.fillStyle = HAZARD;
        g.fill();
        g.strokeStyle = INK;
        g.lineWidth = 1.5;
        g.stroke();
        return;
    }
    if (kind === 'barge') {
        // Unmistakable cargo-ship silhouette pointing the way she sails. Moored north faces south (+1), moored south
        // faces north (-1); otherwise the live travel direction. Drawn bow-up, then rolled 180° for a southbound bow.
        const dir = barge.moored === 'south' ? -1 : barge.moored === 'north' ? 1 : barge.dir;
        g.save();
        g.translate(x, y);
        if (dir > 0) g.rotate(Math.PI);
        g.lineWidth = 1.5;
        g.strokeStyle = INK;
        g.fillStyle = HAZARD;
        g.beginPath();
        g.moveTo(0, -r * 1.7); // tapered bow
        g.quadraticCurveTo(r * 0.72, -r * 1.05, r * 0.62, -r * 0.2);
        g.lineTo(r * 0.62, r * 1.15); // port/starboard hull sides
        g.lineTo(-r * 0.62, r * 1.15); // flat stern
        g.lineTo(-r * 0.62, -r * 0.2);
        g.quadraticCurveTo(-r * 0.72, -r * 1.05, 0, -r * 1.7);
        g.closePath();
        g.fill();
        g.stroke();
        // two steel container blocks on the back half, so it never reads as a player arrow
        g.fillStyle = INK;
        g.fillRect(-r * 0.52, -r * 0.08, r * 0.44, r * 0.56);
        g.fillRect(r * 0.08, -r * 0.08, r * 0.44, r * 0.56);
        g.fillStyle = '#b8412a';
        g.fillRect(-r * 0.48, -r * 0.04, r * 0.36, r * 0.48);
        g.fillStyle = '#2b5a8a';
        g.fillRect(r * 0.12, -r * 0.04, r * 0.36, r * 0.48);
        g.restore();
        return;
    }
    if (kind === 'target') {
        g.fillStyle = mission.kind === 'kill' ? '#d23a2a' : HAZARD;
        g.beginPath();
        g.arc(x, y, r * pulse, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = PAPER;
        g.lineWidth = 1.5;
        g.stroke();
        return;
    }
    if (kind === 'hospital') {
        // white plate + bold red cross: the nearest one is where WASTED! puts you back
        const rr = r * pulse;
        g.fillStyle = INK;
        g.fillRect(x - rr - 1.5, y - rr - 1.5, rr * 2 + 3, rr * 2 + 3);
        g.fillStyle = PAPER;
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.fillStyle = ROUTE;
        g.fillRect(x - rr * 0.32, y - rr * 0.85, rr * 0.64, rr * 1.7);
        g.fillRect(x - rr * 0.85, y - rr * 0.32, rr * 1.7, rr * 0.64);
        return;
    }
    if (kind === 'precinct') {
        // navy plate with a gold rim and a P: the nearest one is where BUSTED! puts you back
        const rr = r * pulse;
        g.fillStyle = HAZARD;
        g.fillRect(x - rr - 2, y - rr - 2, rr * 2 + 4, rr * 2 + 4);
        g.fillStyle = '#31465f';
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.fillStyle = PAPER;
        g.font = `900 ${Math.round(rr * 1.8)}px "Archivo", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('P', x, y + 0.5);
        return;
    }
    if (kind === 'firehouse') {
        // flame-orange shield with a white F: a fire station, distinct from the hospital cross and precinct P
        const rr = r * pulse;
        g.fillStyle = '#e5532b';
        g.strokeStyle = INK;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(x - rr, y - rr * 1.05);
        g.lineTo(x + rr, y - rr * 1.05);
        g.lineTo(x + rr, y + rr * 0.2);
        g.quadraticCurveTo(x + rr, y + rr * 1.05, x, y + rr * 1.35);
        g.quadraticCurveTo(x - rr, y + rr * 1.05, x - rr, y + rr * 0.2);
        g.closePath();
        g.fill();
        g.stroke();
        g.fillStyle = PAPER;
        g.font = `900 ${Math.round(rr * 1.7)}px "Archivo", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('F', x, y + rr * 0.1);
        return;
    }
    if (kind === 'gunshop') {
        // amber/brass ammo box with a crosshair: the two AMMO-RAMA '97 shops
        const rr = r * pulse;
        g.fillStyle = INK;
        g.fillRect(x - rr - 1.5, y - rr - 1.5, rr * 2 + 3, rr * 2 + 3);
        g.fillStyle = '#d9a21f';
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.strokeStyle = INK;
        g.lineWidth = 1.4;
        g.beginPath();
        g.arc(x, y, rr * 0.6, 0, Math.PI * 2);
        g.moveTo(x - rr * 0.9, y);
        g.lineTo(x + rr * 0.9, y);
        g.moveTo(x, y - rr * 0.9);
        g.lineTo(x, y + rr * 0.9);
        g.stroke();
        return;
    }
    if (kind === 'store' || kind === 'storeoff') {
        // green/teal $ tag; dims to dark grey while shuttered on its 24h cooldown
        const rr = r * pulse;
        const col = kind === 'storeoff' ? '#5b5b5b' : '#19c39a';
        g.fillStyle = INK;
        g.fillRect(x - rr - 1.5, y - rr - 1.5, rr * 2 + 3, rr * 2 + 3);
        g.fillStyle = col;
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.fillStyle = kind === 'storeoff' ? '#c9c9c9' : INK;
        g.font = `900 ${Math.round(rr * 1.8)}px "Archivo", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('$', x, y + 0.5);
        return;
    }
    if (kind === 'mall') {
        // bright cyan plate with a bold M: the Neon Galleria never dims
        const rr = r * pulse;
        g.fillStyle = INK;
        g.fillRect(x - rr - 1.5, y - rr - 1.5, rr * 2 + 3, rr * 2 + 3);
        g.fillStyle = '#22e5ff';
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.fillStyle = INK;
        g.font = `900 ${Math.round(rr * 1.8)}px "Archivo", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('M', x, y + 0.5);
        return;
    }
    if (kind === 'bank' || kind === 'bankoff') {
        // gold-rimmed navy vault plate (dims to dark grey while on its 2-day lockdown)
        const rr = r * pulse;
        const off = kind === 'bankoff';
        g.fillStyle = HAZARD;
        g.fillRect(x - rr - 2, y - rr - 2, rr * 2 + 4, rr * 2 + 4);
        g.fillStyle = off ? '#4a4a4a' : '#31465f';
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
        g.fillStyle = off ? '#8f8f8f' : '#c9c3b2';
        g.fillRect(x - rr * 0.72, y - rr * 0.7, rr * 0.24, rr * 1.4);
        g.fillRect(x + rr * 0.48, y - rr * 0.7, rr * 0.24, rr * 1.4);
        g.fillStyle = off ? '#c9c9c9' : '#ffd400';
        g.font = `900 ${Math.round(rr * 1.05)}px "Archivo", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('$', x, y + 0.5);
        return;
    }
    const col = BAY_INFO[kind].color;
    const rr = r * pulse;
    g.fillStyle = INK;
    g.fillRect(x - rr - 1.5, y - rr - 1.5, rr * 2 + 3, rr * 2 + 3);
    g.fillStyle = col;
    g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
    g.fillStyle = INK;
    g.font = `900 ${Math.round(rr * 1.7)}px "Archivo", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // cyan wrench/spray, red bomb dot, gold $
    g.fillText(kind === 'export' ? '$' : kind === 'bomb' ? '●' : '✱', x, y + 0.5);
}

function drawPlayer(g, x, y, r) {
    g.save();
    g.translate(x, y);
    g.rotate(player.angle);
    g.fillStyle = PAPER;
    g.strokeStyle = INK;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(r * 1.3, 0);
    g.lineTo(-r, -r * 0.9);
    g.lineTo(-r * 0.4, 0);
    g.lineTo(-r, r * 0.9);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
}

// --- RADAR (corner of the HUD) ---
let radarCtx = null;
export function drawRadar(nowSec) {
    const cv = document.getElementById('radar');
    if (!cv || game.state === 'title') return;
    bake ||= bakeCity();
    const W = cv.width;
    radarCtx ||= cv.getContext('2d');
    const g = radarCtx;
    g.imageSmoothingEnabled = false;
    const span = 26; // tiles visible across the radar
    const k = W / (span * PX);
    const cx = (player.x / TILE) * PX;
    const cy = (player.y / TILE) * PX;
    g.fillStyle = WATER;
    g.fillRect(0, 0, W, W);
    g.save();
    g.scale(k, k);
    g.translate(-(cx - (span * PX) / 2), -(cy - (span * PX) / 2));
    g.drawImage(bake, 0, 0);
    g.restore();
    const half = W / 2 - 9;
    for (const ic of ICONS()) {
        let x = ((ic.x / TILE) * PX - cx) * k + W / 2;
        let y = ((ic.y / TILE) * PX - cy) * k + W / 2;
        const out = Math.abs(x - W / 2) > half || Math.abs(y - W / 2) > half;
        if (out) {
            x = Math.max(9, Math.min(W - 9, x));
            y = Math.max(9, Math.min(W - 9, y));
            if (ic.kind === 'phone') continue;
        }
        drawIcon(g, ic.kind, x, y, out ? 4 : 5.5, nowSec);
    }
    drawPlayer(g, W / 2, W / 2, 6);
}

// --- FULL CITY MAP (M) ---
let mapRaf = 0;
function drawFullMap() {
    const cv = document.getElementById('citymap');
    bake ||= bakeCity();
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = false;
    const W = cv.width;
    const k = W / (MAP_SIZE * PX);
    const t = performance.now() * 0.001;
    g.fillStyle = WATER;
    g.fillRect(0, 0, W, W);
    g.drawImage(bake, 0, 0, W, W);
    // district names across the quadrants
    g.font = `italic 900 ${Math.round(W * 0.034)}px "Archivo", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    DISTRICTS.forEach((d, i) => {
        const x = ((i % 2 ? 0.75 : 0.25) * W) | 0;
        const y = ((i > 1 ? 0.75 : 0.25) * W) | 0;
        g.lineWidth = 5;
        g.strokeStyle = INK;
        g.strokeText(d.name, x, y);
        g.fillStyle = PAPER;
        g.fillText(d.name, x, y);
    });
    const split = (DISTRICT_SPLIT + 0.5) * PX * k;
    g.strokeStyle = 'rgba(236,230,210,0.5)';
    g.setLineDash([8, 8]);
    g.beginPath();
    g.moveTo(split, 0);
    g.lineTo(split, W);
    g.moveTo(0, split);
    g.lineTo(W, split);
    g.stroke();
    g.setLineDash([]);
    for (const ic of ICONS()) drawIcon(g, ic.kind, (ic.x / TILE) * PX * k, (ic.y / TILE) * PX * k, W * 0.014, t);
    drawPlayer(g, (player.x / TILE) * PX * k, (player.y / TILE) * PX * k, W * 0.014);
    // park label anchor
    g.fillStyle = INK;
    g.font = `700 ${Math.round(W * 0.016)}px "Barlow Condensed", sans-serif`;
    g.fillText('CENTRAL PARK', (LANDMARKS.parkCenter.x / TILE) * PX * k, (LANDMARKS.parkCenter.y / TILE) * PX * k);
    mapRaf = requestAnimationFrame(drawFullMap);
}

// Pure seed for the fold-out map: the largest square BUFFER that fits the content box once the canvas border, the
// legend/button stack (portrait) or the fixed side legend column (compact landscape) are accounted for.
// `fitCityMap` then measures the real rendered wrap and shrinks further, so this only needs to be a good upper bound.
const CANVAS_BORDER = 8; // #citymap 4px border on each side (box-shadow adds no layout size)
export function fitCityMapSize(availW, availH, compact, chromeH, chromeW) {
    const w = availW - (compact ? chromeW : 0) - CANVAS_BORDER;
    const h = availH - (compact ? CANVAS_BORDER : chromeH);
    return Math.floor(Math.max(120, Math.min(w, h - 2, 880)));
}

const MAP_GAP = 10; // .map-wrap gap
const MAP_RING = 16; // #citymap border + shadow ring per axis
const MAP_KEY_COL = 230; // landscape legend column width
const MAP_COL_GAP = 14; // landscape column gap

// Sizes #citymap to the largest square that actually fits #map-overlay with no scrollbars. It seeds from
// fitCityMapSize, then measures the REAL rendered .map-wrap and shrinks until it fits the overlay content box — so
// web-font reflow, legend wrapping, borders and gaps can never leave the map bigger than the window.
// Re-run on resize while the map is open (ui.js handleResize).
export function fitCityMap() {
    if (!game.mapOpen) return;
    const overlay = document.getElementById('map-overlay');
    overlay.hidden = false;
    const cv = document.getElementById('citymap');
    const wrap = overlay.querySelector('.map-wrap');
    const cs = getComputedStyle(overlay);
    const availW = overlay.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availH = overlay.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const compact = window.matchMedia('(max-height: 500px) and (orientation: landscape)').matches;
    const chromeW = MAP_KEY_COL + MAP_COL_GAP + MAP_RING;
    let size = fitCityMapSize(availW, availH, compact, MAP_RING + 2 * MAP_GAP, chromeW);
    for (let i = 0; i < 10; i++) {
        cv.width = cv.height = size; // lay the legend out at this canvas width, then measure reality
        const r = wrap.getBoundingClientRect();
        const over = Math.max(r.width - availW, r.height - availH);
        if (over <= 0) break;
        size = Math.max(120, Math.floor(size - over - 2));
    }
    cv.width = cv.height = size;
}

export function openCityMap() {
    if (game.mapOpen || game.state === 'title') return;
    game.mapOpen = true;
    game.mapFrom = game.state;
    if (game.state === 'play') game.state = 'paused';
    document.getElementById('map-overlay').hidden = false;
    stampLegendIcons(); // crisp matching map icons in the legend (HiDPI backing store)
    refreshSurfaces(); // HIGH SCORE / BEST WALLET header
    fitCityMap();
    drawFullMap();
}

export function closeCityMap() {
    if (!game.mapOpen) return;
    game.mapOpen = false;
    cancelAnimationFrame(mapRaf);
    document.getElementById('map-overlay').hidden = true;
    if (game.mapFrom === 'play') {
        game.state = 'play';
        game.lastFrameTime = performance.now();
    }
}

// --- LEGEND ICON STAMPS ---
// Every .map-key swatch becomes a crisp inline <canvas> drawn once by the SAME drawIcon() the map uses. The backing
// store is scaled by the device pixel ratio (capped at 2) so vector strokes stay razor-sharp on Retina / mobile.
let legendStamped = false;
export function stampLegendIcons() {
    if (legendStamped || typeof document === 'undefined') return;
    const list = document.querySelectorAll('#map-overlay .map-key canvas.map-ico');
    if (!list.length) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const cv of list) {
        const kind = cv.dataset.kind;
        cv.width = Math.round(16 * dpr);
        cv.height = Math.round(16 * dpr);
        const g = cv.getContext('2d');
        if (!g) continue;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, 16, 16);
        if (kind === 'player') drawPlayer(g, 8, 8, 6);
        else drawIcon(g, kind, 8, 8, 5.2, 0);
    }
    legendStamped = true;
}

// Stamp at module load (module scripts run after the document is parsed), so the legend is ready before the first M.
stampLegendIcons();
