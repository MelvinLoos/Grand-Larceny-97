import {
    MAP_SIZE,
    TILE,
    T_ALLEY,
    T_BLDG,
    T_GRASS,
    T_PAVEMENT,
    T_RAMP,
    T_ROAD_H,
    T_ROAD_V,
    T_ROAD_X
} from '../config.js';
import { chunkOfTile } from './chunks.js';
import { APRON, Z, apron, bldgMeta, mapGrid, tileType, zProfile } from './grid.js';
import { DIR_VECS, getLaneCoord, isRoadCell } from './lanes.js';

// Road graph (traffic, police, rescue and, later, Tier 2/3 routing) and walk graph (pedestrians / citizens), built
// once from the finished tile grid. Both are flat typed arrays in CSR form: a node's outgoing edges are
// edge[nodeStart[n] .. nodeStart[n + 1]).
const N = MAP_SIZE * MAP_SIZE;

// --- ROAD GRAPH ---
// Nodes are the road tiles that are not plain straight pieces: junctions, corners and dead ends. An edge is one
// direction of travel along the straight road tiles between two nodes (right-hand lane, one per direction).
export const RN = { JUNCTION: 1, SIGNAL: 2 }; // node flags (SIGNAL is reserved for traffic lights)
export const RE = { CIVILIAN_OK: 1, BRIDGE: 2, STUNT_RAMP: 4, ONE_WAY: 8, CLOSED: 16 }; // edge flags
export const CRUISE_LIMIT = 245; // px/s: the traffic cruise cap, speedLimit is stored /4

// Capacity: a node is any junction, corner or dead end, and denser/more organic layouts (superblocks, T-junctions,
// cross-town arterials) add nodes without adding road tiles, so size the tables off N itself rather than a ratio.
const maxNodes = N;
const maxEdges = N * 2;

export const roadNodes = {
    tx: new Uint16Array(maxNodes),
    ty: new Uint16Array(maxNodes),
    level: new Uint8Array(maxNodes),
    flags: new Uint8Array(maxNodes),
    chunk: new Uint16Array(maxNodes),
    start: new Uint32Array(maxNodes + 1), // CSR into the edge arrays
    count: 0
};
export const roadEdges = {
    from: new Uint16Array(maxEdges),
    to: new Uint16Array(maxEdges),
    len: new Float32Array(maxEdges), // px between node centres
    dir: new Uint8Array(maxEdges), // 0..3, DIR_VECS
    lanes: new Uint8Array(maxEdges),
    speed: new Uint8Array(maxEdges), // speed limit / 4
    level: new Uint8Array(maxEdges),
    flags: new Uint8Array(maxEdges),
    cost: new Uint8Array(maxEdges), // path cost multiplier x 10
    count: 0
};
export const roadNodeAt = new Int16Array(N).fill(-1); // tile index -> node id

const crossable = (tx, ty) =>
    tx >= 0 &&
    ty >= 0 &&
    tx < MAP_SIZE &&
    ty < MAP_SIZE &&
    (mapGrid[ty][tx] === T_RAMP || zProfile[ty * MAP_SIZE + tx] === Z.GAP);

function roadDegree(tx, ty) {
    let n = 0;
    for (const dv of DIR_VECS) if (isRoadCell(tx + dv.dx, ty + dv.dy)) n++;
    return n;
}

function isNodeTile(tx, ty) {
    const deg = roadDegree(tx, ty);
    if (deg !== 2) return true;
    // two neighbours: a plain straight piece only if they are opposite
    return !(isRoadCell(tx + 1, ty) === isRoadCell(tx - 1, ty));
}

