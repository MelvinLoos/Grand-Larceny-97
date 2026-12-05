import { MAP_SIZE, SHOP_ITEMS, TILE, T_BLDG } from './config.js';
import { audio } from './sim/audio.js';
import { BF, BK, buildings } from './world/buildings.js';
import { addBarrier, barrierDirty } from './world/barriers.js';
import { bldgMeta, buildingId, mapGrid } from './world/grid.js';
import { simClock } from './sim/clock.js';
import { worldClock } from './sim/worldclock.js';
import { clearDecalsInRect } from './world/decals.js';
import { sweepCashInRect, sweepTransientDrops } from './loot.js';

// --- CUTAWAY INTERIORS (BF.ENTERABLE) ---
// One reusable top-down interior primitive powers every enterable shop: a walkable floor inside a ~12 px brick shell,
// a 32 px pedestrian doorway (fits r=11 walkers and r=8 cops, never a car), 1-2 floor-to-ceiling glass windows, and a
// waist-high counter. `interiorWallAt` is the only thing city.isWallPoint needs to know about a shop; everything else
// (glass panes, counter) are ordinary BarrierTable rows so the existing break/heal/re-bake machinery just works.
export const SHELL = 12; // perimeter wall thickness (px)
export const DOOR_W = 44; // pedestrian doorway: wide enough that r=11 walkers and r=8 cops never clip a shoulder
export const WIN_W = 36; // floor-to-ceiling glass segment
const COUNTER_D = 12;
const PIER = 6;
const HASH = (n) => {
    n = n >>> 0 || 1;
    n ^= n >>> 16;
    n = Math.imul(n, 0x7feb352d);
    n ^= n >>> 15;
    n = Math.imul(n, 0x846ca68b);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
};

// A shuttered (robbed) shop, or a safehouse whose door is not open for its owner, is a solid steel front.
export const sealedFront = (shop) =>
    shop.state === 'robbed' || (shop.kind === 'safehouse' && !(shop.owned && shop.doorOpen));

const PALETTE = {
    gun_shop: {
        floor: '#3a2c22',
        floorAlt: '#43332a',
        shell: '#6b4a34',
        counter: '#4a3020',
        roof: '#5b3a2a',
        wall: '#4a2f22',
        dark: '#33211a',
        neon: '#ff8a2a',
        shirt: '#7f1d1d'
    },
    liquor: {
        floor: '#cfc7b4',
        floorAlt: '#bdb4a0',
        shell: '#7a5a45',
        counter: '#5a3d2c',
        roof: '#6b4f3d',
        wall: '#5a4030',
        dark: '#3f2d22',
        neon: '#22e5ff',
        shirt: '#0f766e'
    },
    jeweler: {
        floor: '#e7e2d6',
        floorAlt: '#d8d2c4',
        shell: '#7f6a52',
        counter: '#3a4250',
        roof: '#4a4f5c',
        wall: '#3a3f4a',
        dark: '#282c34',
        neon: '#ffd400',
        shirt: '#27272a'
    }
};
const HAIRS = ['#2b1b10', '#4a2e1a', '#7a4a24', '#14130f'];
const SKINS = ['#f1c9a0', '#e0ac69', '#c68642', '#8d5524'];

// The eight stores. `tiles` are verified T_BLDG tiles in seed 1997 (see tests/interiors.test.js); `face` is the outward
// storefront normal (DIR_VECS: 0 E, 1 S, 2 W, 3 N). Gun stores + jewelers are true 2x2 rooms (~224x224 floor) facing
// South; liquor stores are spacious 2x1 (~240x88). No North-facing entrances. Placement probe: seed-1997 2x2 T_BLDG
// masses only exist in Downtown/Midtown (Parkside/Harbor templates never seed a 2x2), all >4,600 px from Central Park.
export const SHOP_DEFS = [
    {
        id: 'gun-w',
        kind: 'gun_shop',
        name: "AMMO-RAMA '97",
        tiles: [
            [7, 4],
            [8, 4],
            [7, 5],
            [8, 5]
        ],
        face: 1,
        take: 1500
    },
    {
        id: 'gun-e',
        kind: 'gun_shop',
        name: "AMMO-RAMA '97",
        tiles: [
            [43, 56],
            [44, 56],
            [43, 57],
            [44, 57]
        ],
        face: 1,
        take: 1500
    },
    {
        id: 'liq-1',
        kind: 'store',
        jar: 'liquor',
        name: 'NEON SPIRITS',
        tiles: [
            [15, 53],
            [16, 53]
        ],
        face: 1,
        take: 1100
    },
    {
        id: 'liq-2',
        kind: 'store',
        jar: 'liquor',
        name: 'BAY LIQUOR',
        tiles: [
            [15, 5],
            [16, 5]
        ],
        face: 1,
        take: 900
    },
    {
        id: 'liq-3',
        kind: 'store',
        jar: 'liquor',
        name: 'HARBOR BOOZE',
        tiles: [
            [59, 5],
            [60, 5]
        ],
        face: 1,
        take: 1300
    },
    {
        id: 'liq-4',
        kind: 'store',
        jar: 'liquor',
        name: 'DOCK & DRAM',
        tiles: [
            [51, 57],
            [52, 57]
        ],
        face: 1,
        take: 1000
    },
    {
        id: 'jewel-1',
        kind: 'store',
        jar: 'jeweler',
        name: 'GILT & CO.',
        tiles: [
            [19, 8],
            [20, 8],
            [19, 9],
            [20, 9]
        ],
        face: 1,
        take: 4200
    },
    {
        id: 'jewel-2',
        kind: 'store',
        jar: 'jeweler',
        name: 'CROWN JEWELS',
        tiles: [
            [35, 4],
            [36, 4],
            [35, 5],
            [36, 5]
        ],
        face: 1,
        take: 3600
    }
];

export const INTERIORS = [];
// The two PR 19 set-pieces are stored separately so INTERIORS stays exactly the 8 shops (PR 18 tests untouched).
// Neon Galleria Mall (a full 3x3 block concourse) and Neon Bay Reserve Bank (a 3x2 marble hall + rear vault room).
export const LANDMARK_INTERIORS = [];

// --- normalised (along, depth) <-> world helpers: face 3 (N) => d grows south from rect.y0 ---
export function toWorld(shop, a, d) {
    const r = shop.rect;
    switch (shop.face) {
        case 3:
            return { x: r.x0 + a, y: r.y0 + d };
        case 1:
            return { x: r.x0 + a, y: r.y1 - d };
        case 0:
            return { x: r.x1 - d, y: r.y0 + a };
        default:
            return { x: r.x0 + d, y: r.y0 + a };
    }
}
export function toLocal(shop, wx, wy) {
    const r = shop.rect;
    switch (shop.face) {
        case 3:
            return { a: wx - r.x0, d: wy - r.y0 };
        case 1:
            return { a: wx - r.x0, d: r.y1 - wy };
        case 0:
            return { a: wy - r.y0, d: r.x1 - wx };
        default:
            return { a: wy - r.y0, d: wx - r.x0 };
    }
}
function rectAW(shop, a0, d0, a1, d1) {
    const p0 = toWorld(shop, a0, d0);
    const p1 = toWorld(shop, a1, d1);
    return { x0: Math.min(p0.x, p1.x), y0: Math.min(p0.y, p1.y), x1: Math.max(p0.x, p1.x), y1: Math.max(p0.y, p1.y) };
}

function tileRect(tx, ty) {
    const fp = bldgMeta[ty]?.[tx]?.fp;
    return fp
        ? { x0: fp.x0, y0: fp.y0, x1: fp.x1, y1: fp.y1 }
        : { x0: tx * TILE, y0: ty * TILE, x1: (tx + 1) * TILE, y1: (ty + 1) * TILE };
}

