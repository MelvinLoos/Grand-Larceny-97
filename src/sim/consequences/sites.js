import { isSolidAt, tileAtWorld } from '../../city.js';
import { MAP_SIZE, TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X } from '../../config.js';
import { freePed, newPed } from '../../ecs/peds.js';
import { showPager } from '../../feedback.js';
import { trickleHeat } from '../../heat.js';
import { hash01 } from '../../loot.js';
import { ROLE_COLORS } from '../../palette.js';
import { peds, player } from '../../state.js';
import { RIVER } from '../../river.js';
import { simClock } from '../clock.js';
import { missionPedFields } from '../missions/peds.js';
import { defs } from './data.js';
import { syncServiceDecals } from './patches.js';
import { activeApb, boroughAtPoint, currentWorld, serviceState } from './world.js';
import { SAFEHOUSE_DEFS } from '../../safehouses.js';

// --- GATE GUARDS AND BRIDGE CHECKPOINTS (runtime) ---
// Both are placed with hash01 only (never simRand) and only exist while their rule is active and the player is near. Cops of a
// checkpoint stand on the pavement beside the road, never on a lane, so traffic flows through exactly as before.

const NEAR = 700;
const FAR = 1100;
const SCAN_RADIUS = TILE * 1.4;
const SCAN_COOLDOWN = 25;
const CKPT_CEIL = 2.99;
/** @type {Map<string, any[]>} */
const crews = new Map();
/** @type {Map<string, number>} */
const lastScan = new Map();

const idSeed = (/** @type {string} */ s) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h;
};

export function checkpointTile(/** @type {any} */ at) {
    if (at?.bridge) {
        const row = Number(String(at.bridge).split(':')[1]);
        if (!RIVER.bridges.includes(row)) return null;
        return { tx: at.side === 'west' ? 46 : 50, ty: row };
    }
    return Number.isInteger(at?.tx) ? { tx: at.tx, ty: at.ty } : null;
}

function release(/** @type {string} */ key) {
    for (const p of crews.get(key) ?? []) {
        const i = peds.indexOf(p);
        if (i >= 0) freePed(peds.splice(i, 1)[0]);
    }
    crews.delete(key);
}

/** Entrance art for a compromised safehouse: crime-scene tape when seized, scorch when burned. */
let decalsFor = null;
function syncSafehouseDecals(cur) {
    if (cur === decalsFor) return;
    decalsFor = cur;
    const want = new Map();
    for (const def of SAFEHOUSE_DEFS) {
        const [tx, ty] = def.tiles[0];
        const st = serviceState({
            id: `safehouse:${def.id}`,
            kind: 'safehouse',
            borough: boroughAtPoint((tx + 0.5) * TILE, (ty + 0.5) * TILE)
        });
        const decal = st?.modes.includes('burned') ? 'scorch' : st?.modes.includes('seized') ? 'tape' : null;
        if (decal) want.set(ty * MAP_SIZE + tx, decal);
    }
    syncServiceDecals(want);
}

export function resetSites() {
    decalsFor = null;
    for (const key of [...crews.keys()]) release(key);
    lastScan.clear();
}

// Free standing spots around a centre: the centre first, then rings of tiles outward, jittered by hash01. Only open ground
// that is not a traffic lane (the T_ROAD_* tiles) qualifies, so a post never narrows a lane.
function spotsAround(
    /** @type {string} */ key,
    /** @type {number} */ cx,
    /** @type {number} */ cy,
    /** @type {number} */ n
) {
    const out = [];
    const seed = idSeed(key);
    const ring = [];
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) ring.push([dx, dy]);
    ring.sort((p, q) => p[0] ** 2 + p[1] ** 2 - (q[0] ** 2 + q[1] ** 2) || p[1] - q[1] || p[0] - q[0]);
    // Two passes: first spots a full tile clear of every lane (out of reach of turning traffic and its swept path), then, only
    // if the surroundings are cramped, any open non-lane spot. A post that traffic runs down stops scanning for good.
    const isLane = (x, y) => {
        const t = tileAtWorld(x, y);
        return t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X;
    };
    const clearOfLanes = (x, y) => {
        for (const [dx, dy] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
            [1, 1],
            [-1, -1],
            [1, -1],
            [-1, 1]
        ])
            if (isLane(x + dx * TILE * 0.5, y + dy * TILE * 0.5)) return false;
        return true;
    };
    for (const deep of [true, false]) {
        for (let k = 0; k < ring.length && out.length < n; k++) {
            // deep spots stand at the tile centre; the jitter only applies where there is room for it
            const j = deep ? 0.2 : 0.5;
            const x = cx + ring[k][0] * TILE + (hash01(seed, 5 + k, 1) - 0.5) * TILE * j;
            const y = cy + ring[k][1] * TILE + (hash01(seed, 7 + k, 1) - 0.5) * TILE * j;
            if (isSolidAt(x, y, 8) || isLane(x, y) || out.some((o) => Math.hypot(o.x - x, o.y - y) < 40)) continue;
            if (deep && !clearOfLanes(x, y)) continue;
            out.push({ x, y });
        }
    }
    return out;
}

