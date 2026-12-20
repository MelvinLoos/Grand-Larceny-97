import { MAP_SIZE, TILE, T_ALLEY, T_BAY, T_BLDG, T_GRASS, T_PAVEMENT, T_RAMP, T_WATER } from './config.js';
import { groundAt } from './districts.js';
import { HAZARD, INK, PAPER, WATER } from './palette.js';
import { isChannel } from './river.js';
import { QUAYS } from './sim/barge.js';
import { bldgMeta, mapGrid } from './state.js';
import { APRON, apron, isHighwayTile, isParkingApron, worldOverlay } from './world/grid.js';
import { isRoadTileType } from './world/lanes.js';
import { isArterialRoad } from './world/roadclass.js';
import { GARAGES } from './world/garages.js';

// --- CITY BASE BAKE ---
// Moved out of minimap.js unchanged so the Mission Studio can paint the same map. Reads only grid/plan state.
export const PX = MAP_SIZE * 20 <= 2048 ? 20 : 16; // baked pixels per tile: the city base must stay a crisp, sane texture

// --- FOLD-OUT MAP STYLE (pass 1 / E) ---
// A cartographic read of the same grid: muted building plates with an ink outline (so icons stand out), fp-sized plates so
// the sidewalk ring shows, a road hierarchy (grey locals, pale cased arterials, steel-blue expressway) and lighter shallows
// along every coast. Paint only: nothing here feeds back into the world.
const PLATE_TINT = '#d9cdb4'; // paper tan the roof colours are blended toward
const ROAD_FILL = ['#8a8f98', '#575b64', '#7b95b8']; // local, arterial, expressway (steel blue: the yellow mission marker must stand out on it)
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
    g.fillStyle = cls === 2 ? '#34465e' : INK;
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

/** Paints the whole city base onto `c` (any canvas). Reads only grid/plan state; paint only. */
const OVERLAY_TINT = {
    scorch: 'rgba(30, 24, 22, 0.78)',
    rubble: 'rgba(168, 120, 84, 0.9)',
    tape: 'rgba(255, 212, 0, 0.55)',
    hoarding: 'rgba(120, 130, 140, 0.7)'
};

export function bakeCityCanvas(c) {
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
                col = hw === APRON.HWY_PASS ? '#b9c8dc' : hw === APRON.HWY_REFUGE ? '#e8e2cc' : '#8b5a45';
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
    // World-rule scars (empty in a new game): a tint per decal so a crater or a cut-through reads on the radar and the map
    for (const [i, kind] of worldOverlay) {
        g.fillStyle = OVERLAY_TINT[kind] ?? 'rgba(0,0,0,0)';
        g.fillRect((i % MAP_SIZE) * PX, Math.floor(i / MAP_SIZE) * PX, PX, PX);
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