// Stamp a barrier across every tile a world rect crosses (a 2-tile counter / window must be visible to lowBarrierAt in
// each tile it lies in, exactly like the compound fences split at tile boundaries).
export function addBarrierSpan(rect, kind, top, opts) {
    const out = [];
    const tx0 = Math.floor(rect.x0 / TILE);
    const tx1 = Math.floor((rect.x1 - 0.001) / TILE);
    const ty0 = Math.floor(rect.y0 / TILE);
    const ty1 = Math.floor((rect.y1 - 0.001) / TILE);
    for (let ty = ty0; ty <= ty1; ty++)
        for (let tx = tx0; tx <= tx1; tx++) {
            const x0 = Math.max(rect.x0, tx * TILE);
            const x1 = Math.min(rect.x1, (tx + 1) * TILE);
            const y0 = Math.max(rect.y0, ty * TILE);
            const y1 = Math.min(rect.y1, (ty + 1) * TILE);
            if (x1 - x0 <= 0.5 || y1 - y0 <= 0.5) continue;
            out.push(addBarrier(tx, ty, x0, y0, x1, y1, kind, top, opts));
        }
    return out;
}

function buildGeometry(shop) {
    const r = shop.rect;
    const L = shop.face === 3 || shop.face === 1 ? r.x1 - r.x0 : r.y1 - r.y0; // along the storefront
    const D = shop.face === 3 || shop.face === 1 ? r.y1 - r.y0 : r.x1 - r.x0; // depth
    shop.L = L;
    shop.D = D;
    const dc = L * 0.5;
    shop.door = { a0: dc - DOOR_W / 2, a1: dc + DOOR_W / 2 };
    // 1-2 front glass panes flanking the door. A wide front (2x2 / 2x1) gets one pane on each side.
    shop.windows = [];
    if (L >= 200) {
        shop.windows.push({ a0: SHELL + 2, a1: SHELL + 2 + WIN_W });
        shop.windows.push({ a0: L - SHELL - 2 - WIN_W, a1: L - SHELL - 2 });
    } else {
        let w0 = L - SHELL - WIN_W;
        let w1 = L - SHELL;
        if (w0 < shop.door.a1 + PIER + PIER) {
            w0 = SHELL;
            w1 = SHELL + WIN_W;
        }
        shop.windows.push({ a0: w0, a1: w1 });
    }
    // Counter: liquor stores keep the counter on the RIGHT lateral half so the left half stays an open shop floor;
    // the 2x2 gun/jewel showrooms get a wide counter near the back with a swing gap at one end for the staff.
    const smallStore = shop.kind === 'store' && !shop.jeweler;
    if (smallStore) {
        const cd0 = SHELL + (D - 2 * SHELL) * 0.42;
        shop.counter = { a0: L * 0.5 + 6, a1: L - SHELL - 8, d0: cd0, d1: cd0 + COUNTER_D };
    } else {
        const cd0 = SHELL + (D - 2 * SHELL) * 0.6;
        shop.counter = { a0: SHELL + 8, a1: L - SHELL - 8 - 26, d0: cd0, d1: cd0 + COUNTER_D };
    }
    const backMax = D - SHELL - 10;
    shop.clerk = { a: (shop.counter.a0 + shop.counter.a1) * 0.5, d: Math.min(backMax, shop.counter.d1 + 12) };
    shop.guard = { a: L - SHELL - 18, d: backMax };
    shop.registerA = (shop.counter.a0 + shop.counter.a1) * 0.5;
    shop.registerD = shop.counter.d0;
    // Buy racks fill the open customer floor (gun shops only: liquor stores have no purchase pads).
    shop.racks = [];
    if (shop.kind === 'gun_shop') {
        // PR 21: a clean 3x3 showroom grid of nine purchase pads. Columns run 40 .. L-40, rows 40 .. counter face - 14:
        // every pad clears the 12 px shell (15 px), the doorway band (19 px) and the counter (14 px). See the layout
        // proof in tests/weapons.test.js.
        const aStep = (L - 80) / 2;
        const dMax = shop.counter.d0 - 14;
        const dStep = (dMax - 40) / 2;
        SHOP_ITEMS.forEach((it, i) => {
            const row = Math.floor(i / 3);
            const col = i % 3;
            shop.racks.push({ ...it, a: 40 + col * aStep, d: 40 + row * dStep });
        });
    }
    // Facade / rooftop sign text (baked into the roof plate + awning).
    shop.signText = shop.kind === 'gun_shop' ? 'AMMO' : shop.jeweler ? 'GEMS' : 'LIQUOR';
}

export function resetInteriorsData() {
    INTERIORS.length = 0;
    LANDMARK_INTERIORS.length = 0;
}

// Called from buildCity(), after applySetbacks() so every shop reuses its building tile's real fp.
export function stampInteriors() {
    for (const def of SHOP_DEFS) {
        let ok = true;
        for (const [tx, ty] of def.tiles) if (mapGrid[ty]?.[tx] !== T_BLDG || !bldgMeta[ty]?.[tx]) ok = false;
        if (!ok) continue; // seed does not provide a building here: silently skip (never happens for seed 1997)
        const pal = def.kind === 'gun_shop' ? PALETTE.gun_shop : PALETTE[def.jar] || PALETTE.liquor;
        const rects = def.tiles.map(([tx, ty]) => tileRect(tx, ty));
        const rect = {
            x0: Math.min(...rects.map((v) => v.x0)),
            y0: Math.min(...rects.map((v) => v.y0)),
            x1: Math.max(...rects.map((v) => v.x1)),
            y1: Math.max(...rects.map((v) => v.y1))
        };
        const origin = def.tiles[0];
        const shop = {
            index: INTERIORS.length,
            id: def.id,
            kind: def.kind,
            jar: def.jar || 'liquor',
            name: def.name,
            jeweler: def.jar === 'jeweler',
            take: def.take,
            face: def.face,
            tiles: def.tiles.map(([tx, ty]) => ({ tx, ty })),
            origin,
            rect,
            pal,
            state: 'open', // 'open' | 'robbery' | 'robbed'
            hostile: false,
            looted: false,
            robT: 0,
            dropAt: 0,
            bundles: [],
            robUntil: 0,
            alarmT: 0,
            cutA: 1,
            feisty: false,
            glass: [],
            counterBarriers: [],
            roster: [],
            zones: []
        };
        buildGeometry(shop);

        // Shared meta across every tile: render dedupes via meta.compound, collision reads meta.interior.
        const meta = {
            kind: def.kind === 'gun_shop' ? 'gun_shop' : 'store',
            h: 0.16,
            roof: pal.roof,
            wall: pal.wall,
            dark: pal.dark,
            win: '#cfe6f5',
            winAlpha: 0,
            neon: pal.neon,
            style: -1,
            emblem: null,
            rect,
            fp: rect, // walkGraph keeps every shop tile as a sidewalk node (meta.fp truthiness); collision reads meta.interior
            signText: shop.signText,
            compound: { tx: origin[0], ty: origin[1] },
            flags: BF.ENTERABLE | BF.HAS_ALARM,
            interior: shop
        };
        const flags = meta.flags;
        const kindCode = def.kind === 'gun_shop' ? 6 : 7;
        for (const [tx, ty] of def.tiles) {
            bldgMeta[ty][tx] = meta;
            const row = buildingId[ty * MAP_SIZE + tx];
            if (row) {
                buildings.kind[row] = kindCode;
                buildings.flags[row] = flags;
                buildings.heightPx[row] = meta.h;
                buildings.meta[row] = meta;
            }
        }

        // Glass panes on the front band + the waist-high counter, as real low barriers.
        for (const w of shop.windows) {
            const wr = rectAW(shop, w.a0, 0, w.a1, SHELL);
            shop.glass.push(...addBarrierSpan(wr, 'glass', 40, { breakable: true }));
        }
        const cr = rectAW(shop, shop.counter.a0, shop.counter.d0, shop.counter.a1, shop.counter.d1);
        shop.counterBarriers = addBarrierSpan(cr, 'counter', 12, {});

        // Interactive zones: buy racks (gun shops) + the register (rob / loot).
        for (const rk of shop.racks) {
            const p = toWorld(shop, rk.a, rk.d);
            shop.zones.push({
                kind: 'buy',
                key: rk.key,
                slot: rk.slot,
                grant: rk.grant,
                price: rk.price,
                label: rk.label,
                x: p.x,
                y: p.y,
                r: 20
            });
        }
        const regP = toWorld(shop, shop.registerA, shop.registerD - 16);
        shop.zones.push({ kind: 'rob', x: regP.x, y: regP.y, r: 40 });

        // Deterministic roster (no simRand): a clerk, plus a guard for jewelers and gun shops.
        const base = Math.imul(shop.index + 1, 0x9e3779b1) >>> 0;
        const mk = (job, spot, hp, color, off) => {
            const p = toWorld(shop, spot.a, spot.d);
            return {
                job,
                x: p.x,
                y: p.y,
                post: p,
                hp,
                maxHp: hp,
                alive: true,
                entity: null,
                color,
                hair: HAIRS[Math.floor(HASH(base + off) * HAIRS.length)],
                skin: SKINS[Math.floor(HASH(base + off * 7 + 3) * SKINS.length)]
            };
        };
        shop.roster.push(mk('clerk', shop.clerk, 70, pal.shirt, 1));
        if (def.kind === 'gun_shop') {
            // The gun-shop guard carries the pump shotgun they are selling (close-range showroom defence + a real drop).
            const guard = mk('guard', shop.guard, 160, '#7f1d1d', 2);
            guard.weapon = 'shotgun';
            shop.roster.push(guard);
        } else if (shop.jeweler) shop.roster.push(mk('guard', shop.guard, 120, '#1e293b', 2));

        INTERIORS.push(shop);
    }
    // Every barrier was added after carveRiver(); sealBarriers() (called right after this) finalises the CSR + heal list.
}

