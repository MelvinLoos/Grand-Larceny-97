import { audio } from './sim/audio.js';
import { hasLineOfSight, pickRoadSpawnNear, tileAtWorld } from './city.js';
import { MAP_SIZE, TILE, T_ROAD_H, T_ROAD_V, T_ROAD_X, T_PAVEMENT, WANTED_TIERS, isLaw } from './config.js';
import { addCar, createCar } from './entities.js';
import { setWantedCooling, showPager, updateHUD } from './feedback.js';
import { cars, heat, mission, peds, player, roadblocks } from './state.js';
import { simClock } from './sim/clock.js';
import { boroughAtPoint, modsAt } from './sim/consequences/world.js';
import { simRand } from './sim/rng.js';
import { weather } from './sim/weather.js';
import { worldClock } from './sim/worldclock.js';
import { getLamps } from './world/lamps.js';
import { beginReturnHome, nearestStation, unlinkRig, wakeRig } from './sim/fleet.js';

// --- CRIME TABLE ---
// minor: only counts if a cop can see it (or a civilian rings 911, p911 chance, never in back-alleys)
// db: debounce seconds per category so one collision cannot stack heat every frame
const CRIMES = {
    bump: { amt: 0.12, db: 1.5, minor: true, p911: 0.25 },
    prop: { amt: 0.1, db: 2, minor: true, p911: 0.25 },
    shots: { amt: 0.15, db: 3, minor: true, p911: 0 },
    jack: { amt: 0.45, db: 0.5, minor: true, p911: 0.25 },
    assault: { amt: 0.35, db: 0.6, minor: true, p911: 0.25 },
    wreck: { amt: 0.7, db: 0.5, minor: true, p911: 0.5 },
    copBump: { amt: 0.35, db: 2 },
    copJack: { amt: 1.2, db: 1 },
    copKill: { amt: 1.1, db: 0, slaughter: true },
    copWreck: { amt: 1.5, db: 0, slaughter: true },
    robbery: { amt: 1.2, db: 0 }, // corner/liquor/jeweler stick-up (+1.2 stars); opts.amount overrides for a gun-shop hit
    heist: { amt: 1.8, db: 0 }, // high-end jeweler: +1.8 stars
    vandalism: { amt: 0.6, db: 0.5 }, // smashing the Galleria's atrium glass with a car (+0.6 stars)
    scripted: { amt: 0, db: 0 }
};

const WITNESS_RANGE = 520;
const SIGHT_RANGE = 600;

// --- NIGHT VISIBILITY (PR 14) ---
// Cops and bystanders see as far as the light reaches. A lit avenue or a car with its headlamps on is fully visible;
// a shot-out lamp pocket or a car with its lights cut in an unlit alley shrinks police sight to the 200-260 px band.
export const VIS_MIN = 0.42; // range multiplier at illum 0 (600 px -> 252 px)
export const RAIN_VIS_LOSS = 0.18; // downpour visibility loss at rain01 1
export const STEALTH_ILLUM = 0.35; // below this at night the cops lost you: unseenTimer runs faster
export const STEALTH_MULT = 1.6;
export const LAMP_REACH = 200; // px of a streetlight's pool
export const LAMP_GAIN = 0.55; // one lamp at point-blank adds this much
export const DARK_POCKET = 0.02; // a fully shot-out / unlit alley at night
export const HEADLIGHTS_FLOOR = 0.85; // your own beam / siren lights you up
export const CAR_LIGHT_REACH = 240; // self-light only applies within this distance of the car

