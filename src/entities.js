import { LANDMARKS, angleToRoadDir, isSidewalkAt, isSolidAt, pickRoadSpawnAnywhere } from './city.js';
import { CAR_TYPES, MAP_SIZE, START_AMMO, SWIM_TIME, TILE, pickStation } from './config.js';
import { footZoomTarget } from './camera-zoom.js';
import { DISTRICTS, getDistrictAt, pickWeighted } from './districts.js';
import { surfaceAt } from './river.js';
import { PUNK_HAIR, ROLE_COLORS, pedLook, SHIRT_COLORS, VEHICLE_PALETTE } from './palette.js';
import { showPager, updateHUD } from './feedback.js';
import { resetMissions } from './sim/missions/runner.js';
import { resetStory } from './sim/missions/story.js';
import {
    camera,
    cars,
    emergency,
    firePools,
    floatingTexts,
    impact,
    particles,
    peds,
    pickups,
    player,
    view
} from './state.js';
import { clearBullets } from './ecs/world.js';
import { allocCar, freeCar } from './ecs/cars.js';
import { freePed, newPed } from './ecs/peds.js';
import { hash01 } from './loot.js';
import { addDecalMark, clearDecals } from './world/decals.js';
import { simRand } from './sim/rng.js';
import { getState as simRandState, setState as setSimRandState } from './sim/rng.js';
import { clearTimers } from './sim/timers.js';
import { clearTiers } from './sim/tiers.js';
import { initCitizens } from './sim/citizens.js';
import { resetInteriorRuntime } from './interiors.js';
import { inSafehouseAt, resetSafehouseRuntime, safehouseAt, safehouseExitPoint } from './safehouses.js';
import { buildFleet, linkStationCars } from './sim/fleet.js';
import { weather } from './sim/weather.js';
import { worldClock } from './sim/worldclock.js';
import { resetBarge } from './sim/barge.js';
import { resetSpray } from './sim/spray.js';
import { resetTrophy } from './sim/trophy.js';
import { GARAGES } from './world/garages.js';

export function addDecal(type, x, y, angle = 0, size = 10, color = 'rgba(0,0,0,0.45)') {
    addDecalMark(type, x, y, angle, size, color);
}

// --- SPAWNING VEHICLES, PEDESTRIANS, PICKUPS ---
let nextCarId = 1;

// The only way a car enters the world: a car object is never inserted twice
export function addCar(c) {
    if (!cars.includes(c)) cars.push(c);
    return c;
}

// Foot crew a cruiser carries: they climb out when it is pinned or the player is on foot nearby
const CREW = { police: () => 1 + Math.floor(simRand() * 2), fbi_car: () => 2, swat_van: () => 3 };

export function createCar(typeKey, x, y, angle = 0, aiMode = 'traffic') {
    return initCar(allocCar(typeKey), typeKey, x, y, angle, aiMode);
}

// A restocked civic rig: full initCar fields and a unique id, but the simRand stream is restored so a mid-game
// refill never shifts the gameplay RNG (and therefore never perturbs an in-flight golden/soak run).
export function createStationRig(typeKey, x, y, angle) {
    const rngState = simRandState();
    const c = createCar(typeKey, x, y, angle, 'parked');
    setSimRandState(rngState);
    addCar(c);
    return c;
}

