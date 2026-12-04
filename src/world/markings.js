// @ts-check

import { MAP_SIZE, TILE, T_ROAD_X } from '../config.js';
import { DIR_VECS, getLaneCoord, isRoadCell, isRoadTileType } from './lanes.js';
import { mapGrid } from './grid.js';

// --- PR 22.5: TOP-DOWN ROAD-SIGNAL PAINT ---
// The camera looks straight down the street, so the road itself is the clearest place to say GO / SLOW / STOP. Every
// approach gets one glyph painted on its own lane, just behind the stop line: a single clean arrow in the signal's
// colour, and a red X once the approach is closed. Geometry lives in world px and in the lane's own frame (u = travel,
// v = right of travel), so the camera transform scales it with TILE and the 62 px lane for free. Nothing here touches
// the sim: no state, no clock, no simRand().
// PR 22.6: the paint is a recessed conduit in the asphalt, and it may only exist on a true 4-way crossroad whose
// whole footprint is road (see onCrossroad/markFitsRoad/markable) - never on a park ring, lot apron, promenade, mall
// slab, yard or map edge.
export const MARK = { STRAIGHT: 0, LEFT: 1, RIGHT: 2, FORK: 3 };
export const MARK_INK = 0x0b0c0d; // the near-black seam the inlay sits in

// Lane cross-section: 10 px curb, 62 px lane, 4 px divider dashes on the centreline (render.js road tiles). The glyph
// body keeps |v| <= 20 and its seam adds ~5 px, so clean asphalt stays on both sides of the paint.
export const MARK_SIZE = {
    BACK: 20, // glyph tip, px behind the stop line (the zebra band starts 24 px on the far side of it)
    LEN: 66, // straight arrow tail -> u = -86
    SHAFT: 13, // 21% of the lane: a slim conduit, not a painted stripe
    HEAD_W: 40, // 65% of the lane -> |v| = 20
    HEAD_LEN: 24, // head length, px forward from its base at u = -44
    CROSS: 44, // the red X box: |v| = 22 before the seam
    CROSS_W: 11,
    BAR_W: 40, // red "you are held" bar across the lane
    BAR_LEN: 5,
    BAR_BACK: 18, // its near edge, px behind the stop line
    INK: 4 // extra stroke width of the dark seam pass (scene.js draws it at width + 2 * INK)
};

// --- PR 22.6: ROAD-EMBEDDED PALETTE ---
// The paint is a recessed conduit in the tarmac, not a sticker on top of it: a near-black seam, a desaturated
// retro-cyber paint body, a thin lit inlay and a cold glass bevel. Indexed by signals' LAMP order
// (GREEN, AMBER, RED, CAUTION), so a lens, its night pool and its road inlay always share one hue family.
export const MARK_PAINT = [0x2f7d68, 0x9a7628, 0x8f3340, 0x9a7628];
export const MARK_CORE = [0x8dffd8, 0xffd782, 0xff8d97, 0xffd782];
export const MARK_GLOW = [0x2ea98b, 0xc79338, 0xb24552, 0xc79338];
export const MARK_SHEEN = 0x9fb6c8; // cold glass edge catching the sky
export const MARK_ALPHA = { PAINT: 0.55, STOP: 0.62, GHOST: 0.1, BAR: 0.5, SEAM: 0.5, CORE: 0.3, SHEEN: 0.12 };

// The lane point on the stop line (the near edge of the junction tile) plus the lane's own axes.
export function markFrame(tx, ty, dir) {
    let ox, oy;
    if (dir === 0) {
        ox = tx * TILE;
        oy = getLaneCoord(ty, 0);
    } else if (dir === 2) {
        ox = (tx + 1) * TILE;
        oy = getLaneCoord(ty, 2);
    } else if (dir === 1) {
        ox = getLaneCoord(tx, 1);
        oy = ty * TILE;
    } else {
        ox = getLaneCoord(tx, 3);
        oy = (ty + 1) * TILE;
    }
    const v = DIR_VECS[dir];
    return { ox, oy, ux: v.dx, uy: v.dy, nx: -v.dy, ny: v.dx };
}

// World point at lane coordinates (u behind the stop line, v right of travel).
export const markPoint = (f, u, v) => ({
    x: f.ox + f.ux * u + f.nx * v,
    y: f.oy + f.uy * u + f.ny * v
});

// Inverse of markPoint: used by the tests to prove every vertex stays inside the lane and behind the stop line.
export const markLocal = (f, p) => ({
    u: (p.x - f.ox) * f.ux + (p.y - f.oy) * f.uy,
    v: (p.x - f.ox) * f.nx + (p.y - f.oy) * f.ny
});

// --- PR 22.6: STRICT 4-WAY / ASPHALT-ONLY GATE ---
// A glyph is a conduit recessed into the pavement, so it may only exist where the road exists. `MARK_FOOTPRINT` is the
// conservative lane-space box every glyph fits in (straight/fork/turn shaft and branches, the red X, the held bar and
// the seam stroke). For a cardinal direction that box is world-axis-aligned, so its four corners cover every tile the
// paint can touch: if they are all road, the whole footprint is.
export const MARK_FOOTPRINT = { BACK: 8, LEN: 100, HALF_W: 28 };

// The junction tile plus all four cardinal neighbours must be road: no 3-way T-junction, no park / plaza / mall /
// yard edge, no map border (a neighbour outside the map is not road either).
export function onCrossroad(tx, ty) {
    if (mapGrid[ty]?.[tx] !== T_ROAD_X) return false;
    for (const v of DIR_VECS) if (!isRoadCell(tx + v.dx, ty + v.dy)) return false;
    return true;
}

