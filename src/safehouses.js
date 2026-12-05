// @ts-check

import { MAP_SIZE, TILE, T_BLDG } from './config.js';
import { BF, BK, buildings } from './world/buildings.js';
import { bldgMeta, buildingId, mapGrid } from './world/grid.js';
import { DOOR_W, SHELL, shopAt, toWorld, shopRectAW } from './interiors.js';

// --- PR 23 SAFEHOUSES ---
// One player-ownable cutaway home per district. They reuse the shop interior primitive (a 12 px shell, a 44 px
// pedestrian door, a walkable floor) but are stored apart from INTERIORS so the eight shops stay exactly eight. Their
// front has NO glass: unowned (or door closed) the whole front band is solid steel, so cops can never see in. All
// geometry is deterministic: no simRand draws anywhere in this file.
export const SAFEHOUSES = [];
// Sim-time gate for the "slipped in unseen" heat drop, shared by every garage so driving in and out cannot farm stars.
export const garageHeat = { readyAt: 0 };

const BACK_PAD = 14; // furniture clears the 12 px shell by this much
export const SLOT_SPACING = 80; // lateral gap between the two garage stalls
export const BAY_W = 40; // inner width of one garage bay: the widest car (hauler) is 36
export const PART = 4; // partition wall between / behind the bays
const BAY_D_MAX = 84; // deepest a bay runs into the house (the 72 px hauler fits with room)
const STALL_CURB = 4; // stall centre sits this far into the road tile: the car straddles the sidewalk strip and the 10 px curb, 23 px short of where lane traffic runs

// Sites verified on seed 1997 (tests/safehouses.test.js re-checks): free T_BLDG masses facing a T_ROAD_H avenue.
export const SAFEHOUSE_DEFS = [
    {
        id: 'sh-harbor',
        name: 'PIER 9 BUNKHOUSE',
        district: 3,
        style: 'bunk',
        tiles: [[72, 65]], // the old [55,65] site fronts the new shipping basin, which is water now
        slots: 1,
        price: 2500,
        h: 0.14,
        sign: 'BUNK',
        pal: {
            floor: '#7a7870',
            floorAlt: '#6c6a63',
            shell: '#55524a',
            roof: '#7b7c76',
            wall: '#6a6b66',
            dark: '#52524e',
            neon: '#ffb02e',
            rug: null,
            bed: '#8a6b3f',
            couch: '#59624a',
            accent: '#c8c2ae'
        }
    },
    {
        id: 'sh-midtown',
        name: 'VELVET LOFT',
        district: 2,
        style: 'loft',
        tiles: [
            [27, 57],
            [28, 57]
        ],
        slots: 1,
        price: 6000,
        h: 0.18,
        sign: 'LOFT',
        pal: {
            floor: '#4a2a52',
            floorAlt: '#432449',
            shell: '#2e1f38',
            roof: '#6b3a52',
            wall: '#4f3a5e',
            dark: '#2a1d33',
            neon: '#ff2bd6',
            rug: '#22e5ff',
            bed: '#b3167e',
            couch: '#7b1fa2',
            accent: '#ff2bd6'
        }
    },
    {
        id: 'sh-parkside',
        name: 'MAPLE BUNGALOW',
        district: 1,
        style: 'bungalow',
        tiles: [
            [51, 25],
            [52, 25]
        ],
        slots: 2,
        price: 10000,
        h: 0.18,
        sign: 'HOME',
        pal: {
            floor: '#b98a58',
            floorAlt: '#a87b4b',
            shell: '#7a4e32',
            roof: '#a5553f',
            wall: '#8a5a40',
            dark: '#5d3c28',
            neon: '#f0c040',
            rug: '#9b3d3d',
            bed: '#c9b037',
            couch: '#4b7a5c',
            accent: '#6aa84f'
        }
    },
    {
        id: 'sh-downtown',
        name: 'SKYLINE PENTHOUSE',
        district: 0,
        style: 'penthouse',
        tiles: [
            [8, 8],
            [9, 8],
            [8, 9],
            [9, 9]
        ],
        slots: 2,
        price: 25000,
        h: 0.3,
        sign: 'PENT',
        pal: {
            floor: '#e6e3dc',
            floorAlt: '#c9c6bf',
            shell: '#3b4350',
            roof: '#7d8d9c',
            wall: '#5b6b7b',
            dark: '#3a4552',
            neon: '#22e5ff',
            rug: '#2b3550',
            bed: '#1f2937',
            couch: '#0f172a',
            accent: '#22e5ff'
        }
    }
];