// (Re)initialises a car entity in place. Used for new cars and to recycle far-away traffic into a fresh model
// without allocating. Every field the legacy createCar literal set is reset; fields it never set (bomb, scrape,
// crash timer, slip...) are left alone, as the old Object.assign recycling did. RNG draws keep the old order.
export function initCar(c, typeKey, x, y, angle = 0, aiMode = 'traffic') {
    const spec = CAR_TYPES[typeKey];
    c.typeKey = typeKey;
    // Grey-mask civilians get a district paint (paletteID indexes VEHICLE_PALETTE); liveried cars keep their own
    let paletteID = null;
    let color;
    if (spec.tint && !spec.ownPalette) {
        const pal = DISTRICTS[getDistrictAt(x, y)].carPalette;
        paletteID = pal[Math.floor(simRand() * pal.length)];
        color = VEHICLE_PALETTE[paletteID];
    } else color = spec.colors[Math.floor(simRand() * spec.colors.length)];
    const initDir = angleToRoadDir(angle);
    const surf = surfaceAt(x, y);
    c.id = nextCarId++; // unique identity, survives traffic recycling
    c.x = x;
    c.y = y;
    c.vx = 0;
    c.vy = 0;
    c.speed = 0;
    c.angle = angle;
    c.z = surf.z; // height above the ground plane (bridge decks and ramps lift it)
    c.level = surf.level; // stacked floor: 0 here (spawns use the ground plane), re-set on traffic recycling
    c.vz = 0;
    c.spin = 0; // airborne yaw rate
    c.airborne = false;
    c.onBridge = surf.deck && !surf.barge;
    c.onRamp = surf.ramp;
    c.onBarge = surf.barge;
    c.rampBascule = false;
    c.sink = 0; // 0 -> 1 while going down in the river
    c.sunk = false;
    c.jump = null;
    c.color = color;
    c.paletteID = paletteID;
    c.turretAngle = angle; // tank only: where the cannon points, independent of the hull
    c.targetAngle = angle;
    c.doorT = 0; // seconds left on the door-flap animation
    c.hp = spec.hp;
    c.maxHp = spec.hp;
    c.aiMode = aiMode; // 'traffic', 'parked', 'police', 'player', 'target', 'rescue'
    c.sirenOn = (!!spec.isPolice && aiMode === 'police') || aiMode === 'rescue';
    c.driver = aiMode !== 'parked';
    c.headlightsOff = false; // an AI driver (or a fresh parked car) always has its headlamps on
    c.burnTimer = 0;
    c.turnCooldown = 0;
    c.roadDir = initDir;
    c.nextRoadDir = initDir;
    c.intersectKey = -1;
    c.cruiseSpeed = Math.min(245, spec.maxSpeed * (0.44 + simRand() * 0.08));
    c.honkCooldown = 0;
    c.stuckTimer = 0;
    c.reverseTimer = 0;
    // PR 22 traffic quality-of-life state (cold plain properties; no RNG draws)
    c.stuckT = 0;
    c.towing = null; // tow hook (sim/tow.js): a recycled car never keeps a partner
    c.towedBy = null;
    c.legalHold = false;
    c.curbShift = 0;
    c.sirenHoldT = 0;
    c.unstickT = 0;
    c.unstickSteer = 1;
    c.bypassT = 0;
    c.bypassDir = 1;
    c.creepT = 0;
    c.creepDir = 1;
    c.parkT = 0;
    c.brakeLights = false;
    c.parkTarget = null;
    c.parkCooldown = 0;
    c.parkLotId = null;
    c.parkStall = -1;
    c.unpark = null;
    c.wantRecycle = false;
    c.plannedJunctionKey = -1;
    c.plannedTurnDir = -1;
    c.yieldGapMul = 1;
    c.crewCount = CREW[typeKey]?.() ?? 0; // officers still aboard; 0 once they are out on foot
    c.dismount = null; // { state: 'backoff' | 'park', t } while a cruiser unloads
    c.pinT = 0; // seconds spent wedged against the player's stopped car
    c.stranded = false; // crew out on foot, cruiser parked with lights flashing
    c.pursuit = false; // actively hunting the player (capped per wanted level, see heat.js)
    c.pursuitRole = 'chase'; // level 2 box-in: 'chase' hugs the rear quarter, 'cutoff' leads the target
    c.deployed = false; // SWAT / FBI crew already out of the vehicle
    c.deployT = 0;
    c.poppedTires = 0; // bitmask 0..15 of blown tires (see lawforce.js)
    c.burnT = 0; // seconds of wreck fire left (fire trucks douse it)
    c.medkitUsed = false;
    c.lightsOnly = false; // roadblock cruiser: strobing but silent
    c.roadblock = null;
    c.rescue = null; // ambulance / fire-truck job (see emergency.js)
    c.radioStation = pickStation(spec); // sticks with the car: jack it and you hear what they were playing
    return c;
}

// Traffic mix follows the district the car spawns in
export function pickCarType(districtIdx) {
    return pickWeighted(DISTRICTS[districtIdx].traffic);
}