// The whole world-space footprint of every glyph of this approach lands on T_ROAD_H / T_ROAD_V / T_ROAD_X.
export function markFitsRoad(tx, ty, dir) {
    const f = markFrame(tx, ty, dir);
    const { BACK, LEN, HALF_W } = MARK_FOOTPRINT;
    for (const u of [-LEN, -BACK])
        for (const v of [-HALF_W, HALF_W]) {
            const p = markPoint(f, u, v);
            const ntx = Math.floor(p.x / TILE);
            const nty = Math.floor(p.y / TILE);
            if (ntx < 0 || nty < 0 || ntx >= MAP_SIZE || nty >= MAP_SIZE) return false;
            if (!isRoadTileType(mapGrid[nty][ntx])) return false;
        }
    return true;
}

// The one predicate the scene and the lightmap ask: a true 4-way crossroad AND a glyph footprint that is pure asphalt.
export const markable = (tx, ty, dir) => onCrossroad(tx, ty) && markFitsRoad(tx, ty, dir);

// Which exits a lane really has. `dir` is the approach's travel direction, so a straight, left or right leg is a
// movement this lane can physically make.
export function markExits(tx, ty, dir) {
    const out = [];
    for (let d = 0; d < DIR_VECS.length; d++) {
        if (d === (dir + 2) % 4) continue; // never a U-turn
        const v = DIR_VECS[d];
        if (isRoadCell(tx + v.dx, ty + v.dy)) out.push(d);
    }
    return out;
}

// Straight unless the avenue stops here, in which case the paint turns with the only legal movement.
export function markKind(tx, ty, dir) {
    const ex = markExits(tx, ty, dir);
    if (ex.includes(dir)) return MARK.STRAIGHT;
    const left = ex.some((d) => (d - dir + 4) % 4 === 3);
    const right = ex.some((d) => (d - dir + 4) % 4 === 1);
    if (left && right) return MARK.FORK;
    return left ? MARK.LEFT : MARK.RIGHT;
}

const P = markPoint;

// A filled triangular head whose tip points along `ang` (radians, measured from +u toward +v).
function headTri(f, u, v, ang, len, halfW) {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    return [
        P(f, u + ca * len, v + sa * len),
        P(f, u - sa * halfW, v + ca * halfW),
        P(f, u + sa * halfW, v - ca * halfW)
    ];
}

// One clean arrow per open approach: a straight shaft and one triangular head. No turn stubs and no second chevron -
// the signal colour (and its 1 Hz blink when the junction is degraded) is the only thing that changes between phases.
// Everything stays inside u in [-86, -20] and |v| <= 20.
export function markShape(tx, ty, dir) {
    const f = markFrame(tx, ty, dir);
    const S = MARK_SIZE;
    const kind = markKind(tx, ty, dir);
    const parts = [];
    const tail = -(S.BACK + S.LEN);

    if (kind === MARK.STRAIGHT) {
        parts.push({
            strokes: [[P(f, tail, 0), P(f, -44, 0)]],
            heads: [headTri(f, -44, 0, 0, S.HEAD_LEN, S.HEAD_W / 2)]
        });
        return { frame: f, kind, parts };
    }

    if (kind === MARK.FORK) {
        parts.push({
            strokes: [
                [P(f, tail, 0), P(f, -46, 0)],
                [P(f, -46, 0), P(f, -34, -12)],
                [P(f, -46, 0), P(f, -34, 12)]
            ],
            heads: [headTri(f, -34, -12, -Math.PI / 4, 16, 14), headTri(f, -34, 12, Math.PI / 4, 16, 14)]
        });
        return { frame: f, kind, parts };
    }

    // LEFT / RIGHT: a 45-degree hook out of the lane, head pointing the way the road goes.
    const sgn = kind === MARK.RIGHT ? 1 : -1;
    parts.push({
        strokes: [
            [P(f, tail, 0), P(f, -62, 0)],
            [P(f, -62, 0), P(f, -48, sgn * 11)]
        ],
        heads: [headTri(f, -48, sgn * 11, (sgn * Math.PI) / 4, 18, 17)]
    });
    return { frame: f, kind, parts };
}

// The closed-approach glyph: one thick X across the lane. The bar that anchors it to the stop line is a separate
// marking (markBar), drawn only for the green "you are held" cue, so a red approach reads as one unmistakable X.
export function markCross(tx, ty, dir) {
    const f = markFrame(tx, ty, dir);
    const S = MARK_SIZE;
    const inner = S.CROSS - S.CROSS_W; // round caps make up the rest of the box
    return {
        frame: f,
        parts: [
            {
                strokes: [
                    [P(f, -45 - inner / 2, -inner / 2), P(f, -45 + inner / 2, inner / 2)],
                    [P(f, -45 - inner / 2, inner / 2), P(f, -45 + inner / 2, -inner / 2)]
                ],
                heads: []
            }
        ]
    };
}

// A slim bar across the lane just behind the line: "green approach, but you are held" (box clearance / siren).
export function markBar(tx, ty, dir) {
    const f = markFrame(tx, ty, dir);
    const S = MARK_SIZE;
    const a = P(f, -S.BAR_BACK, -S.BAR_W / 2);
    const b = P(f, -S.BAR_BACK + S.BAR_LEN, S.BAR_W / 2);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

// Middle of the painted glyph: where the night wash pools so the paint stays readable after dark.
export const markCentre = (f) => P(f, -50, 0);