// Per-style furniture, in the shop-local frame (a along the front, d deep from the front wall). Every item is a solid
// AABB that walkers cannot cross. `rest` marks a bed / couch that heals. Anchored to the BACK and SIDE walls so the
// 28 px lane from the door to every rest spot stays open whatever footprint setbacks the seed gives the tiles.
function furnish(style, L, D) {
    const aMax = L - BACK_PAD;
    const dB = D - BACK_PAD;
    const f = [];
    const add = (kind, a0, d0, a1, d1, extra) => f.push({ kind, a0, d0, a1, d1, ...extra });
    // Every layout keeps clear of the garage box (the east end of the frontage, see stampSafehouses), so the living
    // area is whatever lies west of it (plus everything behind it, in the penthouse).
    if (style === 'bunk') {
        add('bed', BACK_PAD, dB - 28, BACK_PAD + 26, dB, { rest: 'bed' }); // mattress on pallets
        add('couch', BACK_PAD, 40, BACK_PAD + 10, 62, { rest: 'couch' }); // sagging armchair against the west wall
        add('prop', 46, dB - 14, 54, dB); // oil drum
    } else if (style === 'loft') {
        add('bed', BACK_PAD, dB - 40, BACK_PAD + 42, dB, { rest: 'bed' }); // round bed
        add('couch', 110, dB - 18, 170, dB, { rest: 'couch' }); // velvet couch
        add('prop', 64, dB - 14, 96, dB); // bar cart
    } else if (style === 'bungalow') {
        add('bed', BACK_PAD, dB - 52, BACK_PAD + 48, dB, { rest: 'bed' }); // quilt bed
        add('couch', 84, dB - 20, 130, dB, { rest: 'couch' }); // sofa
        add('table', 70, 40, 96, 56); // dining table
        add('prop', 66, dB - 14, 78, dB); // potted plant
    } else {
        add('bed', BACK_PAD, dB - 70, BACK_PAD + 64, dB, { rest: 'bed' }); // king bed
        add('couch', aMax - 90, dB - 26, aMax, dB, { rest: 'couch' }); // L-sectional, long arm
        add('couch', aMax - 26, dB - 90, aMax, dB - 26); // L-sectional, short arm
        add('table', aMax - 104, dB - 70, aMax - 62, dB - 48); // glass coffee table
        add('prop', BACK_PAD, 110, BACK_PAD + 12, 160); // aquarium
    }
    return f;
}

