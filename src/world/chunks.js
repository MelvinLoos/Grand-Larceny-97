import { MAP_SIZE, TILE } from '../config.js';

// Chunk table: one row per CHUNK x CHUNK block of tiles. This is the unit later PRs stream, tier and save by.
export const CHUNK = 16; // tiles per chunk side
export const CHUNK_PX = CHUNK * TILE;
export const CHUNKS_X = Math.ceil(MAP_SIZE / CHUNK);
export const CHUNKS_Y = Math.ceil(MAP_SIZE / CHUNK);
const N = CHUNKS_X * CHUNKS_Y;

export const TIER = { ACTIVE: 0, WARM: 1, MACRO: 2 };
export const CF = { STATIC_BAKE: 1, DECAL_BAKE: 2, SAVE: 4 }; // dirty bits

export const chunks = {
    tier: new Uint8Array(N).fill(TIER.MACRO),
    residentCount: new Uint8Array(N), // live cars standing in the chunk
    vehHead: new Uint16Array(N), // first VehicleRecord of the chunk (later PRs)
    decalHead: new Uint16Array(N),
    decalCount: new Uint16Array(N),
    dirty: new Uint8Array(N),
    ownerFaction: new Uint8Array(N),
    turfHeat: new Float32Array(N),
    lastVisitMin: new Uint32Array(N),
    gpuPage: new Int16Array(N).fill(-1) // decal texture page, -1 = none (later PRs)
};

export const chunkOfTile = (tx, ty) => Math.floor(ty / CHUNK) * CHUNKS_X + Math.floor(tx / CHUNK);

// World px -> chunk index; positions off the map count as the nearest edge chunk
export function chunkOf(wx, wy) {
    const cx = Math.max(0, Math.min(CHUNKS_X - 1, Math.floor(wx / CHUNK_PX)));
    const cy = Math.max(0, Math.min(CHUNKS_Y - 1, Math.floor(wy / CHUNK_PX)));
    return cy * CHUNKS_X + cx;
}

// Rebuilds residentCount from the live car list (saturates at 255)
export function recountResidents(cars) {
    chunks.residentCount.fill(0);
    for (const c of cars) {
        if (c.hp <= 0) continue;
        const i = chunkOf(c.x, c.y);
        if (chunks.residentCount[i] < 255) chunks.residentCount[i]++;
    }
}
