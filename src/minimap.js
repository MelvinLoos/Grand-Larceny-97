import {
    DISTRICT_SPLIT,
    MAP_SIZE,
    TILE,
    WORLD_SIZE,
    T_ALLEY,
    T_BAY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_WATER
} from './config.js';
import { LANDMARKS } from './city.js';
import { DISTRICTS, groundAt } from './districts.js';
import { HAZARD, INK, PAPER, ROUTE, WATER } from './palette.js';
import { RIVER, isChannel } from './river.js';
import { QUAYS, barge } from './sim/barge.js';
import { bays, bldgMeta, game, mapGrid, mission, pad as gamepad, payphones, player } from './state.js';
import { APRON, apron, isHighwayTile, isParkingApron } from './world/grid.js';
import { isRoadTileType } from './world/lanes.js';
import { isArterialRoad } from './world/roadclass.js';
import { BAY_INFO } from './shops.js';
import { INTERIORS, LANDMARK_INTERIORS } from './interiors.js';
import { SAFEHOUSES } from './safehouses.js';
import { GARAGES } from './world/garages.js';
import { simClock } from './sim/clock.js';
import { trophyPos } from './sim/trophy.js';
import { refreshSurfaces } from './records.js';

// --- RADAR + FOLD-OUT CITY MAP ---
const PX = MAP_SIZE * 20 <= 2048 ? 20 : 16; // baked pixels per tile: the city base must stay a crisp, sane texture
let bake = null;

// --- FOLD-OUT MAP STYLE (pass 1 / E) ---
// A cartographic read of the same grid: muted building plates with an ink outline (so icons stand out), fp-sized plates so
// the sidewalk ring shows, a road hierarchy (grey locals, pale cased arterials, amber expressway) and lighter shallows
// along every coast. Paint only: nothing here feeds back into the world.
const PLATE_TINT = '#d9cdb4'; // paper tan the roof colours are blended toward
const ROAD_FILL = ['#8a8f98', '#575b64', '#f0b93a']; // local, arterial, expressway
const SHORE_DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
];
const HEX6 = /^#([0-9a-f]{6})$/i;
function mixHex(a, b, t) {
    const ma = HEX6.exec(a);
    const mb = HEX6.exec(b);
    if (!ma || !mb) return a;
    const na = parseInt(ma[1], 16);
    const nb = parseInt(mb[1], 16);
    const ch = (sh) => Math.round(((na >> sh) & 255) * (1 - t) + ((nb >> sh) & 255) * t);
    return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}
const shoreLand = (x, y) => {
    const t = mapGrid[y]?.[x];
    return t !== undefined && t !== T_WATER && t !== T_RAMP && bldgMeta[y]?.[x]?.kind !== 'bridge';
};
// 0 local street, 1 primary arterial, 2 a beltway track
const roadClass = (tx, ty, t) => (isHighwayTile(tx, ty) ? 2 : isArterialRoad(tx, ty, t) ? 1 : 0);
// Ink casing along the kerb sides of an arterial or the expressway (the sides with no road beyond them)
function paintCasing(g, tx, ty, X, Y, cls) {
    if (!cls) return;
    g.fillStyle = cls === 2 ? '#9a5a14' : INK;
    const open = (x, y) => {
        const t = mapGrid[y]?.[x];
        return t === undefined || !isRoadTileType(t);
    };
    if (open(tx, ty - 1)) g.fillRect(X, Y, PX, 2);
    if (open(tx, ty + 1)) g.fillRect(X, Y + PX - 2, PX, 2);
    if (open(tx - 1, ty)) g.fillRect(X, Y, 2, PX);
    if (open(tx + 1, ty)) g.fillRect(X + PX - 2, Y, 2, PX);
}
// A building plate over its sidewalk ring. Plain buildings and containers are blended toward the paper tan; shops, malls
// and banks keep their own colour so their icons keep their contrast. The ink outline runs only along edges that face
// something other than another building, so a block reads as one silhouette and not as a grid of tiles.
function paintPlate(g, tx, ty, m, X, Y) {
    const muted = m && !m.interior && (m.kind === 'building' || m.kind === 'container');
    const base = m?.roof || '#888888';
    g.fillStyle = muted ? mixHex(base, PLATE_TINT, m.kind === 'container' ? 0.3 : 0.5) : base;
    const fp = m?.fp;
    const x0 = fp ? ((fp.x0 - tx * TILE) / TILE) * PX : 0;
    const y0 = fp ? ((fp.y0 - ty * TILE) / TILE) * PX : 0;
    const x1 = fp ? ((fp.x1 - tx * TILE) / TILE) * PX : PX;
    const y1 = fp ? ((fp.y1 - ty * TILE) / TILE) * PX : PX;
    g.fillRect(X + x0, Y + y0, x1 - x0, y1 - y0);
    g.fillStyle = 'rgba(20, 19, 15, 0.55)';
    const bldg = (x, y) => mapGrid[y]?.[x] === T_BLDG;
    if (!bldg(tx, ty - 1)) g.fillRect(X + x0, Y + y0, x1 - x0, 1);
    if (!bldg(tx, ty + 1)) g.fillRect(X + x0, Y + y1 - 1, x1 - x0, 1);
    if (!bldg(tx - 1, ty)) g.fillRect(X + x0, Y + y0, 1, y1 - y0);
    if (!bldg(tx + 1, ty)) g.fillRect(X + x1 - 1, Y + y0, 1, y1 - y0);
}

