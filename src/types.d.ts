// Domain records for the incremental `// @ts-check` rollout (PR 24).
//
// `tsconfig.json` sets `checkJs: false`, so only files carrying an explicit `// @ts-check`
// header are type-checked. These interfaces exist so those files can read simulation records
// through `state.js` without a forest of `TS2339` noise.
//
// `Car` / `Ped` / `Player` are also real classes (`src/ecs/*.js`) whose fields are installed at
// runtime as prototype accessors by `installFields()`. TypeScript cannot see those, so the
// interfaces below are the single source of truth for the field list, declared from the
// `FIELDS` tables. Every interface keeps an open index signature for the long tail of
// dynamically created properties so a first pass can land without a 3 000-line diff.

/** One vehicle. Mirrors `FIELDS` in `src/ecs/cars.js` plus the cold reference fields. */
export interface Car {
    eid: number;
    id: number;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    /** Stacked floor (0 = ground plane, 1+ = a deck in `src/world/levels.js`). */
    level: number;
    angle: number;
    spin: number;
    speed: number;
    throttle: number;
    slip: number;
    cruiseSpeed: number;
    handbrake: boolean;
    hp: number;
    maxHp: number;
    doorT: number;
    burnTimer: number;
    burnT: number;
    scrapeT: number;
    crashAt: number;
    poppedTires: number;
    medkitUsed: boolean;
    serviceLock: boolean;
    missionCar: boolean;
    despawn: boolean;
    impounded: boolean;
    sirenOn: boolean;
    lightsOnly: boolean;
    headlightsOff: boolean;
    radioStation: number;
    honkCooldown: number;
    hornAt: number;
    bombTimer: number;
    bombBeep: number;
    hasBomb: boolean;
    bombArmed: boolean;
    turretAngle: number;
    targetAngle: number;
    driver: boolean;
    deployed: boolean;
    crewCount: number;
    deployT: number;
    roadDir: number;
    nextRoadDir: number;
    intersectKey: number;
    turnCooldown: number;
    stuckTimer: number;
    reverseTimer: number;
    pursuit: boolean;
    stranded: boolean;
    pursuitRole: number;
    pinT: number;
    aiMode: string;
    airborne: boolean;
    onBridge: boolean;
    onRamp: boolean;
    onBarge: boolean;
    rampBascule: boolean;
    sunk: boolean;
    sink: number;
    color: string;
    paletteID: number;
    typeKey: string;
    /** Archetype spec (see `CAR_TYPES` in `src/config.js`). */
    spec: WeaponSpec & Record<string, any>;
    rescue: any;
    roadblock: any;
    dismount: any;
    jump: any;
    station: any;
    returnHome: any;
    px0: number | undefined;
    py0: number | undefined;
    pa0: number | undefined;
    [key: string]: any;
}

/** One person on foot. Mirrors `FIELDS` in `src/ecs/peds.js`. */
export interface Ped {
    eid: number;
    x: number;
    y: number;
    /** 0 on the ground plane; the deck height while on stacked level 1+. */
    z: number;
    level: number;
    angle: number;
    speed: number;
    role: string;
    color: string;
    hair: string;
    skin: string;
    hp: number;
    hurtCd: number;
    knockdownT: number;
    traitSeed: number;
    temper: number;
    drowned: boolean;
    panicTimer: number;
    wpT: number;
    waypointIdx: number;
    leaderIdx: number;
    retreat: boolean;
    shootTimer: number;
    burst: number;
    provoked: boolean;
    closeSeen: boolean;
    freezeT: number;
    arrestT: number;
    pullT: number;
    kbx: number;
    kby: number;
    turf: number;
    hostileTimer: number;
    /** Set while a shop crew ped is owned by `updateInteriors` instead of the street AI. */
    store: any;
    /** The cruiser a cop is riding in, if any. */
    cruiser: Car | null;
    [key: string]: any;
}