// Night-time illumination at (x, y), 0..1. Zero allocation: a constant 5x5 window read straight out of the lamps'
// dense Int32Array tile map (a 3x3 window misses lamps 145-200 px away from a tile-edge player).
export function illuminationAt(x, y) {
    const day = worldClock.day01;
    if (day >= 0.98 || worldClock.glow01 <= 0.1) return day; // broad daylight: no sweep at all
    const l = getLamps();
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    let light = 0;
    for (let oy = -2; oy <= 2; oy++) {
        const row = ty + oy;
        if (row < 0 || row >= MAP_SIZE) continue;
        const base = row * MAP_SIZE;
        for (let ox = -2; ox <= 2; ox++) {
            const col = tx + ox;
            if (col < 0 || col >= MAP_SIZE) continue;
            const i = l.byTileArr[base + col];
            if (i < 0 || l.broken[i]) continue;
            const dx = l.x[i] - x;
            const dy = l.y[i] - y;
            const d2 = dx * dx + dy * dy;
            if (d2 < LAMP_REACH * LAMP_REACH) light += LAMP_GAIN * (1 - Math.sqrt(d2) / LAMP_REACH);
        }
    }
    // unbroken streetlamps hold the light up even with the headlamps off: only darkness lets the cut pay off
    let illum = Math.max(day < 0.1 ? DARK_POCKET : day, light > 1 ? 1 : light);
    const car = player.inCar;
    if (car) {
        const dx = car.x - x;
        const dy = car.y - y;
        // self-light belongs to the car's own pool: a crime across the street is judged where it happened
        if (dx * dx + dy * dy <= CAR_LIGHT_REACH * CAR_LIGHT_REACH) {
            if (car.sirenOn || car.lightsOnly || (car.driver && !car.headlightsOff))
                illum = Math.max(illum, HEADLIGHTS_FLOOR);
        }
    }
    return illum;
}

// Range multiplier for police sight / witness calls at a given illumination
export const visibilityAt = (illum) => (VIS_MIN + (1 - VIS_MIN) * illum) * (1 - RAIN_VIS_LOSS * weather.rain01);

// Chance a civilian bystander rings 911 for a minor crime. Thunder masks the noise entirely; heavy rain and the
// small hours leave the avenues empty (55% of the usual chance).
export function p911Chance(def) {
    if (weather.thunderCoverT > 0) return 0;
    const h = worldClock.tod();
    return weather.rain01 > 0.5 || (h >= 0 && h < 5) ? def.p911 * 0.55 : def.p911;
}

// Mission heat curve: early missions ease the player in
export function missionCurve() {
    if (!mission.active) return { mult: 1, cap: 4 };
    const n = mission.completedCount;
    if (n === 0) return { mult: 0.5, cap: 2 };
    if (n === 1) return { mult: 0.75, cap: 3 };
    return { mult: Math.min(1.25, 1 + 0.08 * (n - 2)), cap: 4 };
}

// Is any living cop / cruiser (with a driver) within `range` of (x, y) with a clear line?
function lawNear(x, y, range) {
    for (const p of peds) {
        if (p.hp <= 0 || !isLaw(p)) continue;
        if (Math.hypot(p.x - x, p.y - y) < range && hasLineOfSight(p.x, p.y, x, y)) return true;
    }
    for (const c of cars) {
        if (c.hp <= 0 || !c.spec.isPolice || !c.driver || c === player.inCar) continue;
        if (Math.hypot(c.x - x, c.y - y) < range && hasLineOfSight(c.x, c.y, x, y)) return true;
    }
    return false;
}

// Fresh (not the 4 Hz cached heat.seen) check: would any cop see this point right now, at the current light / rain?
export function lawSeesPoint(x, y) {
    return lawNear(x, y, SIGHT_RANGE * visibilityAt(illuminationAt(x, y)));
}

function onAvenue(x, y) {
    const t = tileAtWorld(x, y);
    return t === T_ROAD_H || t === T_ROAD_V || t === T_ROAD_X || t === T_PAVEMENT;
}

// A bribed dispatcher (favor: bribe_dispatch) adds no heat for a while, in its borough or everywhere
const frozen = () =>
    !!heat.freeze &&
    simClock.now < heat.freeze.until &&
    (heat.freeze.borough === 'all' || heat.freeze.borough === boroughAtPoint(player.x, player.y));