function bakeCity() {
    const c = document.createElement('canvas');
    c.width = c.height = MAP_SIZE * PX;
    const g = c.getContext('2d');
    for (let ty = 0; ty < MAP_SIZE; ty++) {
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            const t = mapGrid[ty][tx];
            const gd = groundAt(tx, ty);
            const meta = bldgMeta[ty][tx];
            const bridge = meta?.kind === 'bridge';
            const X = tx * PX;
            const Y = ty * PX;
            let col;
            if (t === T_WATER) {
                const base = isChannel(tx, ty) ? '#2a86b4' : WATER; // the harbor channel reads a shade brighter
                col = SHORE_DIRS.some(([dx, dy]) => shoreLand(tx + dx, ty + dy)) ? mixHex(base, '#a9dde4', 0.28) : base;
            } else if (t === T_RAMP) col = HAZARD;
            else if (bridge) col = '#eee8d4';
            else if (t === T_GRASS) col = '#79a957';
            else if (t === T_BLDG)
                col = gd.walk; // the sidewalk ring; the building plate is painted over it below
            else if (t === T_ALLEY) {
                const hw = apron[ty * MAP_SIZE + tx];
                col = hw === APRON.HWY_PASS ? '#f6d57a' : hw === APRON.HWY_REFUGE ? '#e8e2cc' : '#8b5a45';
            } else if (t === T_BAY) {
                // compound forecourt / impound yard reads as a paved lot, not as a mechanic-garage floor
                const lot = apron[ty * MAP_SIZE + tx];
                col = lot >= APRON.IMPOUND_SLOT ? '#3a3d43' : lot ? '#b6b8b3' : '#2d2c2e';
            } else if (t === T_PAVEMENT) {
                const lot = apron[ty * MAP_SIZE + tx];
                if (isParkingApron(lot)) {
                    col = '#34373d'; // PR 22 surface lot: dark asphalt on the fold-out map
                } else col = gd.walk;
            } else col = ROAD_FILL[roadClass(tx, ty, t)];
            g.fillStyle = col;
            g.fillRect(X, Y, PX, PX);
            if (t === T_PAVEMENT && isParkingApron(apron[ty * MAP_SIZE + tx])) {
                // subtle stall rhythm, no icon that could be mistaken for the NBPD precinct 'P'
                g.fillStyle = 'rgba(240, 240, 232, 0.55)';
                for (let k = 5; k < PX; k += 10) g.fillRect(X + k, Y + 2, 1, PX - 4);
            }
            if (bridge) {
                g.fillStyle = INK; // bridge casings
                g.fillRect(X, Y, PX, 1);
                g.fillRect(X, Y + PX - 1, PX, 1);
            } else if (isRoadTileType(t)) paintCasing(g, tx, ty, X, Y, roadClass(tx, ty, t));
            else if (t === T_BLDG) paintPlate(g, tx, ty, meta, X, Y);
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
    // Multi-story garages and the Plaza Skydeck (world/garages.js): a lighter concrete pad with a stack of deck bands,
    // so they read as buildings of floors rather than as another surface lot (and carry no precinct 'P')
    for (const gar of GARAGES) {
        const x = (gar.x0 / TILE) * PX;
        const y = (gar.y0 / TILE) * PX;
        const w = ((gar.x1 - gar.x0) / TILE) * PX;
        const h = ((gar.y1 - gar.y0) / TILE) * PX;
        g.fillStyle = gar.top > 1 ? '#b3ae9e' : '#a39e90';
        g.fillRect(x, y, w, h);
        g.fillStyle = 'rgba(20, 19, 15, 0.32)';
        for (let k = 1; k <= gar.top; k++) g.fillRect(x, y + (h * k) / (gar.top + 1) - 0.5, w, 1);
        g.strokeStyle = INK;
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        if (gar.entry) {
            // the way in: a blue plate on the avenue edge, so it is not mistaken for the precinct's 'P'
            const ex = (gar.entry.x / TILE) * PX;
            const ey = (gar.entry.y / TILE) * PX;
            g.fillStyle = '#1d4f9a';
            g.fillRect(ex - 4, ey - 4, 8, 8);
            g.strokeStyle = PAPER;
            g.lineWidth = 1;
            g.strokeRect(ex - 3.5, ey - 3.5, 7, 7);
        }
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
    ...SAFEHOUSES.map((h) => ({
        x: (h.rect.x0 + h.rect.x1) / 2,
        y: (h.rect.y0 + h.rect.y1) / 2,
        kind: h.owned ? 'safehouse' : 'safehouse_buy'
    })),
    { x: RIVER.star.x, y: RIVER.star.y, kind: 'stunt' },
    { x: barge.x, y: barge.y, kind: 'barge' },
    ...(mission.active ? [{ x: mission.targetX, y: mission.targetY, kind: 'target' }] : []),
    ...(game.trophy.found && !game.trophy.stashed ? trophyIcons() : [])
];
function trophyIcons() {
    const p = trophyPos();
    return p ? [{ x: p.x, y: p.y, kind: 'trophy' }] : [];
}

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
    if (kind === 'trophy') {
        // a gold diamond: the Unicorn, once found and until it is stashed
        g.fillStyle = '#ffd400';
        g.beginPath();
        g.moveTo(x, y - r * 1.15);
        g.lineTo(x + r * 0.85, y);
        g.lineTo(x, y + r * 1.15);
        g.lineTo(x - r * 0.85, y);
        g.closePath();
        g.fill();
        g.strokeStyle = INK;
        g.lineWidth = 1.5;
        g.stroke();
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
    if (kind === 'safehouse' || kind === 'safehouse_buy') {
        // a little house: green with a white roof once owned, grey with a $ while still for sale
        const rr = r * pulse;
        const owned = kind === 'safehouse';
        g.fillStyle = INK;
        g.beginPath();
        g.moveTo(x, y - rr - 2.5);
        g.lineTo(x + rr + 2.5, y - 0.5);
        g.lineTo(x + rr + 2.5, y + rr + 1.5);
        g.lineTo(x - rr - 2.5, y + rr + 1.5);
        g.lineTo(x - rr - 2.5, y - 0.5);
        g.closePath();
        g.fill();
        g.fillStyle = owned ? '#35d07f' : '#8d949c';
        g.fillRect(x - rr, y, rr * 2, rr + 0.5);
        g.fillStyle = owned ? '#ffffff' : '#c9c9c9';
        g.beginPath();
        g.moveTo(x, y - rr - 0.5);
        g.lineTo(x + rr + 1, y - 0.5);
        g.lineTo(x - rr - 1, y - 0.5);
        g.closePath();
        g.fill();
        if (!owned) {
            g.fillStyle = INK;
            g.font = `900 ${Math.round(rr * 1.3)}px "Archivo", sans-serif`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText('$', x, y + rr * 0.55);
        }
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

// 'L1' / 'L2' beside the arrow while the player is up on a garage deck
function levelTag(g, x, y, r) {
    const level = player.inCar ? player.inCar.level : player.level;
    if (!(level > 0)) return;
    g.save();
    g.font = `700 ${Math.round(r * 1.7)}px "Barlow Condensed", sans-serif`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.lineWidth = 3;
    g.strokeStyle = INK;
    g.fillStyle = HAZARD;
    g.strokeText(`L${level}`, x + r * 1.5, y - r * 1.4);
    g.fillText(`L${level}`, x + r * 1.5, y - r * 1.4);
    g.restore();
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
    levelTag(g, W / 2, W / 2, 6);
}

// --- FULLSCREEN CITY MAP (M): PAN + PINCH ZOOM + FLOATING LEGEND (PR 20B) ---
// The map is a viewport canvas, not a centered square: #citymap fills 100vw x 100dvh and the chrome floats on top, so
// a phone in landscape can never push it half off-screen. mapView is in WORLD coordinates; zoom is CSS px per world px.
export const MAP_MARGIN = WORLD_SIZE * 0.05; // dark water breathing room around the island
const MAP_DPR_CAP = 2;
const LEGEND_KEY = 'gl97-map-legend';
let mapRaf = 0;
let mapView = { zoom: 1, cx: 0, cy: 0, vw: 0, vh: 0 };
let mapFly = null; // smooth recenter target ({x,y} world)
const mapPointers = new Map(); // pointerId -> {x, y} CSS px inside the canvas
let mapPair = null; // pinch baseline {a, b} for the two active pointers
let mapLastT = 0;
let legendOpen = null; // null until the first open decides the smart default
let mapBound = false;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function mapZoomLimits(vw, vh) {
    const fit = Math.min(vw, vh) / WORLD_SIZE; // whole city inside the short axis
    const fill = Math.max(vw, vh) / WORLD_SIZE; // covers the long axis
    return { fit, fill, min: fit * 0.92, max: fit * 5 };
}

// Backing store: exactly the viewport at the device pixel ratio (capped at 2), redrawn only when the size changes.
export function mapCanvasPixels(vw, vh, dpr) {
    const r = Math.min(MAP_DPR_CAP, dpr || 1);
    return { w: Math.max(1, Math.round(vw * r)), h: Math.max(1, Math.round(vh * r)), dpr: r };
}

// Landscape opens filling the full width (no side gutters); portrait / square uses a comfortable overview that still
// lets the island breathe. min stays fit*0.92, so pinching out returns to the whole-city view.
export function mapDefaultZoom(vw, vh) {
    const { fit, fill, min, max } = mapZoomLimits(vw, vh);
    return clamp(vw > vh ? fill : fit * 1.15, min, max);
}

// Keep the island on screen: once the view is wider/taller than the world (+margin), centre that axis instead.
export function clampMapView(v) {
    const { min, max } = mapZoomLimits(v.vw, v.vh);
    const zoom = clamp(v.zoom, min, max);
    const halfW = v.vw / (2 * zoom);
    const halfH = v.vh / (2 * zoom);
    const cx =
        2 * halfW >= WORLD_SIZE + 2 * MAP_MARGIN
            ? WORLD_SIZE / 2
            : clamp(v.cx, halfW - MAP_MARGIN, WORLD_SIZE + MAP_MARGIN - halfW);
    const cy =
        2 * halfH >= WORLD_SIZE + 2 * MAP_MARGIN
            ? WORLD_SIZE / 2
            : clamp(v.cy, halfH - MAP_MARGIN, WORLD_SIZE + MAP_MARGIN - halfH);
    return { zoom, cx, cy, vw: v.vw, vh: v.vh };
}

// Smart initial framing: default zoom, centred on the player, clamped so the city + water margin stay framed.
export function computeInitialMapView(vw, vh, px, py) {
    return clampMapView({ zoom: mapDefaultZoom(vw, vh), cx: px, cy: py, vw, vh });
}

// Cursor-anchored zoom: the world point under (sx, sy) stays fixed under it.
export function zoomMapAt(v, sx, sy, factor) {
    const { min, max } = mapZoomLimits(v.vw, v.vh);
    const z = clamp(v.zoom * factor, min, max);
    const wx = (sx - v.vw / 2) / v.zoom + v.cx;
    const wy = (sy - v.vh / 2) / v.zoom + v.cy;
    return clampMapView({ ...v, zoom: z, cx: wx - (sx - v.vw / 2) / z, cy: wy - (sy - v.vh / 2) / z });
}

// 1:1 drag pan (screen delta / zoom).
export function panMapView(v, dx, dy) {
    return clampMapView({ ...v, cx: v.cx - dx / v.zoom, cy: v.cy - dy / v.zoom });
}

// Two-finger pinch + midpoint pan in one step: the old midpoint's world point lands under the new midpoint while the
// finger distance ratio scales the zoom. Transitioning 2 -> 1 needs no special case: the remaining pointer's stored
// position is its current one, so the next single-finger move is a pure delta with no jump.
export function pinchMapView(v, prevA, prevB, a, b) {
    const m1 = { x: (prevA.x + prevB.x) / 2, y: (prevA.y + prevB.y) / 2 };
    const m2 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d1 = Math.hypot(prevA.x - prevB.x, prevA.y - prevB.y) || 1;
    const d2 = Math.hypot(a.x - b.x, a.y - b.y) || d1;
    const { min, max } = mapZoomLimits(v.vw, v.vh);
    const z = clamp(v.zoom * (d2 / d1), min, max);
    const wx = (m1.x - v.vw / 2) / v.zoom + v.cx;
    const wy = (m1.y - v.vh / 2) / v.zoom + v.cy;
    return clampMapView({ ...v, zoom: z, cx: wx - (m2.x - v.vw / 2) / z, cy: wy - (m2.y - v.vh / 2) / z });
}

// Keyboard / pad driven camera: held pan + zoom axes, frame-rate independent.
const MAP_PAN_SPEED = 700; // screen px per second at full deflection
const MAP_ZOOM_RATE = 1.1; // e-folds per second at full deflection

/** One frame of held-input camera movement. `input`: px/py pan and zoom, each -1..1 (+zoom = in). Returns the clamped view. */
export function stepMapInput(v, { px = 0, py = 0, zoom = 0 }, dt) {
    let out = v;
    if (zoom) out = zoomMapAt(out, out.vw / 2, out.vh / 2, Math.exp(zoom * MAP_ZOOM_RATE * dt));
    if (px || py) out = panMapView(out, -px * MAP_PAN_SPEED * dt, -py * MAP_PAN_SPEED * dt);
    return out;
}

const MAP_AXIS_KEYS = {
    ArrowLeft: [-1, 0, 0],
    KeyA: [-1, 0, 0],
    ArrowRight: [1, 0, 0],
    KeyD: [1, 0, 0],
    ArrowUp: [0, -1, 0],
    KeyW: [0, -1, 0],
    ArrowDown: [0, 1, 0],
    KeyS: [0, 1, 0],
    PageUp: [0, 0, 1],
    KeyE: [0, 0, 1],
    PageDown: [0, 0, -1],
    KeyQ: [0, 0, -1]
};
const mapKeysHeld = new Set();

/** Keyboard on the open map. Returns true when the key was consumed. */
export function mapKeyDown(code) {
    if (code in MAP_AXIS_KEYS) {
        mapKeysHeld.add(code);
        mapFly = null;
        return true;
    }
    if (code === 'Enter' || code === 'Space' || code === 'KeyC') {
        recenterCityMap();
        return true;
    }
    if (code === 'KeyL') {
        toggleMapLegend();
        return true;
    }
    return false;
}

export function mapKeyUp(code) {
    mapKeysHeld.delete(code);
}

function heldMapInput() {
    let px = 0;
    let py = 0;
    let zoom = 0;
    for (const c of mapKeysHeld) {
        const [x, y, z] = MAP_AXIS_KEYS[c];
        px += x;
        py += y;
        zoom += z;
    }
    const c1 = (n) => Math.max(-1, Math.min(1, n));
    return { px: c1(px + gamepad.panX), py: c1(py + gamepad.panY), zoom: c1(zoom + gamepad.zoom) };
}

function stampMapCanvas(cv, vw, vh) {
    const { w, h, dpr } = mapCanvasPixels(vw, vh, window.devicePixelRatio || 1);
    if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
    }
    return dpr;
}

function drawCityMap(now) {
    if (!game.mapOpen) return;
    const cv = document.getElementById('citymap');
    if (!cv) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    mapView.vw = vw;
    mapView.vh = vh;
    const dpr = stampMapCanvas(cv, vw, vh);
    const g = cv.getContext('2d');
    if (!g) return;
    const dt = Math.min(0.05, Math.max(0, (now - mapLastT) / 1000)) || 1 / 60;
    mapLastT = now;

    const held = heldMapInput();
    if (held.px || held.py || held.zoom) {
        mapFly = null;
        mapView = stepMapInput(mapView, held, dt);
    }
    if (mapFly) {
        const k = 1 - Math.exp(-9 * dt);
        mapView.cx += (mapFly.x - mapView.cx) * k;
        mapView.cy += (mapFly.y - mapView.cy) * k;
        if (Math.hypot(mapFly.x - mapView.cx, mapFly.y - mapView.cy) < 2) {
            mapView.cx = mapFly.x;
            mapView.cy = mapFly.y;
            mapFly = null;
        }
        mapView = clampMapView(mapView);
    }

    bake ||= bakeCity();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0f2d40'; // deep harbour water behind the island
    g.fillRect(0, 0, vw, vh);
    const z = mapView.zoom;
    const ox = vw / 2 - mapView.cx * z;
    const oy = vh / 2 - mapView.cy * z;
    const worldW = WORLD_SIZE * z;
    g.imageSmoothingEnabled = true;
    g.drawImage(bake, ox, oy, worldW, worldW);
    g.strokeStyle = INK;
    g.lineWidth = 3;
    g.strokeRect(ox, oy, worldW, worldW);

    const t = now * 0.001;
    const { fit } = mapZoomLimits(vw, vh);
    const labelScale = clamp(z / fit, 1, 5);

    // District names stay crisp in screen space: fixed-ish type, never giant blobs at street zoom.
    const dfont = Math.round(clamp(13 * Math.sqrt(labelScale), 12, 24));
    g.font = `italic 900 ${dfont}px "Archivo", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // Labels dodge the icons: if a name would sit on top of one, slide it up or down in screen space until it is clear.
    const icons = ICONS();
    const clearY = (cx, cy, text, fontPx) => {
        const hw = g.measureText(text).width / 2 + 10;
        const hh = fontPx / 2 + 10;
        const hit = (yy) => icons.some((ic) => Math.abs(ox + ic.x * z - cx) < hw && Math.abs(oy + ic.y * z - yy) < hh);
        if (!hit(cy)) return cy;
        for (let k = 1; k <= 6; k++)
            for (const dir of [-1, 1]) if (!hit(cy + dir * k * fontPx)) return cy + dir * k * fontPx;
        return cy;
    };
    DISTRICTS.forEach((d, i) => {
        const wx = ox + (i % 2 ? 0.75 : 0.25) * WORLD_SIZE * z;
        const wy = clearY(wx, oy + (i > 1 ? 0.75 : 0.25) * WORLD_SIZE * z, d.name, dfont);
        g.lineWidth = 4;
        g.strokeStyle = INK;
        g.strokeText(d.name, wx, wy);
        g.fillStyle = PAPER;
        g.fillText(d.name, wx, wy);
    });

    const split = (DISTRICT_SPLIT + 0.5) * TILE;
    g.strokeStyle = 'rgba(236,230,210,0.5)';
    g.lineWidth = 2;
    g.setLineDash([8, 8]);
    g.beginPath();
    g.moveTo(ox + split * z, oy);
    g.lineTo(ox + split * z, oy + worldW);
    g.moveTo(ox, oy + split * z);
    g.lineTo(ox + worldW, oy + split * z);
    g.stroke();
    g.setLineDash([]);

    g.fillStyle = INK;
    g.font = `700 ${Math.round(clamp(10 * Math.sqrt(labelScale), 10, 16))}px "Barlow Condensed", sans-serif`;
    const parkX = ox + LANDMARKS.parkCenter.x * z;
    const parkFont = Math.round(clamp(10 * Math.sqrt(labelScale), 10, 16));
    g.fillText('CENTRAL PARK', parkX, clearY(parkX, oy + LANDMARKS.parkCenter.y * z, 'CENTRAL PARK', parkFont));

    // Active mission line, drawn under the icons in screen space.
    if (mission.active) {
        g.strokeStyle = mission.kind === 'kill' ? ROUTE : HAZARD;
        g.lineWidth = 2;
        g.setLineDash([7, 7]);
        g.beginPath();
        g.moveTo(ox + player.x * z, oy + player.y * z);
        g.lineTo(ox + mission.targetX * z, oy + mission.targetY * z);
        g.stroke();
        g.setLineDash([]);
    }

    // Screen-space icon pass: a subtle 1.0 -> 1.25x radius bump with zoom, never pixelated blobs.
    const r = 6 * (1 + 0.25 * clamp((labelScale - 1) / 4, 0, 1));
    for (const ic of icons) {
        const sx = ox + ic.x * z;
        const sy = oy + ic.y * z;
        if (sx < -32 || sy < -32 || sx > vw + 32 || sy > vh + 32) continue;
        drawIcon(g, ic.kind, sx, sy, r, t);
    }

    // Player chevron: clamp to the viewport edge so a panned map can still find you.
    const pad = 14;
    const rawX = ox + player.x * z;
    const rawY = oy + player.y * z;
    const px = clamp(rawX, pad, vw - pad);
    const py = clamp(rawY, pad, vh - pad);
    if (px !== rawX || py !== rawY) {
        g.beginPath();
        g.arc(px, py, 13, 0, Math.PI * 2);
        g.strokeStyle = PAPER;
        g.lineWidth = 2;
        g.stroke();
    }
    drawPlayer(g, px, py, 9);
    levelTag(g, px, py, 9);

    mapRaf = requestAnimationFrame(drawCityMap);
}
function mapPointPos(e, cv) {
    const r = cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function pairFromPointers() {
    const [a, b] = [...mapPointers.values()];
    return a && b ? { a: { ...a }, b: { ...b } } : null;
}

function onMapPointerDown(e) {
    if (!game.mapOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const cv = e.currentTarget;
    try {
        cv.setPointerCapture(e.pointerId);
    } catch {
        // capture unsupported (older Safari): drag still works while the pointer stays over the canvas
    }
    mapPointers.set(e.pointerId, mapPointPos(e, cv));
    mapPair = mapPointers.size === 2 ? pairFromPointers() : null;
    mapFly = null;
}

function onMapPointerMove(e) {
    if (!game.mapOpen || !mapPointers.has(e.pointerId)) return;
    e.preventDefault();
    const cv = e.currentTarget;
    const prev = mapPointers.get(e.pointerId);
    const pos = mapPointPos(e, cv);
    mapPointers.set(e.pointerId, pos);
    if (mapPointers.size === 1) {
        mapView = panMapView(mapView, pos.x - prev.x, pos.y - prev.y);
        return;
    }
    if (mapPointers.size === 2) {
        const before = mapPair ?? { a: prev, b: [...mapPointers.values()].find((p) => p !== pos) };
        const after = pairFromPointers();
        if (before && after) mapView = pinchMapView(mapView, before.a, before.b, after.a, after.b);
        mapPair = after;
    }
}

function onMapPointerUp(e) {
    if (!mapPointers.has(e.pointerId)) return;
    mapPointers.delete(e.pointerId);
    mapPair = null; // 2 -> 1: the remaining pointer's stored position is current, so the next move is jump-free
}

function onMapWheel(e) {
    if (!game.mapOpen) return;
    e.preventDefault();
    const cv = e.currentTarget;
    const p = mapPointPos(e, cv);
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    mapView = zoomMapAt(mapView, p.x, p.y, Math.exp(-dy * 0.0015));
    mapFly = null;
}

/** Current camera (read-only copy; dev hook + e2e). */
export const getMapView = () => ({ ...mapView });

export function recenterCityMap() {
    mapFly = { x: player.x, y: player.y };
}

export function stepCityMapZoom(dir) {
    const f = dir > 0 ? 1.5 : 1 / 1.5;
    mapView = zoomMapAt(mapView, mapView.vw / 2, mapView.vh / 2, f);
    mapFly = null;
}

// Resize / orientationchange: keep the user's centre + zoom, just re-clamp to the new limits.
export function resizeCityMap() {
    if (!game.mapOpen) return;
    mapView.vw = window.innerWidth;
    mapView.vh = window.innerHeight;
    mapView = clampMapView(mapView);
}

function readStoredLegend() {
    try {
        const v = sessionStorage.getItem(LEGEND_KEY);
        return v === null ? null : v === '1';
    } catch {
        return null;
    }
}

function applyLegend(open) {
    legendOpen = open;
    const card = document.getElementById('map-legend-card');
    const btn = document.getElementById('btn-map-legend');
    if (!card || !btn) return;
    card.classList.toggle('collapsed', !open);
    btn.setAttribute('aria-expanded', String(open));
}

export function toggleMapLegend() {
    applyLegend(!legendOpen);
    try {
        sessionStorage.setItem(LEGEND_KEY, legendOpen ? '1' : '0');
    } catch {
        // storage blocked: the in-memory choice still holds for this session
    }
}

export function setupCityMap() {
    if (mapBound) return;
    const cv = document.getElementById('citymap');
    if (!cv) return;
    mapBound = true;
    cv.addEventListener('pointerdown', onMapPointerDown);
    cv.addEventListener('pointermove', onMapPointerMove);
    cv.addEventListener('pointerup', onMapPointerUp);
    cv.addEventListener('pointercancel', onMapPointerUp);
    cv.addEventListener('lostpointercapture', onMapPointerUp);
    cv.addEventListener('wheel', onMapWheel, { passive: false });
    cv.addEventListener('dblclick', (e) => {
        e.preventDefault();
        recenterCityMap();
    });
    cv.addEventListener('contextmenu', (e) => {
        if (game.mapOpen) e.preventDefault();
    });
    document.getElementById('btn-map-recenter')?.addEventListener('click', recenterCityMap);
    document.getElementById('btn-map-zoom-in')?.addEventListener('click', () => stepCityMapZoom(1));
    document.getElementById('btn-map-zoom-out')?.addEventListener('click', () => stepCityMapZoom(-1));
    document.getElementById('btn-map-legend')?.addEventListener('click', toggleMapLegend);
    window.addEventListener('resize', resizeCityMap);
    window.addEventListener('orientationchange', resizeCityMap);
}

export function openCityMap() {
    if (game.mapOpen || game.state === 'title') return;
    game.mapOpen = true;
    game.mapFrom = game.state;
    if (game.state === 'play') game.state = 'paused';
    document.getElementById('map-overlay').hidden = false;
    stampLegendIcons(); // crisp matching map icons in the legend, even when the card starts collapsed
    refreshSurfaces(); // HIGH SCORE / BEST WALLET header
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    mapView = computeInitialMapView(vw, vh, player.x, player.y);
    mapKeysHeld.clear();
    mapPointers.clear();
    mapPair = null;
    mapFly = null;
    // Smart default: compact viewports start collapsed (95% of the map visible); roomy screens start expanded. A user
    // toggle wins for the rest of the session.
    const stored = readStoredLegend();
    applyLegend(stored ?? !(window.innerHeight < 520 || window.innerWidth < 520));
    cancelAnimationFrame(mapRaf);
    mapLastT = performance.now();
    mapRaf = requestAnimationFrame(drawCityMap);
}

export function closeCityMap() {
    if (!game.mapOpen) return;
    game.mapOpen = false;
    cancelAnimationFrame(mapRaf);
    mapKeysHeld.clear();
    mapPointers.clear();
    mapPair = null;
    mapFly = null;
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