// ============================================================================
// PR 19 — LANDMARK SET-PIECES: Neon Galleria Mall + Neon Bay Reserve Bank
// ============================================================================
// Both reuse the cutaway narrative (a walkable floor inside a 12 px shell, revealed when the roof fades) but carry a
// richer geometry than the 8 shops: explicit portals on several faces, interior partition walls, a vault door and a set
// of solid kiosk / fountain / counter bases. They are attached to every tile as `meta.interior` exactly like a shop, so
// isWallPoint / render cutaway dedupe / minimap icons keep working, but they live in LANDMARK_INTERIORS (not INTERIORS).
const blockOrigin = (n) => 3 + 4 * n;
const pIn = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const pInRect = (x, y, r) => pIn(x, y, r.x0, r.y0, r.x1, r.y1);

export const MALL_DEF = {
    id: 'mall',
    kind: 'mall',
    name: 'NEON GALLERIA',
    bx0: 5,
    by0: 15,
    bx1: 6,
    by1: 16,
    size: 2,
    face: 3
};
export const BANK_DEF = { id: 'bank', kind: 'bank', name: 'NEON BAY RESERVE', bx: 4, by: 4, face: 1 };
const SIDEWALK_WIDE = 48; // generous perimeter sidewalk around the Mall (also sets the 912 px footprint inset)

// A cardinal doorway cut into the 12 px shell. `dir`: 0 E, 1 S, 2 W, 3 N (DIR_VECS order). `open` is the world rect of
// the opening in the shell band; `outside`/`inside` are the two steering endpoints a walker crosses at the threshold.
function mkPortal(dir, open, outside, inside, car) {
    return { dir, open, outside, inside, car: car || 'none' };
}

function stampMetaFor(def, rect, tiles, pal) {
    return {
        kind: def.kind,
        h: pal.h,
        roof: pal.roof,
        wall: pal.wall,
        dark: pal.dark,
        win: pal.win,
        winAlpha: pal.winAlpha,
        neon: pal.neon,
        style: -1,
        emblem: null,
        roofDetail: pal.roofDetail || null,
        rect,
        fp: null, // a landmark is solid to its tile edges: no setback sidewalk node, like a compound
        signText: pal.signText,
        compound: { tx: tiles[0].tx, ty: tiles[0].ty },
        flags: BF.ENTERABLE | BF.HAS_ALARM,
        interior: null
    };
}

// Register one interior body onto every building tile it covers (shared meta, like a compound wing).
function assignTiles(i) {
    for (const t of i.tiles) {
        bldgMeta[t.ty][t.tx] = i.meta;
        const row = buildingId[t.ty * MAP_SIZE + t.tx];
        if (row) {
            buildings.kind[row] = i.kind === 'mall' ? BK.MALL : BK.BANK;
            buildings.flags[row] = i.meta.flags;
            buildings.heightPx[row] = i.meta.h;
            buildings.meta[row] = i.meta;
        }
    }
    i.meta.interior = i;
}

// A low barrier spanning a world rect (split per tile so lowBarrierAt sees it in every tile it lies in).
function spanBarrier(rect, kind, top, opts) {
    return addBarrierSpan(rect, kind, top, opts || {});
}

// Deterministic roster slot (no simRand draws — a restart replays identically).
function mkSlot(base, i, job, x, y, hp, color) {
    return {
        job,
        x,
        y,
        post: { x, y },
        home: { x, y },
        hp,
        maxHp: hp,
        alive: true,
        entity: null,
        color,
        hair: HAIRS[Math.floor(HASH(base + i * 7 + 1) * HAIRS.length)],
        skin: SKINS[Math.floor(HASH(base + i * 11 + 3) * SKINS.length)],
        panicT: 0
    };
}