export function buildRoadGraph() {
    const nodes = roadNodes;
    const edges = roadEdges;
    nodes.count = 0;
    edges.count = 0;
    roadNodeAt.fill(-1);

    for (let ty = 0; ty < MAP_SIZE; ty++)
        for (let tx = 0; tx < MAP_SIZE; tx++) {
            if (!isRoadCell(tx, ty) || !isNodeTile(tx, ty)) continue;
            const id = nodes.count++;
            if (id >= maxNodes) throw new Error('RoadGraph node table full');
            nodes.tx[id] = tx;
            nodes.ty[id] = ty;
            nodes.level[id] = 0;
            nodes.flags[id] =
                (roadDegree(tx, ty) >= 3 || mapGrid[ty][tx] === T_ROAD_X ? RN.JUNCTION : 0) |
                (mapGrid[ty][tx] === T_ROAD_X && roadDegree(tx, ty) >= 3 ? RN.SIGNAL : 0);
            nodes.chunk[id] = chunkOfTile(tx, ty);
            roadNodeAt[ty * MAP_SIZE + tx] = id;
        }

    for (let id = 0; id < nodes.count; id++) {
        nodes.start[id] = edges.count;
        for (let d = 0; d < 4; d++) {
            const { dx, dy } = DIR_VECS[d];
            let x = nodes.tx[id];
            let y = nodes.ty[id];
            let flags = RE.CIVILIAN_OK;
            let stunt = false;
            let steps = 0;
            for (;;) {
                const nx = x + dx;
                const ny = y + dy;
                if (isRoadCell(nx, ny)) {
                    x = nx;
                    y = ny;
                    steps++;
                    if (zProfile[y * MAP_SIZE + x] === Z.DECK) flags |= RE.BRIDGE;
                    if (roadNodeAt[y * MAP_SIZE + x] >= 0) break; // reached the next node
                } else if (crossable(nx, ny)) {
                    // the broken drawbridge: ramp lips and the open gap carry a stunt-jump edge, police only
                    stunt = true;
                    x = nx;
                    y = ny;
                    steps++;
                } else {
                    steps = 0; // ran out of road: no edge in this direction
                    break;
                }
            }
            if (!steps || roadNodeAt[y * MAP_SIZE + x] < 0) continue;
            if (stunt) flags = (flags & ~RE.CIVILIAN_OK) | RE.STUNT_RAMP;
            const e = edges.count++;
            if (e >= maxEdges) throw new Error('RoadGraph edge table full');
            edges.from[e] = id;
            edges.to[e] = roadNodeAt[y * MAP_SIZE + x];
            edges.len[e] = steps * TILE;
            edges.dir[e] = d;
            edges.lanes[e] = 1;
            edges.speed[e] = CRUISE_LIMIT >> 2;
            edges.level[e] = 0;
            edges.flags[e] = flags;
            edges.cost[e] = 10;
        }
    }
    nodes.start[nodes.count] = edges.count;
}

// World-space ends of the right-hand lane an edge drives along: out = [x0, y0, x1, y1]
export function edgeLane(e, out = []) {
    const a = roadEdges.from[e];
    const b = roadEdges.to[e];
    const d = roadEdges.dir[e];
    const tx0 = roadNodes.tx[a];
    const ty0 = roadNodes.ty[a];
    const tx1 = roadNodes.tx[b];
    const ty1 = roadNodes.ty[b];
    if (d === 0 || d === 2) {
        const y = getLaneCoord(ty0, d);
        out[0] = (tx0 + 0.5) * TILE;
        out[1] = y;
        out[2] = (tx1 + 0.5) * TILE;
        out[3] = y;
    } else {
        const x = getLaneCoord(tx0, d);
        out[0] = x;
        out[1] = (ty0 + 0.5) * TILE;
        out[2] = x;
        out[3] = (ty1 + 0.5) * TILE;
    }
    return out;
}