function post(
    /** @type {string} */ key,
    /** @type {{x:number,y:number}} */ center,
    /** @type {number} */ n,
    /** @type {(i:number, x:number, y:number)=>any} */ make
) {
    if (crews.has(key)) return; // posted once; killed guards stay dead until the player leaves and the post resets
    const crew = [];
    crews.set(key, crew);
    spotsAround(key, center.x, center.y, n).forEach((s, i) => {
        const p = newPed(make(i, s.x, s.y));
        peds.push(p);
        crew.push(p);
    });
}

export function updateSites() {
    const cur = currentWorld();
    syncSafehouseDecals(cur);
    const wanted = new Set();

    // gate guards: armed, hostile, posted on the apron beside an allied-closed gate while whenHostile holds
    for (const [id, g] of Object.entries(defs.world.gates ?? {})) {
        const key = `gate:${id}`;
        if (!cur.gates[id]?.hostile) continue;
        const cx = ((g.at.x0 + g.at.x1) / 2 + 0.5) * TILE;
        const cy = ((g.at.y0 + g.at.y1) / 2 + 0.5) * TILE;
        wanted.add(key);
        if (Math.hypot(player.x - cx, player.y - cy) > NEAR) continue;
        post(key, { x: cx, y: cy }, g.guards ?? 2, (i, x, y) => ({
            ...missionPedFields(
                `${key}:${i}`,
                { model: 'gangster', aiMode: 'hostile', color: '#374151' },
                { x, y, level: 0 }
            ),
            gateGuard: id
        }));
    }

    // checkpoints
    for (const id of cur.checkpoints) {
        const c = defs.world.checkpoints[id];
        const t = checkpointTile(c.at);
        if (!t) continue;
        const key = `checkpoint:${id}`;
        wanted.add(key);
        const cx = (t.tx + 0.5) * TILE;
        const cy = (t.ty + 0.5) * TILE;
        if (Math.hypot(player.x - cx, player.y - cy) > NEAR) continue;
        post(key, { x: cx, y: cy }, 2, (i, x, y) => ({
            ...missionPedFields(
                `${key}:${i}`,
                { model: 'guard', aiMode: 'stationary', color: ROLE_COLORS.cop },
                { x, y, level: 0 }
            ),
            role: 'cop',
            hp: 65,
            checkpoint: id
        }));
        scan(id, c, cx, cy);
    }

    for (const key of [...crews.keys()]) {
        const p = crews.get(key)?.[0];
        const far = p ? Math.hypot(player.x - p.homeX, player.y - p.homeY) > FAR : false;
        if (!wanted.has(key) || far) release(key);
    }
}

function scan(/** @type {string} */ id, /** @type {any} */ c, /** @type {number} */ cx, /** @type {number} */ cy) {
    if (Math.hypot(player.x - cx, player.y - cy) > SCAN_RADIUS) return;
    if (simClock.now < (lastScan.get(id) ?? 0)) return;
    const crew = crews.get(`checkpoint:${id}`) ?? [];
    if (!crew.some((p) => p.hp > 0)) return; // nobody left to run it
    const car = player.inCar;
    const hits = [];
    for (const kind of c.scan ?? []) {
        if (kind === 'damagedVehicle' && car && (car.hp < car.maxHp * 0.7 || car.poppedTires > 0)) hits.push(kind);
        else if (kind === 'apbModel' && car && !car.clean && activeApb(car.typeKey)) hits.push(kind);
        else if (kind === 'armedOnFoot' && !car && player.weaponIdx > 0) hits.push(kind);
        else if (kind === 'wanted' && player.wanted > 0) hits.push(kind);
    }
    lastScan.set(id, simClock.now + SCAN_COOLDOWN);
    if (!hits.length) return;
    showPager(c.bark ?? `CHECKPOINT: ${c.label.toUpperCase()} - PULL OVER!`);
    trickleHeat(c.heat, CKPT_CEIL);
}