export function populateWorld() {
    for (const c of cars) freeCar(c);
    cars.length = 0;
    for (const p of peds) freePed(p);
    peds.length = 0;
    clearBullets();
    particles.clear();
    pickups.length = 0;
    clearDecals();
    floatingTexts.clear();
    clearTimers();
    clearTiers();
    weather.reset(); // fresh fronts, seeded from the run's RNG state without drawing from it
    worldClock.reset(); // back to 16:30, no leftover time skip from the last run
    resetBarge(); // the barge back at the north quay, every bridge down, every arm home
    resetSpray();
    // Fresh dispatch bookkeeping: no ambulance cooldown (or claimed body) may survive a restart
    emergency.casualties.length = 0;
    emergency.ambulanceCd = 0;
    emergency.fireCd = 0;
    emergency.singleCd = 0;
    emergency.medics.length = 0;
    emergency.fires.length = 0;
    emergency.scanT = 0;
    firePools.length = 0; // no street blaze survives a restart
    impact.nudges = impact.knockdowns = impact.plows = impact.nearMisses = 0;
    initCitizens(1500);
    resetSafehouseRuntime(); // PR 23: nothing owned, garages empty (no simRand draws)
    resetTrophy(); // the Unicorn is unfound and unstashed again
    resetInteriorRuntime(); // shops back to 'open', glass unbroken, roster staffed (no simRand draws)
    resetStory(); // no flags / completed missions / seen dialogue on a fresh run
    resetMissions(); // no active stage, no mission cars, no dialogue

    // Spawn Player on Central Park's north plaza
    player.x = LANDMARKS.playerSpawn.x;
    player.y = LANDMARKS.playerSpawn.y;
    player.level = 0;
    player.z = 0;
    player.vx = 0;
    player.vy = 0;
    player.hp = 100;
    player.hpSeen = 100;
    player.armor = 50;
    player.wanted = 0;
    // A fresh game starts broke and scoreless: go out and physically earn the first dollar.
    player.score = 0;
    player.cash = 0;
    player.multiplier = 1;
    player.comboTimer = 0;
    player.inCar = null;
    player.lastVehicle = null;
    player.lastDrivenCar = null;
    player.jailCards = 0;
    player.deadTimer = 0;
    player.weaponIdx = 1;
    player.ammo = START_AMMO.slice();
    player.currentDistrict = -1;
    player.probation = 0;
    player.probationWanted = 0;
    player.swimming = false;
    player.breath = SWIM_TIME;

    // Parked cars on the Central Park north plaza (off active traffic lanes!)
    for (const pc of LANDMARKS.parkedCars) addCar(createCar(pc.type, pc.x, pc.y, pc.angle, 'parked'));

    // Secret Battle Tank behind the container stacks in the Harbor yard!
    addCar(createCar('tank', LANDMARKS.tank.x, LANDMARKS.tank.y, LANDMARKS.tank.angle, 'parked'));

    // Populate Traffic Cars cleanly aligned inside right-hand lanes, mix by district
    for (let i = 0; i < 70; i++) {
        const spot = pickRoadSpawnAnywhere();
        if (!spot || Math.hypot(spot.x - player.x, spot.y - player.y) < 240) continue;
        addCar(createCar(pickCarType(getDistrictAt(spot.x, spot.y)), spot.x, spot.y, spot.angle, 'traffic'));
    }

    // Spawn Regular Pedestrians
    for (let i = 0; i < 90; i++) {
        spawnRandomPed();
    }

    // Spawn "HALLELUJAH!" Orange Joggers in a synchronized conga line in Central Park!
    const jogStart = LANDMARKS.parkLoop[3];
    for (let j = 0; j < 7; j++) {
        peds.push(
            newPed({
                x: jogStart.x - j * 22,
                y: jogStart.y,
                angle: 0,
                speed: 56,
                color: '#fb923c', // Bright Hallelujah orange!
                role: 'hallelujah',
                ...pedLook('hallelujah'),
                leaderIdx: j === 0 ? -1 : j - 1,
                waypointIdx: 0,
                hp: 20,
                panicTimer: 0,
                shootTimer: 0
            })
        );
    }

    // Weapon, Health, Armor & Bribe Pickups spread over the districts. Landmark pickups may carry their own fixed bob
    // phase (seed) so they cost the gameplay RNG nothing. The seven legacy street pickups used to draw one simRand()
    // each right here; PR 21 reserves exactly that many draws up front (and hands them to the pickups that have no fixed
    // seed), so a seeded run — tests/golden.test.js included — still replays bit-identically however many stashes exist.
    const bob = [];
    for (let i = 0; i < 7; i++) bob.push(simRand() * Math.PI * 2);
    let bi = 0;
    let extra = 0;
    for (const p of LANDMARKS.pickups) {
        const seed = p.seed ?? (bi < bob.length ? bob[bi++] : hash01(9, ++extra, 5) * Math.PI * 2);
        pickups.push({ ...p, timer: 0, hintT: 0, seed });
    }
    // Garage deck pickups (world/garages.js): fixed seeds, no simRand() draw, collected only from their own floor
    for (const g of GARAGES) for (const p of g.pickups) pickups.push({ ...p, timer: 0, hintT: 0 });

    // Civic station rigs (ambulances, cruisers and fire engines). Spawned LAST, and with the RNG state saved and
    // restored around the loop: initCar() draws from simRand, and a deterministic rig must not shift the stream the
    // ambient world (or the golden run) replays from.
    const rngState = simRandState();
    for (const pc of LANDMARKS.lotCars) {
        const c = createCar(pc.type, pc.x, pc.y, pc.angle, 'parked');
        if (pc.hp) c.hp = c.maxHp = pc.hp; // armoured van: 260 hp
        if (pc.color) {
            c.color = pc.color; // fixed livery (no RNG draw)
            c.paletteID = null;
        }
        addCar(c);
    }
    setSimRandState(rngState);
    // Build the six-slot fleet table and attach each station to the rig that just parked in its bay.
    buildFleet();
    linkStationCars();

    // PR 22: district surface-lot cars. Spawned LAST and with the RNG state saved/restored, exactly like station rigs:
    // the parked fleet is deterministic but never shifts the ambient stream (or the golden run).
    const parkRng = simRandState();
    for (const pc of LANDMARKS.parkingCars) {
        const c = createCar(pc.type, pc.x, pc.y, pc.angle, 'parked');
        c.parkCooldown = 30; // seeded lot cars stay put for the opening half-minute
        c.parkLotId = pc.lot;
        c.parkStall = pc.stall;
        addCar(c);
    }
    // Garage deck cars (world/garages.js): one on L1 and one on the roof of each garage, parked and driverless. They
    // are created after every lot car, inside the same saved / restored RNG window, so the ambient stream is untouched.
    for (const g of GARAGES)
        for (const gc of g.cars) {
            const c = createCar(gc.type, gc.x, gc.y, gc.angle, 'parked');
            c.level = gc.level;
            c.z = gc.z;
            c.parkCooldown = 30;
            addCar(c);
        }
    setSimRandState(parkRng);

    camera.x = player.x;
    camera.y = player.y;
    // A fresh run starts at the idle framing, never zoomed out from the drive that just ended.
    camera.zoom = camera.targetZoom = footZoomTarget(view.short, 0, false);
    camera.zoomHold = 0;
    camera.footSpeed = 0;
    camera.footX = player.x;
    camera.footY = player.y;
    camera.prevInCar = false;
    updateHUD();
    showPager('RINGING PAYPHONES HAVE JOBS! PRESS [ENTER] NEAR A CAR TO STEAL IT!');
}