// --- WANTED SYSTEM ---
// cat: key of CRIMES; opts: { x, y } where it happened, { amount } for scripted mission heat
export function addCrime(cat, opts = {}) {
    const def = CRIMES[cat];
    if (!def || player.deadTimer > 0) return;
    if (heat.cooldowns[cat] > 0) return;
    heat.cooldowns[cat] = def.db;

    const x = opts.x ?? player.x;
    const y = opts.y ?? player.y;
    if (def.minor) {
        // seen / heard from as far as the light and the rain allow, judged where the crime happened
        const vis = visibilityAt(illuminationAt(x, y));
        if (!lawNear(x, y, WITNESS_RANGE * vis) && !(onAvenue(x, y) && simRand() < p911Chance(def))) return;
    }

    const mods = modsAt(x, y);
    if (def.minor && mods.crimeDelaySec > 0) {
        // A slow dispatcher (world.json borough rule): the street crime registers, but the heat arrives late
        heat.deferred.push({ cat, x, y, amount: opts.amount, at: simClock.now + mods.crimeDelaySec });
        return;
    }
    commitCrime(def, opts.amount, mods);
}

function commitCrime(def, optAmount, mods) {
    if (player.deadTimer > 0 || frozen()) return;
    const curve = missionCurve();
    let amount = optAmount != null ? optAmount : def.amt * curve.mult;

    if (player.probation > 0) {
        // Crime during probation: the cops get their heat back, plus this crime
        amount += player.probationWanted;
        player.probation = 0;
        player.probationWanted = 0;
        player.wanted = 0;
    }
    let ceil = def.slaughter ? 4 : Math.min(4, curve.cap + 0.99);
    // A precinct under sabotage only ever notices so much street crime
    if (def.minor && mods.maxMinorStars != null) ceil = Math.min(ceil, mods.maxMinorStars + 0.99);
    player.wanted = Math.max(player.wanted, Math.min(ceil, player.wanted + amount));
    player.unseenTimer = 0;
    audio.dispatch();
    updateHUD();
}

// Slow heat that is not a crime event (an APB sighting, a curfew breach): no debounce, no sound per call, capped at `ceil`.
export function trickleHeat(amount, ceil = 4) {
    if (player.deadTimer > 0 || amount <= 0 || frozen()) return;
    const before = Math.floor(player.wanted);
    if (player.probation > 0) {
        amount += player.probationWanted;
        player.probation = 0;
        player.probationWanted = 0;
        player.wanted = 0;
    }
    player.wanted = Math.max(player.wanted, Math.min(ceil, player.wanted + amount));
    player.unseenTimer = 0;
    if (Math.floor(player.wanted) !== before) audio.dispatch();
    updateHUD();
}

// Mission clear / busted / wasted: heat goes to zero, every pursuer stands down, roadblocks dissolve
export function releasePursuer(c) {
    c.pursuit = false;
    // A station-owned cruiser stands down by driving home; a lost/stolen/wrecked one frees its motor-pool bay instead.
    if (c.station) {
        if (c === player.inCar || c.hp <= 0 || c.sunk || c.sink > 0 || c.stranded) {
            if (c.aiMode === 'police') c.aiMode = 'traffic';
            unlinkRig(c.station, c);
        } else if (!beginReturnHome(c)) c.aiMode = 'traffic';
        c.dismount = null; // a half-finished unload is abandoned with the chase
        c.pinT = 0;
        return;
    }
    if (c.aiMode === 'police') c.aiMode = 'traffic';
    if (player.inCar !== c) {
        c.sirenOn = false;
        c.headlightsOff = false; // back on AI duty with the lamps on
    }
    c.dismount = null; // a half-finished unload is abandoned with the chase
    c.pinT = 0;
    if (!c.stranded) c.handbrake = false;
}

export function clearHeat() {
    heat.deferred.length = 0;
    player.wanted = 0;
    player.probation = 0;
    player.probationWanted = 0;
    player.unseenTimer = 0;
    heat.cooling = false;
    heat.dispatchCd = 0;
    heat.fillTimer = 0;
    standDownPursuit();
    setWantedCooling(false);
    updateHUD();
}

