import { MAP_SIZE, TILE } from '../../src/config.js';
import { resolveSpot, spotLabel, SPOT_IDS } from '../../src/sim/missions/spots.js';
import { boroughAt, ensureCity, inMap, tileInfo } from '../server/city.js';

// --- THE 96x96 CITY, AS AN AGENT NEEDS IT ---
// Spots, tiles, rects and snapping, all read from the deterministic `seed(1997); buildCity()` world.

export const BOROUGHS = ['downtown', 'parkside', 'midtown', 'harbor'];

const kindOf = (id) => /^(payphone|hub|flavor|safehouse|garage):/.exec(id)?.[1] ?? 'mission';

let spotCache = null;
/** Every landmark a mission may name: `{ id, label, kind, tx, ty, level, borough, walkable, drivable }`. */
export function spots() {
    if (spotCache) return spotCache;
    ensureCity();
    spotCache = [];
    for (const id of SPOT_IDS) {
        const p = resolveSpot(id);
        if (!p) continue;
        const tx = Math.floor(p.x / TILE);
        const ty = Math.floor(p.y / TILE);
        const t = tileInfo(tx, ty);
        spotCache.push({
            id,
            label: spotLabel(id),
            kind: kindOf(id),
            tx,
            ty,
            level: p.level ?? 0,
            borough: boroughAt(tx, ty),
            walkable: !!t?.walkable,
            drivable: !!t?.drivable
        });
    }
    return spotCache;
}

/** `{ [spotId]: { tx, ty } }`, the shape the shared LocationRef helpers resolve landmarks through. */
export const spotTiles = () => Object.fromEntries(spots().map((s) => [s.id, { tx: s.tx + 0.5, ty: s.ty + 0.5 }]));

const GLYPH = {
    water: '~',
    grass: ',',
    pavement: '.',
    road: '=',
    intersection: '+',
    building: '#',
    alley: ':',
    bay: 'b',
    ramp: '/'
};
export const LEGEND = {
    '~': 'water',
    ',': 'grass',
    '.': 'pavement (sidewalk)',
    '=': 'road (AI traffic lane)',
    '+': 'intersection',
    '#': 'building',
    ':': 'alley (drivable, walkable, no traffic)',
    b: 'garage bay',
    '/': 'ramp',
    S: 'a landmark spot sits on this tile'
};

/** ASCII map of a tile rect (max 24x24), one character per tile, `S` over a landmark. */
export function rect(x0, y0, x1, y1) {
    const sx = new Set(spots().map((s) => `${s.tx},${s.ty}`));
    const rows = [];
    for (let ty = y0; ty <= y1; ty++) {
        let row = '';
        for (let tx = x0; tx <= x1; tx++) {
            row += sx.has(`${tx},${ty}`) ? 'S' : (GLYPH[tileInfo(tx, ty)?.terrain] ?? '?');
        }
        rows.push(row);
    }
    return { origin: { x0, y0 }, size: { w: x1 - x0 + 1, h: y1 - y0 + 1 }, legend: LEGEND, rows };
}

const MATCH = { walk: (t) => t.walkable, drive: (t) => t.drivable, road: (t) => t.road };

/**
 * The nearest tile satisfying `mode` to (tx, ty), searching outward ring by ring.
 *   walk  any tile a person can stand on     drive  any tile the player can park a car on (alleys, lots, bays, ramps)
 *   road  an active AI traffic lane
 */
export function snap(tx, ty, mode, maxRadius = 8) {
    ensureCity();
    const want = MATCH[mode];
    const cx = Math.min(MAP_SIZE - 1, Math.max(0, tx));
    const cy = Math.min(MAP_SIZE - 1, Math.max(0, ty));
    for (let d = 0; d <= maxRadius; d++) {
        let best = null;
        for (let y = cy - d; y <= cy + d; y++) {
            for (let x = cx - d; x <= cx + d; x++) {
                if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== d || !inMap(x, y)) continue;
                const t = tileInfo(x, y);
                if (!want(t)) continue;
                const dist = (x - tx) ** 2 + (y - ty) ** 2;
                if (!best || dist < best.dist) best = { dist, t };
            }
        }
        if (best) {
            const { t } = best;
            return {
                found: true,
                tx: t.tx,
                ty: t.ty,
                distance: d,
                terrain: t.terrain,
                borough: t.borough,
                ref: { type: 'tile', tx: t.tx, ty: t.ty }
            };
        }
    }
    return { found: false, searchedRadius: maxRadius, from: { tx, ty }, mode };
}

export { boroughAt, inMap, tileInfo };