export function spawnRandomPed(role = 'civilian', nearPlayer = false) {
    for (let tries = 0; tries < 20; tries++) {
        let wx, wy;
        if (nearPlayer) {
            const ang = simRand() * Math.PI * 2;
            const dist = 520 + simRand() * 380;
            wx = player.x + Math.cos(ang) * dist;
            wy = player.y + Math.sin(ang) * dist;
        } else {
            wx = (2 + simRand() * (MAP_SIZE - 4)) * TILE;
            wy = (2 + simRand() * (MAP_SIZE - 4)) * TILE;
        }
        if (isSidewalkAt(wx, wy) && !isSolidAt(wx, wy, 8)) {
            const dp = DISTRICTS[getDistrictAt(wx, wy)].peds;
            const shirts = role === 'civilian' && dp.shirts ? dp.shirts : SHIRT_COLORS;
            const ped = newPed({
                x: wx,
                y: wy,
                angle: Math.floor(simRand() * 4) * (Math.PI * 0.5),
                speed: role === 'cop' ? 115 : 46,
                color: role === 'cop' ? '#1d4ed8' : shirts[Math.floor(simRand() * shirts.length)],
                role,
                ...pedLook(role, role === 'civilian' && dp.punk ? PUNK_HAIR : null),
                hp: role === 'cop' ? 60 : role === 'boss' ? 120 : 25,
                panicTimer: 0,
                shootTimer: 0.6
            });
            peds.push(ped);
            return ped;
        }
    }
    return null;
}

// On-foot law enforcement / medic: one factory so every role gets the same stats everywhere
const LAW_HP = { cop: 65, swat: 110, fed: 70, medic: 40 };
export function spawnLawPed(role, x, y, angle = 0, extra = {}) {
    // Sanctuary: law never spawns inside a safehouse; it appears at the door instead.
    if (inSafehouseAt(x, y)) {
        const out = safehouseExitPoint(safehouseAt(x, y));
        x = out.x;
        y = out.y;
    }
    const p = newPed({
        x,
        y,
        angle,
        speed: role === 'swat' ? 125 : role === 'medic' ? 96 : 118,
        color: ROLE_COLORS[role],
        role,
        ...pedLook(role),
        hp: LAW_HP[role],
        panicTimer: 0,
        shootTimer: 0.6 + simRand() * 0.5,
        burst: 0,
        ...extra
    });
    peds.push(p);
    return p;
}