// ------------------------------------------------------------------ MALL
function buildMall(def) {
    const bx0 = blockOrigin(def.bx0);
    const by0 = blockOrigin(def.by0);
    const bx1 = blockOrigin(def.bx1) + 2;
    const by1 = blockOrigin(def.by1) + 2;
    const block = { x0: bx0 * TILE, y0: by0 * TILE, x1: (bx1 + 1) * TILE, y1: (by1 + 1) * TILE }; // 1008 x 1008
    const rect = {
        x0: block.x0 + SIDEWALK_WIDE,
        y0: block.y0 + SIDEWALK_WIDE,
        x1: block.x1 - SIDEWALK_WIDE,
        y1: block.y1 - SIDEWALK_WIDE
    }; // 912 x 912 building footprint, 48 px sidewalk on every side
    const L = rect.x1 - rect.x0;
    const D = rect.y1 - rect.y0;
    const cx = (rect.x0 + rect.x1) / 2;
    const cy = (rect.y0 + rect.y1) / 2;
    const tiles = [];
    for (let j = by0; j <= by1; j++) for (let k = bx0; k <= bx1; k++) tiles.push({ tx: k, ty: j });

    const mall = {
        kind: 'mall',
        id: def.id,
        name: def.name,
        face: def.face,
        tiles,
        rect,
        L,
        D,
        state: 'open', // the Galleria never shutters its concourse
        hostile: false,
        cutA: 1,
        // Reveal the concourse from the outer edge of the perimeter sidewalk (rect + 48 px), not just from a walker
        // pressed against the shell; a compact lining up a grand atrium bay gets its own approach lane in cutPadCar.
        cutPad: SIDEWALK_WIDE + 16,
        cutPadCar: 170,
        alarmT: 0,
        glass: [],
        atrium: [],
        solids: [],
        kioskCd: [],
        portals: (() => {
            const AT = 68; // half of the 136 px N/S grand-atrium span
            const GH = 34; // half of the 68 px smashable centre showcase bay
            const DH = 34; // each flanking open pedestrian door
            const FT = 28; // half of the 56 px E/W foot concourse door
            const nd = (dir, gy0, gy1, out, inn) => ({
                dir,
                open: { x0: cx - AT, y0: gy0, x1: cx + AT, y1: gy1 },
                outside: out,
                inside: inn,
                car: 'compact-smash',
                glassRect: { x0: cx - GH, x1: cx + GH },
                doorRects: [
                    { x0: cx - AT, x1: cx - GH },
                    { x0: cx + GH, x1: cx + AT }
                ]
            });
            const doorX = cx - AT + DH / 2; // routing target: the left open door centre
            return [
                nd(3, rect.y0, rect.y0 + SHELL, { x: doorX, y: rect.y0 - 12 }, { x: doorX, y: rect.y0 + SHELL + 14 }),
                nd(1, rect.y1 - SHELL, rect.y1, { x: doorX, y: rect.y1 + 12 }, { x: doorX, y: rect.y1 - SHELL - 14 }),
                {
                    dir: 0,
                    open: { x0: rect.x1 - SHELL, y0: cy - FT, x1: rect.x1, y1: cy + FT },
                    outside: { x: rect.x1 + 12, y: cy },
                    inside: { x: rect.x1 - SHELL - 14, y: cy },
                    car: 'none'
                },
                {
                    dir: 2,
                    open: { x0: rect.x0, y0: cy - FT, x1: rect.x0 + SHELL, y1: cy + FT },
                    outside: { x: rect.x0 - 12, y: cy },
                    inside: { x: rect.x0 + SHELL + 14, y: cy },
                    car: 'none'
                }
            ];
        })(),
        block,
        wallRects: [],
        vaultDoorRect: null,
        vaultState: null,
        zones: [],
        roster: []
    };

    // 68 px smashable centre showcase bay on each N/S grand portal; the 34 px flanking doors stay open for walkers.
    for (const p of mall.portals)
        if (p.glassRect)
            mall.atrium.push(
                ...spanBarrier({ x0: p.glassRect.x0, y0: p.open.y0, x1: p.glassRect.x1, y1: p.open.y1 }, 'atrium', 40, {
                    breakable: true
                })
            );

    // Central fountain: a solid counter basin (drawn as an octagon) for shootout cover + a driving obstacle.
    const basin = { x0: cx - 110, y0: cy - 110, x1: cx + 110, y1: cy + 110 };
    mall.solids.push(...spanBarrier(basin, 'counter', 14, {}));
    mall.fountain = basin;

    // 8 structural atrium columns = TRUE bullet-blocking hard cover (wallRects), arranged so the N/S/E/W axes stay clear.
    mall.columns = [];
    for (const [ox, oy] of [
        [-175, -60],
        [-175, 60],
        [175, -60],
        [175, 60],
        [-60, -175],
        [60, -175],
        [-60, 175],
        [60, 175]
    ]) {
        const c = { x0: cx + ox - 20, y0: cy + oy - 20, x1: cx + ox + 20, y1: cy + oy + 20 };
        mall.columns.push(c);
        mall.wallRects.push([c.x0, c.y0, c.x1, c.y1]);
    }

    // 4 L-shaped concrete planter benches (counter height): flanking lanes + spacing cover.
    mall.planters = [];
    for (const [ox, oy] of [
        [-230, -230],
        [230, -230],
        [-230, 230],
        [230, 230]
    ]) {
        const sx = cx + ox;
        const sy = cy + oy;
        const hx = { x0: sx - 70, y0: sy - 9, x1: sx + 70, y1: sy + 9 };
        const vy = { x0: sx - 9, y0: sy - 70, x1: sx + 9, y1: sy + 70 };
        mall.planters.push(hx, vy);
        mall.solids.push(...spanBarrier(hx, 'counter', 14, {}));
        mall.solids.push(...spanBarrier(vy, 'counter', 14, {}));
    }

    // 4 anchor-storefront alcoves in the quadrants: Gems (NW), Electronics (NE), ATM (SW) + Food Court (SE).
    const kiosks = [
        { id: 'gems', label: 'GEMS/WATCHES', x: cx - 300, y: cy - 260, take: 950, hp: 0, atm: false },
        { id: 'elec', label: 'ELECTRONICS', x: cx + 300, y: cy - 260, take: 700, hp: 0, atm: false },
        { id: 'atm', label: 'MALL ATM', x: cx - 300, y: cy + 260, take: 500, hp: 60, atm: true }
    ];
    kiosks.forEach((k, idx) => {
        k.base = { x0: k.x - 30, y0: k.y - 20, x1: k.x + 30, y1: k.y + 20 };
        k.index = idx;
        mall.solids.push(...spanBarrier(k.base, 'counter', 18, {}));
        mall.kioskCd.push(0);
        mall.zones.push({ kind: k.atm ? 'atm' : 'kiosk_rob', x: k.x, y: k.y - 30, r: 40, kiosk: k });
    });
    mall.kiosks = kiosks;
    mall.atmBroken = false;
    mall.bundles = [];

    // Food court (SE): snack counter + 4 tables.
    const snack = { x0: cx + 230, y0: cy + 220, x1: cx + 360, y1: cy + 238 };
    mall.solids.push(...spanBarrier(snack, 'counter', 16, {}));
    mall.snackCounter = snack;
    mall.zones.push({ kind: 'snack', x: (snack.x0 + snack.x1) / 2, y: snack.y0 - 24, r: 44 });
    mall.tables = [];
    for (const [ox, oy] of [
        [-60, 70],
        [60, 70],
        [-60, 130],
        [60, 130]
    ]) {
        const t = {
            x0: snack.x0 + 30 + ox - 14,
            y0: snack.y1 + oy - 14,
            x1: snack.x0 + 30 + ox + 14,
            y1: snack.y1 + oy + 14
        };
        mall.tables.push(t);
        mall.solids.push(...spanBarrier(t, 'counter', 16, {}));
    }

    // 14 wandering shoppers + 4 mall security guards (deterministic, no simRand draws).
    const base = Math.imul(0x51ed + 1, 0x9e3779b1) >>> 0;
    const shoppers = [
        [-260, -120],
        [-260, 120],
        [260, -120],
        [260, 120],
        [-120, -260],
        [120, -260],
        [-120, 260],
        [120, 260],
        [0, -300],
        [0, 300],
        [-300, 0],
        [300, 0],
        [-90, -90],
        [90, 90]
    ];
    shoppers.forEach(([ox, oy], n) => mall.roster.push(mkSlot(base, n, 'shopper', cx + ox, cy + oy, 22, '#e2b98f')));
    [
        [cx - 320, cy + 40],
        [cx + 320, cy - 40],
        [cx - 40, cy + 320],
        [cx + 40, cy - 320]
    ].forEach(([gx, gy], n) => mall.roster.push(mkSlot(base, 20 + n, 'guard', gx, gy, 90, '#1e2a44')));
    for (const slot of mall.roster) {
        slot.waypoints = [
            { x: slot.x, y: slot.y },
            { x: cx - (slot.x - cx) * 0.7, y: cy - (slot.y - cy) * 0.7 },
            { x: cx + (slot.x - cx) * 0.4, y: cy + (slot.y - cy) * 0.4 }
        ];
        slot.wp = 0;
    }

    mall.meta = stampMetaFor(def, rect, tiles, {
        h: 0.24,
        roof: '#2b3550',
        wall: '#39476a',
        dark: '#222c44',
        win: '#d7ecf7',
        winAlpha: 0.5,
        neon: '#22e5ff',
        roofDetail: 'skylightCross',
        signText: 'NEON GALLERIA'
    });
    // The whole 7x7 block shares this meta: mark it so roadgraph only turns the PERIMETER tiles into walk nodes, and keep
    // meta.fp truthy for the lighting/walk lookup. The 48 px sidewalk ring is outside mall.rect, so isSidewalkAt is true.
    mall.meta.fp = block;
    mall.meta.mallBlock = true;
    assignTiles(mall);
    LANDMARK_INTERIORS.push(mall);
    return mall;
}