export function stampSafehouses() {
    SAFEHOUSES.length = 0;
    for (const def of SAFEHOUSE_DEFS) {
        let ok = true;
        for (const [tx, ty] of def.tiles) if (mapGrid[ty]?.[tx] !== T_BLDG || !bldgMeta[ty]?.[tx]) ok = false;
        if (!ok) continue; // seed without a building here: skip quietly (never happens for seed 1997)
        const rects = def.tiles.map(([tx, ty]) => {
            const fp = bldgMeta[ty][tx].fp;
            return fp
                ? { x0: fp.x0, y0: fp.y0, x1: fp.x1, y1: fp.y1 }
                : { x0: tx * TILE, y0: ty * TILE, x1: (tx + 1) * TILE, y1: (ty + 1) * TILE };
        });
        const rect = {
            x0: Math.min(...rects.map((v) => v.x0)),
            y0: Math.min(...rects.map((v) => v.y0)),
            x1: Math.max(...rects.map((v) => v.x1)),
            y1: Math.max(...rects.map((v) => v.y1))
        };
        const origin = def.tiles[0];
        const house = {
            index: SAFEHOUSES.length,
            id: def.id,
            kind: 'safehouse',
            name: def.name,
            district: def.district,
            style: def.style,
            price: def.price,
            slots: def.slots,
            face: 1,
            tiles: def.tiles.map(([tx, ty]) => ({ tx, ty })),
            origin,
            rect,
            pal: def.pal,
            state: 'open',
            hostile: false,
            windows: [], // no glass: the front is steel unless the owner stands at the door
            counter: null,
            glass: [],
            roster: [],
            owned: false,
            doorOpen: false,
            cutA: 1,
            restLock: 0,
            pendingSwap: null,
            driveIn: null,
            garage: new Array(def.slots).fill(null),
            zones: [],
            stalls: [],
            furniture: []
        };
        house.L = rect.x1 - rect.x0;
        house.D = rect.y1 - rect.y0;
        const L = house.L;
        // The pedestrian door sits at the west end of the frontage; the garage doors take the east end.
        // The Harbor bunkhouse is only 112 px wide, so its door sits flush against the west shell to leave room for the bay.
        const doorA0 = L < 128 ? SHELL : SHELL + 6;
        house.door = { a0: doorA0, a1: doorA0 + DOOR_W };
        house.furniture = furnish(def.style, L, house.D);

        // Garage bays: solid, non-enterable boxes packed against the east shell behind the garage doors. Each holds the
        // stored car as a painted prop. `garageBox` is the one solid rect (bays + partitions); the car is never a body.
        const bayD1 = Math.min(SHELL + BAY_D_MAX, house.D - SHELL);
        const bay1A0 = L - SHELL - BAY_W;
        house.bays = [];
        for (let k = 0; k < def.slots; k++) {
            const a0 = bay1A0 - (def.slots - 1 - k) * (BAY_W + PART);
            house.bays.push({ slot: k, a0, a1: a0 + BAY_W, d0: SHELL, d1: bayD1, access: { a: 0, d: 0 }, open: false });
        }
        const boxD1 = bayD1 + (bayD1 < house.D - SHELL ? PART : 0);
        house.garageBox = { a0: house.bays[0].a0 - PART, a1: L - SHELL, d0: SHELL, d1: boxD1 };
        // Where the owner stands inside to reach each bay: behind the box when there is room, else on its west face.
        const behind = house.D - SHELL - boxD1 >= 28;
        house.bays.forEach((b, k) => {
            b.access = behind
                ? { a: (b.a0 + b.a1) / 2, d: boxD1 + 14 }
                : { a: house.garageBox.a0 - 14, d: SHELL + 18 + k * 32 };
        });

        // Garage stalls: spread laterally across the frontage (slot 0 west of slot 1), on the curb side of the avenue.
        const roadY = (Math.max(...def.tiles.map((t) => t[1])) + 1) * TILE + STALL_CURB; // measured from the tile's south edge
        for (let k = 0; k < def.slots; k++) {
            const a = L - 30 - (def.slots - 1 - k) * SLOT_SPACING;
            house.stalls.push({ slot: k, a, x: rect.x0 + a, y: roadY, angle: Math.PI });
        }

        // Interactive zones (world coords).
        const buyP = toWorld(house, (house.door.a0 + house.door.a1) / 2, -18);
        house.zones.push({ kind: 'buy', x: buyP.x, y: buyP.y, r: 34 });
        for (const f of house.furniture) {
            if (!f.rest) continue;
            const p = toWorld(house, (f.a0 + f.a1) / 2, f.d0 - 14);
            house.zones.push({ kind: 'rest', rest: f.rest, x: p.x, y: p.y, r: 30 });
        }
        for (const st of house.stalls) {
            // outside: at the garage door, on the curb stall
            house.zones.push({ kind: 'retrieve', side: 'out', slot: st.slot, x: st.x, y: (rect.y1 + st.y) / 2, r: 46 });
            // inside: at the bay box
            const acc = toWorld(house, house.bays[st.slot].access.a, house.bays[st.slot].access.d);
            house.zones.push({ kind: 'retrieve', side: 'in', slot: st.slot, x: acc.x, y: acc.y, r: 16 });
        }

        const meta = {
            kind: 'safehouse',
            h: def.h,
            roof: def.pal.roof,
            wall: def.pal.wall,
            dark: def.pal.dark,
            win: '#cfe6f5',
            winAlpha: 0,
            neon: def.pal.neon,
            style: -1,
            emblem: null,
            rect,
            fp: rect,
            signText: def.sign,
            compound: { tx: origin[0], ty: origin[1] },
            flags: BF.ENTERABLE,
            interior: house
        };
        for (const [tx, ty] of def.tiles) {
            bldgMeta[ty][tx] = meta;
            const row = buildingId[ty * MAP_SIZE + tx];
            if (row) {
                buildings.kind[row] = BK.SAFEHOUSE;
                buildings.flags[row] = meta.flags;
                buildings.heightPx[row] = meta.h;
                buildings.meta[row] = meta;
            }
        }
        SAFEHOUSES.push(house);
    }
}

// Fresh run: nothing owned, every garage empty, doors shut, roofs back on.
export function resetSafehouseRuntime() {
    garageHeat.readyAt = 0;
    for (const h of SAFEHOUSES) {
        h.driveIn = null;
        for (const b of h.bays) b.open = false;
        h.owned = false;
        h.doorOpen = false;
        h.cutA = 1;
        h.restLock = 0;
        h.pendingSwap = null;
        h.garage.fill(null);
    }
}

export function safehouseAt(x, y) {
    const i = shopAt(x, y);
    return i && i.kind === 'safehouse' ? i : null;
}
export const inSafehouseAt = (x, y) => !!safehouseAt(x, y);
export const ownedSafehouseAt = (x, y) => {
    const h = safehouseAt(x, y);
    return h && h.owned ? h : null;
};

// Just outside the pedestrian door: where a repelled cop stands, and where a cop spawn inside the house is moved to.
// World point at a bay's inside access spot (where the owner stands after parking, and where they take a car out).
export function bayAccessPoint(h, slot) {
    const b = h.bays[slot];
    return toWorld(h, b.access.a, b.access.d);
}

// Outer face of a bay's garage door, and the middle of the bay itself (where a driven-in car comes to rest).
export function bayDoorPoint(h, slot) {
    const b = h.bays[slot];
    return toWorld(h, (b.a0 + b.a1) / 2, 0);
}
export function bayCentre(h, slot) {
    const b = h.bays[slot];
    return toWorld(h, (b.a0 + b.a1) / 2, (b.d0 + b.d1) / 2);
}

export function safehouseExitPoint(h) {
    return toWorld(h, (h.door.a0 + h.door.a1) / 2, -26);
}
export function safehouseDoorCentre(h) {
    return toWorld(h, (h.door.a0 + h.door.a1) / 2, SHELL / 2);
}
export { shopRectAW as safehouseRectAW, toWorld as safehouseToWorld };