/** The player's write-through ECS view (see `src/ecs/player.js`). */
export interface Player {
    eid: number;
    x: number;
    y: number;
    /** 0 on the ground plane; the deck height while on stacked level 1+. */
    z: number;
    level: number;
    vx: number;
    vy: number;
    angle: number;
    hp: number;
    maxHp: number;
    hpSeen: number;
    armor: number;
    breath: number;
    carHitT: number;
    swimming: boolean;
    weaponIdx: number;
    jailCards: number;
    fireTimer: number;
    walkCycle: number;
    score: number;
    cash: number;
    comboTimer: number;
    multiplier: number;
    wanted: number;
    unseenTimer: number;
    probation: number;
    probationWanted: number;
    deadTimer: number;
    deadReason: string;
    currentDistrict: number;
    exitGrace: number;
    /** The vehicle currently being driven, or null on foot. */
    inCar: Car | null;
    lastVehicle: Car | null;
    lastDrivenCar: Car | null;
    lowReady: boolean;
    lastFireAt: number;
    ammo: ArrayLike<number>;
    px0: number | undefined;
    py0: number | undefined;
    pa0: number | undefined;
    [key: string]: any;
}

/** An enterable shop / landmark interior (see `src/interiors.js`). */
export interface Interior {
    index: number;
    kind: string;
    rect: { x0: number; y0: number; x1: number; y1: number };
    tiles: Array<{ tx: number; ty: number }>;
    shop: any;
    [key: string]: any;
}

/** A purchasable safehouse with garage slots, couch/bed rest and an interior shell. */
export interface Safehouse {
    id: string;
    district: number;
    rect: { x0: number; y0: number; x1: number; y1: number };
    area: number;
    slots: number;
    price: number;
    furniture: any[];
    /** One solid, non-enterable parking bay per garage slot (local along/depth frame), with the owner's inside access point. */
    bays: { slot: number; a0: number; a1: number; d0: number; d1: number; access: { a: number; d: number } }[];
    /** The single solid rect covering every bay and its partitions. */
    garageBox: { a0: number; a1: number; d0: number; d1: number };
    [key: string]: any;
}

/** One stored vehicle in a safehouse garage. */
export interface GarageRecord {
    safehouse: string;
    slot: number;
    carId: number;
    typeKey: string;
    storedAt: number;
    [key: string]: any;
}

/** A physical cash wad / dropped weapon on the ground (see `src/loot.js`). */
export interface Pickup {
    kind: string;
    x: number;
    y: number;
    amount?: number;
    color?: string;
    seed?: number;
    /** Present only on timed drops (cash burns down, enemy weapons blink out). */
    ttl?: number;
    timer: number;
    hintT?: number;
    /** Stacked floor it lies on (absent = the ground plane): only collectible from that floor. */
    level?: number;
    [key: string]: any;
}

/** One weapon / vehicle archetype spec (see `WEAPONS` and `CAR_TYPES` in `src/config.js`). */
export interface WeaponSpec {
    name?: string;
    damage?: number;
    rate?: number;
    spread?: number;
    pellets?: number;
    speed?: number;
    range?: number;
    value?: number;
    w?: number;
    l?: number;
    mass?: number;
    isPolice?: boolean;
    isEmergency?: boolean;
    isTank?: boolean;
    turret?: boolean;
    [key: string]: any;
}

/** A burning ground patch (max 24, 6 s TTL — see `src/fire.js`). */
export interface FirePool {
    x: number;
    y: number;
    r: number;
    /** Named `burnT` on purpose: `emergency.fireAI` extinguishes anything with this field. */
    burnT: number;
    fromPlayer: boolean;
    dmgT: number;
    emberT: number;
    seq: number;
    kind: string;
}

/** A parking lot with slots and its own walk handoffs (see `src/sim/parking.js`). */
export interface ParkingLot {
    id: string;
    rect: { x0: number; y0: number; x1: number; y1: number };
    slots: any[];
    tiles: Array<{ tx: number; ty: number }>;
    [key: string]: any;
}

/** One traffic-signal head at a junction (see `src/world/signals.js`). */
export interface SignalRecord {
    tx: number;
    ty: number;
    dir: number;
    axis: number;
    phase: number;
    down: boolean;
    [key: string]: any;
}