// ------------------------------------------------------------------ BANK
function buildBank(def) {
    const tx0 = blockOrigin(def.bx);
    const ty0 = blockOrigin(def.by); // block top row = the rear T_ALLEY service lane
    const x0 = tx0 * TILE;
    const yb = (ty0 + 1) * TILE; // building north edge (alley is north of it)
    const rect = { x0, y0: yb, x1: x0 + 3 * TILE, y1: yb + 2 * TILE - 64 }; // 64 px south forecourt sidewalk
    const blockRect = { x0, y0: ty0 * TILE, x1: x0 + 3 * TILE, y1: (ty0 + 3) * TILE }; // whole 3x3 bank block (alley bay + building)
    const L = rect.x1 - rect.x0;
    const D = rect.y1 - rect.y0;
    const cx = (rect.x0 + rect.x1) / 2;
    const FT = 22;
    const tiles = [];
    for (let j = 0; j < 2; j++) for (let k = 0; k < 3; k++) tiles.push({ tx: tx0 + k, ty: ty0 + 1 + j });

    // The vault room sits against the rear (north) wall, sharing it with the service lane.
    const vx0 = cx - 55; // 2952-ish
    const vx1 = cx + 55; // 3062-ish
    const vy1 = rect.y0 + 96; // vault south edge
    const doorHalf = FT;
    const vault = {
        x0: vx0,
        y0: rect.y0,
        x1: vx1,
        y1: vy1
    };
    const vaultDoorRect = { x0: cx - doorHalf, y0: vy1 - SHELL, x1: cx + doorHalf, y1: vy1 };
    const rearBreachRect = { x0: cx - 24, y0: rect.y0, x1: cx + 24, y1: rect.y0 + SHELL };

    const bank = {
        kind: 'bank',
        id: def.id,
        name: def.name,
        face: def.face,
        tiles,
        rect,
        L,
        D,
        state: 'open',
        hostile: false,
        cutA: 1,
        alarmT: 0,
        glass: [],
        atrium: [],
        solids: [],
        kioskCd: [],
        portals: [
            // South main brass door (foot only), on the grand columned facade.
            mkPortal(
                1,
                { x0: cx - FT, y0: rect.y1 - SHELL, x1: cx + FT, y1: rect.y1 },
                { x: cx, y: rect.y1 + 12 },
                { x: cx, y: rect.y1 - SHELL - 14 },
                'none'
            ),
            // North rear service door onto the T_ALLEY (foot only), closer to the vault corridor.
            mkPortal(
                3,
                { x0: cx - 154, y0: rect.y0, x1: cx - 110, y1: rect.y0 + SHELL },
                { x: cx - 132, y: rect.y0 - 12 },
                { x: cx - 132, y: rect.y0 + SHELL + 14 },
                'none'
            )
        ],
        // Interior partition walls: the enclosed vault room (its north side is the building shell).
        wallRects: [
            [vx0 - SHELL, rect.y0, vx0, vy1], // vault west wall
            [vx1, rect.y0, vx1 + SHELL, vy1], // vault east wall
            [vx0 - SHELL, vy1 - SHELL, vaultDoorRect.x0, vy1], // vault south wall (left of the door)
            [vaultDoorRect.x1, vy1 - SHELL, vx1 + SHELL, vy1] // vault south wall (right of the door)
        ],
        vault,
        vaultDoorRect,
        rearBreachRect,
        rearBreachCenter: { x: cx, y: rect.y0 },
        vanSpot: { x: cx, y: rect.y0 - 72, angle: 0 }, // the armoured van's parking spot in the rear alley
        blockRect,
        van: null,
        vaultState: 'locked', // 'locked' | 'drilling' | 'open'
        drillT: 0,
        rearBreached: false,
        lockdownUntil: 0,
        looted: false,
        zones: [],
        roster: []
    };

    // High teller counter separating the lobby from the back corridor (a walk gap at the centre for staff).
    bank.solids.push(
        ...spanBarrier({ x0: rect.x0 + 24, y0: rect.y0 + 160, x1: cx - 28, y1: rect.y0 + 172 }, 'counter', 12, {})
    );
    bank.solids.push(
        ...spanBarrier({ x0: cx + 28, y0: rect.y0 + 160, x1: rect.x1 - 24, y1: rect.y0 + 172 }, 'counter', 12, {})
    );
    bank.tellerCounter = { y0: rect.y0 + 160, y1: rect.y0 + 172 };

    // Vault-crack interaction just south of the vault door.
    bank.zones.push({ kind: 'vault', x: cx, y: vy1 + 24, r: 44 });

    // 2 tellers behind the counter (cower) + 3 armed bank guards in the lobby.
    const base = Math.imul(0xba2c + 5, 0x9e3779b1) >>> 0;
    bank.roster.push(mkSlot(base, 0, 'teller', cx - 120, rect.y0 + 148, 60, '#6b2b2b'));
    bank.roster.push(mkSlot(base, 1, 'teller', cx + 120, rect.y0 + 148, 60, '#6b2b2b'));
    bank.roster.push(mkSlot(base, 2, 'guard', rect.x0 + 80, rect.y1 - 70, 110, '#25334a'));
    bank.roster[bank.roster.length - 1].weapon = 'shotgun'; // one of the three carries a pump gun
    bank.roster.push(mkSlot(base, 3, 'guard', cx, rect.y1 - 96, 110, '#25334a'));
    bank.roster.push(mkSlot(base, 4, 'guard', rect.x1 - 80, rect.y1 - 70, 110, '#25334a'));

    bank.meta = stampMetaFor(def, rect, tiles, {
        h: 0.22,
        roof: '#cfc7b4',
        wall: '#b8ae98',
        dark: '#8f8672',
        win: '#f2ead6',
        winAlpha: 0.4,
        neon: '#ffd400',
        roofDetail: null,
        signText: 'RESERVE'
    });
    bank.meta.fp = rect; // walk-graph node marker for the bank tiles (the 64 px forecourt strip is outside rect → sidewalk)
    assignTiles(bank);
    LANDMARK_INTERIORS.push(bank);
    return bank;
}

// Stamp both set-pieces into the finished (post-applySetbacks) city. Called from buildCity() before sealBarriers().
export function stampLandmarkInteriors() {
    LANDMARK_INTERIORS.length = 0;
    buildMall(MALL_DEF);
    buildBank(BANK_DEF);
}

// Reset the *runtime* (state, glass, roster placement) — called from populateWorld() on restart / every test boot.
export function resetInteriorRuntime() {
    for (const shop of INTERIORS) {
        shop.state = 'open';
        shop.hostile = false;
        shop.looted = false;
        shop.robT = 0;
        shop.dropAt = 0;
        shop.bundles.length = 0;
        shop.robUntil = 0;
        shop.alarmT = 0;
        shop.cutA = 1;
        shop.feisty = false;
        for (const g of shop.glass) g.broken = false;
        for (const slot of shop.roster) {
            slot.alive = true;
            slot.hp = slot.maxHp;
            slot.entity = null;
        }
    }
    // Landmark set-pieces back to their fresh state (no simRand draws).
    for (const i of LANDMARK_INTERIORS) {
        i.state = 'open';
        i.hostile = false;
        i.cutA = 1;
        i.alarmT = 0;
        for (const g of i.glass) g.broken = false;
        for (const a of i.atrium) a.broken = false;
        for (const slot of i.roster) {
            slot.alive = true;
            slot.hp = slot.maxHp;
            slot.entity = null;
        }
        if (i.kind === 'mall') {
            i.looted = false;
            i.atmBroken = false;
            if (i.bundles) i.bundles.length = 0;
            for (let k = 0; k < i.kioskCd.length; k++) i.kioskCd[k] = 0;
            for (const k of i.kiosks) {
                k.taken = false;
                k.hp = k.atm ? 60 : 0;
            }
        }
        if (i.kind === 'bank') {
            i.vaultState = 'locked';
            i.drillT = 0;
            i.rearBreached = false;
            i.lockdownUntil = 0;
            i.looted = false;
            i.state = 'open';
            i.van = null;
        }
    }
}

// --- collision predicates (the only hot path: called per corner per walker/bullet/car) ---

// Interior shell at a world point: true for the ~12 px brick band, false on the floor, the open doorway and (while the
// shop is open) the glazed window openings. A shuttered (robbed) shop seals its door and windows as solid steel.
// Landmarks (mall / bank) route to landmarkWallAt: their shell is split by their several portals and their interior
// partition walls / closed vault door are tested directly.
export function interiorWallAt(shop, wx, wy) {
    if (shop.kind === 'mall' || shop.kind === 'bank') return landmarkWallAt(shop, wx, wy);
    const { a, d } = toLocal(shop, wx, wy);
    if (a < 0 || a > shop.L || d < 0 || d > shop.D) return false;
    if (a >= SHELL && a <= shop.L - SHELL && d >= SHELL && d <= shop.D - SHELL) {
        const g = shop.garageBox; // a safehouse's parked-car bays: a solid block inside the floor
        return !!g && a >= g.a0 && a <= g.a1 && d >= g.d0 && d <= g.d1;
    }
    if (d <= SHELL) {
        if (sealedFront(shop)) return true; // steel shutter seals the whole front band
        if (a >= shop.door.a0 && a <= shop.door.a1) return false; // doorway
        for (const w of shop.windows) if (a >= w.a0 && a <= w.a1) return false; // glazed opening
    }
    return true;
}

// A landmark's solid walls: every shell band (split by its portal openings) + its interior partition walls + the
// closed vault door. Point-in-AABB against the walls-only solid list, so it always agrees with the circle test.
function landmarkWallAt(i, wx, wy) {
    if (!pInRect(wx, wy, i.rect)) return false;
    for (const R of landmarkSolidRects(i, false)) if (wx >= R[0] && wx <= R[2] && wy >= R[1] && wy <= R[3]) return true;
    return false;
}

