// AnchorTable (ENGINE-SPEC §2.6): one row per named spot on (or in) a building compound. Flat SoA, never saved
// (rebuilt from the seed with buildCity), append-only within a build. `owner` points at the BuildingRegistry row of
// the compound that registered the anchor, so a precinct can find its own impound slot and nothing else's.
export const AK = {
    NONE: 0,
    RESPAWN: 1,
    ER_BAY: 2,
    AMBULANCE_BAY: 3,
    MOTOR_POOL: 4,
    IMPOUND_SLOT: 5,
    PUMP: 6,
    CRANE_HOOK: 7,
    RAMP_ENTRY: 8,
    PAYPHONE: 9,
    PICKUP_SPAWN: 10,
    PARKED_CAR: 11,
    PLAYER_SPAWN: 12,
    MISSION: 13,
    EXPORT_BOARD: 14,
    KEEP_CLEAR: 15,
    FIRE_BAY: 16
};

export const MAX_ANCHORS = 4096;

export const anchors = {
    x: new Float32Array(MAX_ANCHORS),
    y: new Float32Array(MAX_ANCHORS),
    level: new Uint8Array(MAX_ANCHORS),
    kind: new Uint8Array(MAX_ANCHORS),
    arg: new Uint16Array(MAX_ANCHORS), // kind-specific payload (e.g. a BuildingFlags respawn bit)
    owner: new Uint16Array(MAX_ANCHORS), // BuildingRegistry row, 0 = not a building
    count: 0
};

export function addAnchor(kind, x, y, arg = 0, owner = 0) {
    if (anchors.count >= MAX_ANCHORS) throw new Error('AnchorTable full');
    const i = anchors.count++;
    anchors.x[i] = x;
    anchors.y[i] = y;
    anchors.level[i] = 0;
    anchors.kind[i] = kind;
    anchors.arg[i] = arg;
    anchors.owner[i] = owner;
    return i;
}

export function resetAnchors() {
    anchors.count = 0;
}

// Nearest anchor of one kind to (x, y), or null. The table holds a few dozen rows, so a linear scan is exact and
// costs less than any index we would have to keep in sync.
export function nearestAnchor(kind, x, y) {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < anchors.count; i++) {
        if (anchors.kind[i] !== kind) continue;
        const d = Math.hypot(anchors.x[i] - x, anchors.y[i] - y);
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best < 0
        ? null
        : { index: best, x: anchors.x[best], y: anchors.y[best], owner: anchors.owner[best], dist: bestD };
}

// Nearest RESPAWN anchor whose arg carries the wanted BuildingFlags respawn bit (RESPAWN_WASTED = a hospital,
// RESPAWN_BUSTED = a precinct). Both kinds emit RESPAWN anchors, so the flag is what keeps them apart.
export function nearestRespawnAnchor(flag, x, y) {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < anchors.count; i++) {
        if (anchors.kind[i] !== AK.RESPAWN || anchors.arg[i] !== flag) continue;
        const d = Math.hypot(anchors.x[i] - x, anchors.y[i] - y);
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best < 0
        ? null
        : { index: best, x: anchors.x[best], y: anchors.y[best], owner: anchors.owner[best], dist: bestD };
}

// First anchor of one kind owned by a BuildingRegistry row (a precinct's IMPOUND_SLOT, a hospital's ER_BAY...)
export function anchorOfOwner(kind, owner) {
    for (let i = 0; i < anchors.count; i++) {
        if (anchors.kind[i] === kind && anchors.owner[i] === owner)
            return { index: i, x: anchors.x[i], y: anchors.y[i] };
    }
    return null;
}