// Scripted heat: exactly `stars` (0..4) wanted stars. 0 is a clean clear (same as a mission clear); anything else drops
// probation and starts the unseen-cooling clock from zero, so the level holds until it decays normally.
export function setWanted(stars) {
    const n = Math.max(0, Math.min(4, Math.floor(Number(stars) || 0)));
    if (n === 0) {
        clearHeat();
        return;
    }
    player.wanted = n;
    player.probation = 0;
    player.probationWanted = 0;
    player.unseenTimer = 0;
    audio.dispatch();
    updateHUD();
}

// Every pursuer stands down and roadblocks dissolve, WITHOUT touching player.wanted: a safehouse rest calls off the
// current chase but keeps whatever stars are left (the dispatcher refills to the new, lower tier after its cooldown).
export function standDownPursuit() {
    for (const c of cars) {
        if (c.pursuit) releasePursuer(c);
        if (c.roadblock) {
            c.roadblock = null;
            c.lightsOnly = false;
            c.sirenOn = false;
        }
    }
    for (const rb of roadblocks) rb.expire = true;
    for (const p of peds) delete p.cover;
}

// --- DISPATCH: pursuit caps, replacements, unit mix ---
let roleFlip = false;
export function startPursuit(c) {
    c.pursuit = true;
    c.aiMode = 'police';
    c.sirenOn = true;
    c.headlightsOff = false; // an AI driver never runs dark
    roleFlip = !roleFlip;
    c.pursuitRole = roleFlip ? 'cutoff' : 'chase';
}

function pickUnit(level, units) {
    if (level >= 4) {
        if (!units.some((c) => c.spec.isSwat)) return 'swat_van';
        if (!units.some((c) => c.spec.isFed)) return 'fbi_car';
    }
    return 'police';
}

function fillSlot(level, units) {
    const type = pickUnit(level, units);
    if (type === 'police') {
        // Prefer pulling in a cruiser already patrolling nearby over conjuring a new one
        for (const c of cars) {
            if (c.typeKey !== 'police' || c.pursuit || c.roadblock || !c.driver || c.hp <= 0) continue;
            if (c.aiMode !== 'traffic' || c.sink > 0) continue;
            if (Math.hypot(c.x - player.x, c.y - player.y) < 900 && hasLineOfSight(c.x, c.y, player.x, player.y)) {
                startPursuit(c);
                return true;
            }
        }
        // Live station rollout: otherwise wake the nearest precinct's parked motor-pool cruiser (its gate opens as
        // it reaches the arm, see sim/fleet.js).
        const st = nearestStation('precinct', player.x, player.y, 2600);
        if (st) {
            const c = wakeRig(st);
            c.crewCount = 2;
            startPursuit(c);
            return true;
        }
    }
    const spot = pickRoadSpawnNear(player.x, player.y, 580, 920);
    if (!spot) return false;
    const c = createCar(type, spot.x, spot.y, spot.angle, 'police');
    startPursuit(c);
    addCar(c);
    return true;
}

function updatePursuit(dt, level) {
    const tier = WANTED_TIERS[level];
    const units = [];
    for (const c of cars) {
        if (!c.pursuit) continue;
        const lost =
            level === 0 ||
            c.hp <= 0 ||
            c.sink > 0 ||
            c.sunk ||
            c.aiMode === 'player' ||
            !c.driver ||
            Math.hypot(c.x - player.x, c.y - player.y) > 1700;
        if (lost) {
            releasePursuer(c);
            if (level > 0)
                heat.dispatchCd = Math.max(
                    heat.dispatchCd,
                    tier.replace * modsAt(player.x, player.y).policeSpawnDelayMul
                );
        } else units.push(c);
    }
    if (level === 0) return;
    // Wanted level dropped: stand down the farthest surplus units
    if (units.length > tier.cap) {
        units.sort((a, b) => Math.hypot(b.x - player.x, b.y - player.y) - Math.hypot(a.x - player.x, a.y - player.y));
        while (units.length > tier.cap) releasePursuer(units.shift());
    }
    heat.fillTimer = Math.max(0, heat.fillTimer - dt);
    if (units.length < tier.cap && heat.dispatchCd <= 0 && heat.fillTimer <= 0) {
        if (fillSlot(level, units)) heat.fillTimer = 3 * modsAt(player.x, player.y).policeSpawnDelayMul;
    }
}