// A point secure inside a *solid* interior footprint (shops + bank). The mall returns false so its concourse is
// drive-through-able (blockerAt must not freeze a compact car 1 px inside the shattered atrium).
export function inShopRectAt(wx, wy) {
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return false;
    const i = bldgMeta[ty]?.[tx]?.interior;
    if (!i || i.kind === 'mall') return false;
    if (i.kind === 'bank') return pInRect(wx, wy, i.rect);
    const { a, d } = toLocal(i, wx, wy);
    return a >= 0 && a <= i.L && d >= 0 && d <= i.D;
}

// A point inside ANY interior footprint (shops + bank + mall). Used by isSidewalkAt so no ambient pedestrian ever
// spawns on a concourse floor while commuters stay on the surrounding avenue sidewalks.
export function inInteriorRectAt(wx, wy) {
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return false;
    const i = bldgMeta[ty]?.[tx]?.interior;
    if (!i) return false;
    if (i.kind === 'mall' || i.kind === 'bank') return pInRect(wx, wy, i.rect);
    const { a, d } = toLocal(i, wx, wy);
    return a >= 0 && a <= i.L && d >= 0 && d <= i.D;
}

export function shopAt(wx, wy) {
    const tx = Math.floor(wx / TILE);
    const ty = Math.floor(wy / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_SIZE || ty >= MAP_SIZE) return null;
    const i = bldgMeta[ty]?.[tx]?.interior;
    if (!i) return null;
    if (i.kind === 'mall' || i.kind === 'bank') return pInRect(wx, wy, i.rect) ? i : null;
    const { a, d } = toLocal(i, wx, wy);
    return a >= 0 && a <= i.L && d >= 0 && d <= i.D ? i : null;
}

export function shopCenter(shop) {
    return { x: (shop.rect.x0 + shop.rect.x1) / 2, y: (shop.rect.y0 + shop.rect.y1) / 2 };
}
export { toWorld as shopToWorld, rectAW as shopRectAW };

// Force the baked ground pages of a shop's tiles to re-draw (steel shutter rolling down/up).
export function markShopDirty(shop) {
    for (const t of shop.tiles) {
        if (barrierDirty.n < 64) barrierDirty.tiles[barrierDirty.n++] = t.ty * MAP_SIZE + t.tx;
    }
    barrierDirty.version++;
}

// A shop's cash-register bell (shared by the sim shell and the runtime, wired through the audio event bus).
export function shopBell(x, y) {
    audio.registerBell(x, y);
}

// --- exact Circle-vs-AABB collision (the 12 px shell, counter, glass, shutter) ---
// Every shop in the world at/around a world point (unique), from the 3x3 tile neighbourhood.
function shopsNear(x, y) {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    const out = [];
    for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) {
            const s = bldgMeta[ty + oy]?.[tx + ox]?.interior;
            if (s && !out.includes(s)) out.push(s);
        }
    return out;
}

export function nearInterior(x, y) {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) if (bldgMeta[ty + oy]?.[tx + ox]?.interior) return true;
    return false;
}

// Is any glass pane overlapping `wr` still intact (walkers are stopped by it)?
function shopGlassIntact(shop, wr) {
    for (const g of shop.glass)
        if (!g.broken && g.x1 > wr.x0 && g.x0 < wr.x1 && g.y1 > wr.y0 && g.y0 < wr.y1) return true;
    return false;
}

// Split a horizontal shell band into the solid pieces left after its vertical openings (N/S portals + the bank breach).
function bandH(out, x0, x1, y0, y1, cuts) {
    cuts = cuts.filter((c) => c[1] > x0 && c[0] < x1).sort((a, b) => a[0] - b[0]);
    let cur = x0;
    for (const [c0, c1] of cuts) {
        if (c0 > cur) out.push([cur, y0, Math.min(c0, x1), y1]);
        cur = Math.max(cur, Math.min(c1, x1));
    }
    if (cur < x1) out.push([cur, y0, x1, y1]);
}
// Split a vertical shell band into the solid pieces left after its horizontal openings (E/W portals).
function bandV(out, x0, x1, y0, y1, cuts) {
    cuts = cuts.filter((c) => c[1] > y0 && c[0] < y1).sort((a, b) => a[0] - b[0]);
    let cur = y0;
    for (const [c0, c1] of cuts) {
        if (c0 > cur) out.push([x0, cur, x1, Math.min(c0, y1)]);
        cur = Math.max(cur, Math.min(c1, y1));
    }
    if (cur < y1) out.push([x0, cur, x1, y1]);
}
// The along-band opening ranges of one landmark face (world x for N/S, world y for E/W), plus the bank breach on N.
function shellCuts(i, dir) {
    if (i.state === 'robbed') return []; // police crime-scene seal (or a successful-heist lockdown): every door shut
    const cuts = [];
    for (const p of i.portals) {
        if (p.dir !== dir) continue;
        if (dir === 0 || dir === 2) cuts.push([p.open.y0, p.open.y1]);
        else cuts.push([p.open.x0, p.open.x1]);
    }
    if (dir === 3 && i.kind === 'bank' && i.rearBreached) cuts.push([i.rearBreachRect.x0, i.rearBreachRect.x1]);
    return cuts;
}

// The world AABBs of a landmark interior. Walls-only (walk=false): the shell ring split by every portal opening + the
// interior partition walls + the closed vault door. walk=true adds the intact atrium glass and the solid counter bases.
export function landmarkSolidRects(i, walk) {
    const r = i.rect;
    const out = [];
    bandH(out, r.x0, r.x1, r.y0, r.y0 + SHELL, shellCuts(i, 3)); // north band
    bandH(out, r.x0, r.x1, r.y1 - SHELL, r.y1, shellCuts(i, 1)); // south band
    bandV(out, r.x0, r.x0 + SHELL, r.y0 + SHELL, r.y1 - SHELL, shellCuts(i, 2)); // west band
    bandV(out, r.x1 - SHELL, r.x1, r.y0 + SHELL, r.y1 - SHELL, shellCuts(i, 0)); // east band
    for (const w of i.wallRects) out.push(w);
    if (i.vaultDoorRect && i.vaultState !== 'open')
        out.push([i.vaultDoorRect.x0, i.vaultDoorRect.y0, i.vaultDoorRect.x1, i.vaultDoorRect.y1]);
    if (walk) {
        for (const b of i.solids) if (!b.broken) out.push([b.x0, b.y0, b.x1, b.y1]);
        for (const b of i.glass) if (!b.broken) out.push([b.x0, b.y0, b.x1, b.y1]);
        for (const b of i.atrium) if (!b.broken) out.push([b.x0, b.y0, b.x1, b.y1]);
    }
    return out;
}

// The solid world AABBs of a shop: shell ring (front band split around door + windows, or sealed when shuttered),
// plus the counter and any intact glass for walkers. Mode 'wall' omits the counter/glass (bullets fly over the counter
// and shatter glass rather than being stopped by it).
export function interiorSolidRects(shop, walk) {
    if (shop.kind === 'mall' || shop.kind === 'bank') return landmarkSolidRects(shop, walk);
    const r = shop.rect;
    const out = [];
    const aw = (a0, d0, a1, d1) => {
        const o = rectAW(shop, a0, d0, a1, d1);
        return [o.x0, o.y0, o.x1, o.y1];
    };
    const top = [r.x0, r.y0, r.x1, r.y0 + SHELL];
    const bottom = [r.x0, r.y1 - SHELL, r.x1, r.y1];
    const left = [r.x0, r.y0 + SHELL, r.x0 + SHELL, r.y1 - SHELL];
    const right = [r.x1 - SHELL, r.y0 + SHELL, r.x1, r.y1 - SHELL];
    const frontIsSide = shop.face === 0 || shop.face === 2;
    if (!frontIsSide) {
        out.push(shop.face === 1 ? top : bottom); // the wall opposite the front
        out.push(left);
        out.push(right);
    } else {
        out.push(top);
        out.push(bottom);
        out.push(shop.face === 0 ? left : right);
    }
    if (sealedFront(shop)) {
        out.push(aw(0, 0, shop.L, SHELL)); // steel shutter seals the whole front
    } else {
        const cuts = [[shop.door.a0, shop.door.a1]];
        for (const w of shop.windows) cuts.push([w.a0, w.a1]);
        cuts.sort((a, b) => a[0] - b[0]);
        let cur = 0;
        for (const [c0, c1] of cuts) {
            if (c0 > cur) out.push(aw(cur, 0, c0, SHELL));
            cur = Math.max(cur, c1);
        }
        if (cur < shop.L) out.push(aw(cur, 0, shop.L, SHELL));
        if (walk)
            for (const w of shop.windows) {
                const wr = rectAW(shop, w.a0, 0, w.a1, SHELL);
                if (shopGlassIntact(shop, wr)) out.push([wr.x0, wr.y0, wr.x1, wr.y1]);
            }
    }
    if (shop.garageBox) out.push(aw(shop.garageBox.a0, shop.garageBox.d0, shop.garageBox.a1, shop.garageBox.d1)); // bays: solid for everyone
    if (walk && shop.counter) out.push(aw(shop.counter.a0, shop.counter.d0, shop.counter.a1, shop.counter.d1));
    if (walk && shop.furniture) for (const f of shop.furniture) out.push(aw(f.a0, f.d0, f.a1, f.d1));
    return out;
}