// --- WALK GRAPH ---
// One node per walkable tile (pavement, park grass, alley apron, sidewalk-strip building tiles) plus road crossings
// (T_ROAD_X). Edges join
// 4-neighbours; stepping onto or off a crossing (also diagonally, from the block corner) is a CROSSWALK edge
// (peds only cross there), alleys are foot-only.
export const WE = { CROSSWALK: 1, FOOT_ONLY: 2 };
const wmaxEdges = N * 8;
// dir 0..3 are the cardinals (DIR_VECS); 4..7 are the diagonals SE, SW, NW, NE, used only to step on or off a crossing
const DIAG = [
    { dx: 1, dy: 1 },
    { dx: -1, dy: 1 },
    { dx: -1, dy: -1 },
    { dx: 1, dy: -1 }
];
export const walkNodes = {
    tx: new Uint16Array(N),
    ty: new Uint16Array(N),
    start: new Uint32Array(N + 1),
    count: 0
};
export const walkEdges = {
    to: new Uint16Array(wmaxEdges),
    dir: new Uint8Array(wmaxEdges),
    flags: new Uint8Array(wmaxEdges),
    count: 0
};
export const walkNodeAt = new Int32Array(N).fill(-1);

// Most sidewalks are the setback strip inside a building tile that faces an avenue (meta.fp): those tiles count as
// walkable, so a block's perimeter is one connected loop. Interior building tiles are not.
const walkable = (i) => {
    const t = tileType[i];
    if (t === T_BLDG) {
        const ty = (i / MAP_SIZE) | 0;
        const tx = i % MAP_SIZE;
        const meta = bldgMeta[ty][tx];
        if (!meta) return false;
        if (meta.mallBlock) {
            // A 7x7 Mall shares one meta: only the tiles facing an exterior avenue/alley (the perimeter ring) become walk
            // nodes, so macro A-Life commuters loop the 48 px sidewalk and never route through the concourse interior.
            for (const dv of DIR_VECS) {
                const nx = tx + dv.dx;
                const ny = ty + dv.dy;
                if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
                const nt = tileType[ny * MAP_SIZE + nx];
                if (nt === T_ROAD_H || nt === T_ROAD_V || nt === T_ROAD_X || nt === T_ALLEY) return true;
            }
            return false;
        }
        return !!meta.fp;
    }
    // the Beltway's passing lane is asphalt under an alley tile: pedestrians never walk it (its refuge tiles stay walkable)
    if (t === T_ALLEY && apron[i] === APRON.HWY_PASS) return false;
    return t === T_PAVEMENT || t === T_GRASS || t === T_ALLEY || t === T_ROAD_X;
};

export function buildWalkGraph() {
    walkNodes.count = 0;
    walkEdges.count = 0;
    walkNodeAt.fill(-1);
    for (let i = 0; i < N; i++) {
        if (!walkable(i)) continue;
        const id = walkNodes.count++;
        walkNodes.tx[id] = i % MAP_SIZE;
        walkNodes.ty[id] = (i / MAP_SIZE) | 0;
        walkNodeAt[i] = id;
    }
    for (let id = 0; id < walkNodes.count; id++) {
        walkNodes.start[id] = walkEdges.count;
        const tx = walkNodes.tx[id];
        const ty = walkNodes.ty[id];
        const here = tileType[ty * MAP_SIZE + tx];
        for (let d = 0; d < 8; d++) {
            const v = d < 4 ? DIR_VECS[d] : DIAG[d - 4];
            const nx = tx + v.dx;
            const ny = ty + v.dy;
            if (nx < 0 || ny < 0 || nx >= MAP_SIZE || ny >= MAP_SIZE) continue;
            const to = walkNodeAt[ny * MAP_SIZE + nx];
            if (to < 0) continue;
            const there = tileType[ny * MAP_SIZE + nx];
            // pedestrians cross an avenue through its junction tile, stepping diagonally from the block corner
            if (d >= 4 && here !== T_ROAD_X && there !== T_ROAD_X) continue;
            const e = walkEdges.count++;
            walkEdges.to[e] = to;
            walkEdges.dir[e] = d;
            walkEdges.flags[e] =
                (here === T_ROAD_X || there === T_ROAD_X ? WE.CROSSWALK : 0) |
                (here === T_ALLEY || there === T_ALLEY ? WE.FOOT_ONLY : 0);
        }
    }
    walkNodes.start[walkNodes.count] = walkEdges.count;
}