// Room for another beat cop on foot near the player at this level?
export function footCopRoom(level) {
    const max = WANTED_TIERS[level].foot;
    if (!max) return false;
    let n = 0;
    for (const p of peds) {
        if (p.hp > 0 && isLaw(p) && !p.cover && Math.hypot(p.x - player.x, p.y - player.y) < 900) n++;
    }
    return n < max;
}

function onLevelChange(level) {
    const prev = heat.lastLevel;
    heat.lastLevel = level;
    if (level > prev) {
        const delayMul = modsAt(player.x, player.y).policeSpawnDelayMul; // a sabotaged dispatch is slow to answer
        heat.fillTimer = Math.max(heat.fillTimer, 2.5 * delayMul);
        heat.dispatchCd = Math.min(heat.dispatchCd, 3 * delayMul);
        if (level >= 3 && prev < 3) {
            audio.scanner(false);
            showPager('NBPD DISPATCH: SET UP ROADBLOCKS ON THE BRIDGES AND AVENUES!');
        }
        if (level >= 4 && prev < 4) {
            audio.scanner(true);
            showPager('NBPD DISPATCH: ALL UNITS - SEND IN SWAT! FEDS ARE ROLLING!');
        }
    }
    updateHUD();
}

// Every frame: debounce clocks, line-of-sight cooldown (levels 1-2), dispatch
export function updateHeat(dt) {
    for (const k in heat.cooldowns) if (heat.cooldowns[k] > 0) heat.cooldowns[k] -= dt;
    heat.dispatchCd = Math.max(0, heat.dispatchCd - dt);
    heat.roadblockCd = Math.max(0, heat.roadblockCd - dt);
    for (let i = heat.deferred.length - 1; i >= 0; i--) {
        const d = heat.deferred[i];
        if (simClock.now < d.at) continue;
        heat.deferred.splice(i, 1);
        commitCrime(CRIMES[d.cat], d.amount, modsAt(d.x, d.y));
    }

    const level = Math.floor(player.wanted);
    if (level !== heat.lastLevel) onLevelChange(level);

    // Does any cop see the player? (4 Hz, range scaled by the light around them and the rain)
    heat.losTimer -= dt;
    if (heat.losTimer <= 0) {
        heat.losTimer = 0.25;
        heat.illum = illuminationAt(player.x, player.y);
        heat.vis = visibilityAt(heat.illum);
        heat.seen = player.wanted > 0 && lawNear(player.x, player.y, SIGHT_RANGE * heat.vis);
    }
    if (heat.seen || player.wanted <= 0 || player.wanted >= 3) player.unseenTimer = 0;
    else {
        // ducking into the dark with the lights cut loses them 60% faster
        const stealth = worldClock.glow01 > 0.1 && heat.illum < STEALTH_ILLUM;
        player.unseenTimer += dt * (stealth ? STEALTH_MULT : 1);
    }

    // Natural cooldown: lose a star by staying out of sight (levels 3-4 need Spray-B-Gone or a bribe)
    const small = player.wanted < 1;
    const cooling =
        player.probation <= 0 && player.wanted > 0 && player.wanted < 3 && player.unseenTimer > (small ? 2 : 8);
    if (cooling) {
        const rate = small ? 0.12 : player.wanted >= 2 ? 0.1 : 1 / 6;
        player.wanted = Math.max(0, player.wanted - rate * dt);
        if (Math.floor(player.wanted) !== level) onLevelChange(Math.floor(player.wanted));
    }
    const show = cooling && !small;
    if (show !== heat.cooling) {
        heat.cooling = show;
        setWantedCooling(show);
    }

    updatePursuit(dt, Math.floor(player.wanted));
}