// Minimal translation to separate circle (cx,cy,r) from an AABB, or null if it does not overlap.
export function rectSeparation(cx, cy, r, x0, y0, x1, y1) {
    if (
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(r) ||
        !Number.isFinite(x0) ||
        !Number.isFinite(y0) ||
        !Number.isFinite(x1) ||
        !Number.isFinite(y1)
    )
        return null;
    const nx = Math.max(x0, Math.min(cx, x1));
    const ny = Math.max(y0, Math.min(cy, y1));
    const dx = cx - nx;
    const dy = cy - ny;
    const d2 = dx * dx + dy * dy;
    if (d2 >= r * r) return null;
    if (d2 > 1e-6) {
        const d = Math.sqrt(d2);
        const k = (r - d) / d;
        return { px: dx * k, py: dy * k, depth: r - d };
    }
    // centre inside the rect: leave through the nearest edge
    const l = cx - x0;
    const ri = x1 - cx;
    const t = cy - y0;
    const b = y1 - cy;
    const m = Math.min(l, ri, t, b);
    if (m === l) return { px: -(l + r), py: 0, depth: l + r };
    if (m === ri) return { px: ri + r, py: 0, depth: ri + r };
    if (m === t) return { px: 0, py: -(t + r), depth: t + r };
    return { px: 0, py: b + r, depth: b + r };
}

// Exact circle overlap against any shop's solid walls (walk mode adds counter/glass). Jam-proof: a thin 12 px wall or
// a doorway corner can never slip between two sample points because the whole segment is tested analytically.
export function interiorBlocksCircle(x, y, r, walk) {
    for (const shop of shopsNear(x, y))
        for (const R of interiorSolidRects(shop, walk))
            if (rectSeparation(x, y, r, R[0], R[1], R[2], R[3])) return true;
    return false;
}

// Push an entity out of any shop wall it overlaps (called after movement and when a shutter closes). Returns true if it
// was moved. Anything inside a shop only ever overlaps the shell/counter/glass, so this can always find a way out.
export function depenetrateInterior(ent, r) {
    let moved = false;
    if (!Number.isFinite(ent.x) || !Number.isFinite(ent.y)) return false;
    for (let pass = 0; pass < 4; pass++) {
        let best = null;
        for (const shop of shopsNear(ent.x, ent.y))
            for (const R of interiorSolidRects(shop, true)) {
                const s = rectSeparation(ent.x, ent.y, r, R[0], R[1], R[2], R[3]);
                if (s && (!best || s.depth > best.depth)) best = s;
            }
        if (!best) break;
        ent.x += best.px;
        ent.y += best.py;
        moved = true;
    }
    return moved;
}

// Does a straight segment touch any enterable shop tile? (keeps the generic bullet path untouched elsewhere)
export function segmentHitsInteriorTile(x0, y0, x1, y1) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / 16));
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        if (nearInterior(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return true;
    }
    return false;
}

// March a segment and report the first interior shell wall or intact glass pane it crosses (4 px sub-steps so an Uzi
// round moving ~14 px/tick can never tunnel through a 12 px wall). Non-enterable buildings keep their existing point test.
export function sweepInteriorWall(x0, y0, x1, y1) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / 4));
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const px = x0 + (x1 - x0) * t;
        const py = y0 + (y1 - y0) * t;
        for (const shop of shopsNear(px, py)) {
            if (interiorWallAt(shop, px, py)) return { x: px, y: py, kind: 'wall' };
            if (shop.kind === 'mall' || shop.kind === 'bank') {
                for (const b of [...shop.atrium, ...shop.glass])
                    if (!b.broken && px >= b.x0 && px < b.x1 && py >= b.y0 && py < b.y1)
                        return { x: px, y: py, kind: 'glass' };
                continue;
            }
            const { a, d } = toLocal(shop, px, py);
            if (d >= 0 && d <= SHELL && a >= 0 && a <= shop.L && !sealedFront(shop)) {
                for (const w of shop.windows)
                    if (a >= w.a0 && a <= w.a1 && shopGlassIntact(shop, rectAW(shop, w.a0, 0, w.a1, SHELL)))
                        return { x: px, y: py, kind: 'glass' };
            }
        }
    }
    return null;
}

// The doorway portal: a point just OUTSIDE the door and one just INSIDE the interior.
export function shopEntryPortal(shop) {
    const midA = (shop.door.a0 + shop.door.a1) / 2;
    return { outside: toWorld(shop, midA, -10), inside: toWorld(shop, midA, SHELL + 12) };
}

// Generalised multi-doorway portal picker for the mall / bank: the closest open doorway to the actor (weighted a little
// toward the target, so a cop chasing you into the East door does not run all the way round to the West one).
export function nearestInteriorPortal(i, ax, ay, tx, ty) {
    let best = null;
    let bestScore = Infinity;
    for (const p of i.portals) {
        const mx = (p.outside.x + p.inside.x) / 2;
        const my = (p.outside.y + p.inside.y) / 2;
        const da = Math.hypot(ax - mx, ay - my);
        const dt = tx === undefined ? 0 : Math.hypot(tx - mx, ty - my);
        const score = da + dt * 0.35;
        if (score < bestScore) {
            bestScore = score;
            best = p;
        }
    }
    return best;
}

// Steering waypoint for an actor crossing a mall/bank threshold, in EITHER direction. Picks the nearest doorway and
// returns the next leg (outside -> inside when entering, inside -> outside when leaving).
export function interiorEntryWaypoint(i, ax, ay, tx, ty) {
    const p = nearestInteriorPortal(i, ax, ay, tx, ty);
    if (!p) return null;
    if (inInteriorRectAt(ax, ay)) {
        const d = Math.hypot(ax - p.inside.x, ay - p.inside.y);
        return d > SHELL + 12 ? p.inside : p.outside;
    }
    const d = Math.hypot(ax - p.outside.x, ay - p.outside.y);
    return d > 10 ? p.outside : p.inside;
}

// Steering waypoint for an actor crossing a shop threshold. `entering`: actor outside -> target inside. Handles BOTH
// directions, so a cop already inside a shop also routes back OUT through the doorway when the player runs outside.
// Landmarks route to their nearest of several doorways instead of a single storefront.
export function entryWaypoint(shop, entering, ax, ay, tx, ty) {
    if (shop && (shop.kind === 'mall' || shop.kind === 'bank')) return interiorEntryWaypoint(shop, ax, ay, tx, ty);
    const p = shopEntryPortal(shop);
    const { d } = toLocal(shop, ax, ay);
    // Monotonic two-leg route so an actor never oscillates at the threshold:
    //   entering: far outside -> outside portal -> inside portal
    //   exiting:  deep inside -> inside portal -> outside portal
    if (entering) return d < -10 ? p.outside : p.inside;
    return d > SHELL + 12 ? p.inside : p.outside;
}

// Car rules for the mall, tested against the *whole car footprint* (the 12 px atrium is thinner than the corner spacing,
// so a per-corner sample can straddle it). Returns true (hard block), an intact atrium barrier (smashable), or undefined.
export function mallCarRuleBox(mall, wx, wy, radius) {
    const overlap = (o) => !(wx + radius <= o.x0 || wx - radius >= o.x1 || wy + radius <= o.y0 || wy - radius >= o.y1);
    for (const p of mall.portals) {
        if (!overlap(p.open)) continue;
        if (p.dir === 0 || p.dir === 2) return true; // E/W foot concourse: vehicles never
        // N/S 3-bay grand atrium: the flanking 34 px doors are car-proof bollarded, and heavy rigs bounce off the mullions.
        if (p.doorRects && p.doorRects.some(overlap)) return true;
        if (radius >= 17) return true;
        if (p.glassRect) {
            const g = { x0: p.glassRect.x0, y0: p.open.y0, x1: p.glassRect.x1, y1: p.open.y1 };
            if (overlap(g))
                for (const b of mall.atrium)
                    if (!b.broken && b.x1 > g.x0 && b.x0 < g.x1 && b.y1 > g.y0 && b.y0 < g.y1) return b;
        }
        return undefined; // centre glass already shattered: drive on through
    }
    return undefined;
}

// Exact circle-vs-AABB test against the mall's shell walls + partition walls + solid kiosk / fountain / column bases.
// Deliberately EXCLUDES the atrium glass so a compact car can reach and shatter it instead of being hard-stopped here.
export function mallBlocksCircle(mall, wx, wy, r) {
    for (const R of landmarkSolidRects(mall, false)) if (rectSeparation(wx, wy, r, R[0], R[1], R[2], R[3])) return true;
    for (const b of mall.solids) if (!b.broken && rectSeparation(wx, wy, r, b.x0, b.y0, b.x1, b.y1)) return true;
    return false;
}

// Police crime-scene lockdown on Wasted/Busted (called from applyRespawn, so the death camera never sees it pop).
// Bank + any mid-robbery shop is shut for its cooldown, loot confiscated, decals scrubbed; the Mall's kiosks just cool
// down and its guards stand down (the concourse never shuts).
export function sealActiveHeistsOnDefeat() {
    const now = simClock.now;
    for (const i of LANDMARK_INTERIORS) {
        if (i.kind === 'bank') {
            const hot = i.hostile || i.vaultState !== 'locked' || i.alarmT > 0 || i.rearBreached;
            if (!hot) continue;
            i.bundles.length = 0;
            i.vaultState = 'locked';
            i.rearBreached = false;
            i.hostile = false;
            i.alarmT = 0;
            i.drillT = 0;
            i.state = 'robbed'; // sealed shutters: the doors are solid until the lockdown expires
            i.lockdownUntil = now + 2 * worldClock.daySec;
            clearDecalsInRect(i.rect.x0, i.rect.y0, i.rect.x1, i.rect.y1);
            sweepCashInRect(i.rect);
            sweepTransientDrops();
            markShopDirty(i);
        } else if (i.kind === 'mall') {
            i.hostile = false;
            if (i.bundles) i.bundles.length = 0;
            sweepCashInRect(i.rect);
            for (let k = 0; k < i.kioskCd.length; k++)
                if (i.kiosks[k] && (i.kiosks[k].taken || (i.kiosks[k].atm && i.atmBroken)))
                    i.kioskCd[k] = now + worldClock.daySec;
            i.atmBroken = false;
        }
    }
    for (const shop of INTERIORS) {
        if (!(shop.hostile || shop.state === 'robbery')) continue;
        shop.state = 'robbed';
        shop.hostile = false;
        shop.needsShut = true;
        shop.robUntil = now + worldClock.daySec;
        shop.bundles.length = 0;
        shop.alarmT = 0;
        sweepCashInRect(shop.rect);
        sweepTransientDrops();
        markShopDirty(shop);
    }
}

// ============================================================================
// PR 19 runtime data ops (pure state + bundle placement; callers own SFX / heat / banners)
// ============================================================================
const VAULT_LOOT = 15000;
const VAULT_PALLETS = 4;

// Open a bank vault: set the state, (optionally) blow the rear alley breach, and lay out the 4 cash pallets.
export function openVaultData(bank, blast) {
    if (bank.vaultState === 'open') return false;
    bank.vaultState = 'open';
    bank.drillT = 0;
    if (blast) bank.rearBreached = true;
    bank.looted = false;
    bank.bundles = [];
    const v = bank.vault;
    const each = Math.round(VAULT_LOOT / VAULT_PALLETS);
    const cols = 2;
    for (let n = 0; n < VAULT_PALLETS; n++) {
        const x = v.x0 + 26 + (n % cols) * ((v.x1 - v.x0 - 52) / (cols - 1));
        const y = v.y0 + 34 + Math.floor(n / cols) * 34;
        bank.bundles.push({ x, y, amount: each, taken: false, gold: n % 2 === 0 });
    }
    return true;
}

// A rocket / explosion landed ON the vault door: breach the vault.
export function breachVaultDoorAt(x, y) {
    for (const i of LANDMARK_INTERIORS) {
        if (i.kind !== 'bank' || i.vaultState === 'open' || !i.vaultDoorRect) continue;
        if (pInRect(x, y, i.vaultDoorRect)) {
            openVaultData(i, false);
            return i;
        }
    }
    return null;
}

// A car bomb / explosion in the rear alley within 110 px of the vault's rear wall centre: breach + walkable gap.
export function breachBankVaultAt(x, y) {
    for (const i of LANDMARK_INTERIORS) {
        if (i.kind !== 'bank' || i.vaultState === 'open') continue;
        const c = i.rearBreachCenter;
        if (Math.hypot(x - c.x, y - c.y) <= 110) {
            openVaultData(i, true);
            return i;
        }
    }
    return null;
}

// A bullet / melee hit on the Mall ATM (hp 60). Returns the mall if this hit destroyed it (caller bursts the cash).
export function hitMallAtm(x, y, damage) {
    for (const i of LANDMARK_INTERIORS) {
        if (i.kind !== 'mall' || i.atmBroken) continue;
        const k = i.kiosks[2];
        if (!k || !pInRect(x, y, { x0: k.base.x0 - 6, y0: k.base.y0 - 6, x1: k.base.x1 + 6, y1: k.base.y1 + 6 }))
            continue;
        k.hp -= damage;
        if (k.hp <= 0) {
            i.atmBroken = true;
            return i;
        }
        return null;
    }
    return null;
}

// Lay out the ATM's 2-3 fast cash bundles (caller plays the alarm + credits heat). Deterministic count per day.
export function burstAtmData(mall, nowTick) {
    const k = mall.kiosks[2];
    const n = 2 + (Math.floor((nowTick / 60 + mall.kioskCd.length * 7) % 2) ? 1 : 0);
    const total = k.take;
    mall.bundles = mall.bundles || [];
    for (let b = 0; b < n; b++) {
        const a = (b / n) * Math.PI * 2 + 0.5;
        mall.bundles.push({
            x: k.x + Math.cos(a) * (30 + b * 6),
            y: k.y + Math.sin(a) * (30 + b * 6),
            amount: Math.max(25, Math.round(total / n)),
            taken: false
        });
    }
    mall.kioskCd[2] = nowTick + 480; // reopened by reset below via the day cooldown in updateMall
    return mall.bundles;
}
export function landmarkAt(wx, wy, pad = 0) {
    for (const i of LANDMARK_INTERIORS) {
        const r = i.rect;
        if (wx >= r.x0 - pad && wx <= r.x1 + pad && wy >= r.y0 - pad && wy <= r.y1 + pad) return i;
    }
    return null;
}

// Car rules at a mall doorway. Returns true (a hard block), an intact atrium barrier handle (a compact car at speed may
// smash it through the normal breakable path), or undefined (not a mall doorway — let the generic collision decide).
// E/W portals are pedestrian-only (a car is always stopped); N/S atrium portals block heavy rigs (radius >= 17, i.e.
// spec.w >= 33: van/hauler/swat_van/ambulance/firetruck/tank) but let a compact/sports car reach the atrium glass.
export function mallCarRule(mall, wx, wy, radius) {
    for (const p of mall.portals) {
        const o = p.open;
        if (wx < o.x0 || wx > o.x1 || wy < o.y0 || wy > o.y1) continue;
        if (p.dir === 0 || p.dir === 2) return true; // East / West foot portal: vehicles never
        if (radius >= 17) return true; // heavy rig too wide for the reinforced atrium pillars
        for (const b of mall.atrium) if (!b.broken && wx >= b.x0 && wx < b.x1 && wy >= b.y0 && wy < b.y1) return b;
        return undefined; // atrium already shattered: generic collision sees an open floor
    }
    return undefined;
}
