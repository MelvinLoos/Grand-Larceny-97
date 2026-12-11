import { audio } from './sim/audio.js';
import { noteTrophyBoarded } from './sim/trophy.js';
import { blasts } from './sim/blasts.js';
import { blastLamps } from './world/lamps.js';
import { carHash, pedHash } from './world/spatial.js';
import { hasLineOfSight, isSolidAt, normalizeAngle, walkBlockedAt } from './city.js';
import { surfaceAt } from './river.js';
import { bargeContainerSolid } from './sim/barge.js';
import { resetSwim } from './stunts.js';
import { TILE, WEAPONS, WIDX, GRAVITY, isLaw } from './config.js';
import { addDecal } from './entities.js';
import { addScore, hideRadio, showBigBanner, showRadio, spawnFloatingText, updateHUD } from './feedback.js';
import { buzz } from './feedback.js';
import { impoundableVehicle } from './respawn.js';
import { addCrime, clearHeat } from './heat.js';
import { pedLook } from './palette.js';
import { camera, cars, cutscene, emergency, game, mission, mouse, particles, peds, player } from './state.js';
import { newPed } from './ecs/peds.js';
import { spawnBullet } from './ecs/world.js';
import { addCorpse } from './world/decals.js';
import { simRand } from './sim/rng.js';
import { after } from './sim/timers.js';
import { simClock } from './sim/clock.js';
import { shatterGlassAt } from './world/glass.js';
import { sweepInteriorWall, breachVaultDoorAt, breachBankVaultAt, markShopDirty } from './interiors.js';
import { dropPedCash, dropPedWeapon, hash01, spawnCashBags } from './loot.js';

// --- AIM ASSIST (touch) ---
// True while the player is Wasted/Busted (both set deadTimer) or at 0 HP: every hostile AI must hold fire.
export const playerIsDown = () => player.deadTimer > 0 || player.hp <= 0;

// --- AIM ASSIST (touch) ---
const AIM_RANGE = 380; // px: the assist cone never reaches further than this
// Aim score for `e` seen from (x, y) looking along `facing`, or -1 when out of range / outside the arc.
// Hoisted out of the search so a per-frame aim query allocates nothing.
function aimScore(e, x, y, facing, mul) {
    const dx = e.x - x;
    const dy = e.y - y;
    const dist = Math.hypot(dx, dy);
    if (dist > AIM_RANGE || dist < 1) return -1;
    const da = Math.abs(normalizeAngle(Math.atan2(dy, dx) - facing));
    if (da > 0.7) return -1;
    return dist * (1 + da) * mul;
}
export function findAimTarget(x, y, facing) {
    let best = null;
    let bestScore = Infinity;
    // pedHash returns ascending ped index — the same order the old full scan walked, so ties resolve identically.
    const n = pedHash.sync(peds).query(x, y, AIM_RANGE + 48);
    for (let k = 0; k < n; k++) {
        const p = peds[pedHash.out[k]];
        if (p.hp <= 0) continue;
        const mul = p.role === 'boss' ? 0.5 : isLaw(p) && player.wanted >= 1 ? 0.7 : 1;
        const score = aimScore(p, x, y, facing, mul);
        if (score >= 0 && score < bestScore) {
            bestScore = score;
            best = p;
        }
    }
    const t = mission.targetEntity;
    if (t && t.hp > 0 && !peds.includes(t)) {
        const score = aimScore(t, x, y, facing, 0.5);
        if (score >= 0 && score < bestScore) best = t;
    }
    return best;
}

// --- MIDTOWN TURF GANGS ---
// Gangsters that can see a player gunshot or carjack nearby go hostile for a while
export function alertGangs(x, y) {
    const n = pedHash.sync(peds).query(x, y, 520 + 48);
    for (let k = 0; k < n; k++) {
        const p = peds[pedHash.out[k]];
        if (p.role !== 'gangster' || p.hp <= 0) continue;
        if (Math.hypot(p.x - x, p.y - y) < 520 && hasLineOfSight(p.x, p.y, x, y)) p.hostileTimer = 25;
    }
}

// --- ENTER / EXIT VEHICLE ---
export function toggleEnterExitVehicle() {
    if (player.deadTimer > 0 || player.inCar?.serviceLock || cutscene.lock) return;
    audio.init();

    if (player.inCar) {
        // Exit current vehicle
        const car = player.inCar;
        if (car.airborne) return; // no bailing out mid-jump
        if (car.sink > 0) return bailOutOfSinking(car);
        const sideAngle = car.angle - Math.PI * 0.5;
        const exitX = car.x + Math.cos(sideAngle) * (car.spec.w * 0.9 + 14);
        const exitY = car.y + Math.sin(sideAngle) * (car.spec.w * 0.9 + 14);

        // the driver steps out onto the floor the car stands on (a garage deck keeps its walker up on the deck)
        player.level = car.level;
        player.z = car.level > 0 ? car.z : 0;
        if (!isSolidAt(exitX, exitY, 10, player.level, player.z)) {
            player.x = exitX;
            player.y = exitY;
        } else {
            player.x = car.x;
            player.y = car.y;
        }
        car.aiMode = 'parked';
        car.driver = false;
        car.doorT = 0.5;
        player.inCar = null;
        player.lastDrivenCar = car; // an arrest inside exitGrace still impounds this one
        player.exitGrace = 0.8; // a cop standing at the door needs a moment to react
        audio.door(car);
        hideRadio();
        updateHUD();
        return;
    }

    // Look for closest car within hijack range
    let bestCar = null;
    let bestDist = 72;
    for (const c of cars) {
        if (c.hp <= 0 || c.sink > 0 || c.airborne) continue;
        if (c.level !== player.level) continue; // a car on another floor is not within reach, however close in x / y
        const d = Math.hypot(c.x - player.x, c.y - player.y);
        if (d < bestDist) {
            bestDist = d;
            bestCar = c;
        }
    }

    if (bestCar) {
        // Pull out existing AI driver!
        if (bestCar.driver && bestCar.aiMode !== 'parked') {
            const seat = ejectSeatPoint(bestCar, bestCar.angle - Math.PI * 0.5);
            peds.push(
                newPed({
                    x: seat.x,
                    y: seat.y,
                    angle: seat.angle,
                    speed: 90,
                    color: bestCar.spec.isPolice ? '#1d4ed8' : '#f87171',
                    role: bestCar.spec.isPolice ? 'cop' : 'civilian',
                    ...pedLook(bestCar.spec.isPolice ? 'cop' : 'civilian'),
                    hp: 30,
                    panicTimer: 4,
                    shootTimer: 0.8,
                    level: bestCar.level,
                    z: bestCar.level > 0 ? bestCar.z : 0
                })
            );
            audio.yelp(bestCar.x, bestCar.y);
            addCrime(bestCar.spec.isPolice ? 'copJack' : 'jack', { x: bestCar.x, y: bestCar.y });
            alertGangs(bestCar.x, bestCar.y);
            addScore(150, bestCar.x, bestCar.y - 20, 'JACKED');
        }

        // Hijacking an ambulance: one free +25 HP medkit per vehicle
        if (bestCar.typeKey === 'ambulance' && !bestCar.medkitUsed) {
            bestCar.medkitUsed = true;
            player.hp = Math.min(player.maxHp, player.hp + 25);
            spawnFloatingText('+25 HP MEDKIT', bestCar.x, bestCar.y - 30, '#f87171');
        }
        boardCar(bestCar);
    }
}

// The player takes the wheel of `car` (hijack, or a stored garage car rolling out with them already inside).
export function boardCar(car) {
    // Whatever it was doing (hunting you, blocking the road, rescuing) is over
    car.pursuit = false;
    car.roadblock = null;
    car.lightsOnly = false;
    car.rescue = null;
    car.stranded = false; // a cruiser stolen from its crew stays stolen
    car.crewCount = 0;
    car.aiMode = 'player';
    car.driver = true;
    car.doorT = 0.5;
    car.impounded = false; // an impounded car loses its claim the moment the player takes it
    resetSwim(); // climbing aboard ends any swim: never leave a stale breath bar behind
    player.inCar = car;
    player.lastDrivenCar = car;
    showRadio(car.radioStation);
    audio.door(car);
    noteTrophyBoarded(car); // the first time in the Unicorn is the find
    updateHUD();
}

// Where a driver thrown out of a car lands: the door side, the other door, the tail, then a ring around the hull.
// Never inside a wall — a car stopped hard against a building would otherwise drop the driver into it, where every
// step is blocked and a walker can only turn on the spot (see the pedestrian fallback in update.js).
function ejectSeatPoint(car, sideAng) {
    const reach = car.spec.w / 2 + 17;
    // A car parked on a container roof ejects onto the open deck beside it: never drop the driver inside the box.
    const lz = car.level > 0 ? car.z : 0;
    const ok = (x, y) =>
        !isSolidAt(x, y, 8, car.level, lz) && !surfaceAt(x, y, car.level).water && !bargeContainerSolid(x, y, 12);
    for (const ang of [sideAng, sideAng + Math.PI, car.angle + Math.PI]) {
        const x = car.x + Math.cos(ang) * reach;
        const y = car.y + Math.sin(ang) * reach;
        if (ok(x, y)) return { x, y, angle: ang };
    }
    for (const r of [reach + 16, reach + 34, reach + 60]) {
        for (let k = 0; k < 12; k++) {
            const ang = (k / 12) * Math.PI * 2;
            const x = car.x + Math.cos(ang) * r;
            const y = car.y + Math.sin(ang) * r;
            if (ok(x, y)) return { x, y, angle: ang };
        }
    }
    return { x: car.x, y: car.y, angle: sideAng }; // the hull's own spot is open by definition
}

// Door kicked open in a sinking car: onto the quay if it is within a tile, otherwise into the water
function bailOutOfSinking(car) {
    let best = null;
    let bestD = TILE + 20;
    for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        for (const r of [40, 70, 100, 130]) {
            const x = car.x + Math.cos(ang) * r;
            const y = car.y + Math.sin(ang) * r;
            if (r < bestD && !surfaceAt(x, y).water && !walkBlockedAt(x, y, 11)) {
                best = { x, y };
                bestD = r;
            }
        }
    }
    const sideAngle = car.angle - Math.PI * 0.5;
    player.x = best ? best.x : car.x + Math.cos(sideAngle) * (car.spec.w * 0.9 + 14);
    player.y = best ? best.y : car.y + Math.sin(sideAngle) * (car.spec.w * 0.9 + 14);
    resetSwim();
    player.swimming = !best;
    car.aiMode = 'parked';
    car.driver = false;
    car.doorT = 0.5;
    player.inCar = null;
    player.exitGrace = 0.8;
    audio.door(car);
    hideRadio();
    updateHUD();
}

// --- WEAPONS & EXPLOSIONS ---
// One bullet / pellet from the muzzle, with the interior-shell sweep that keeps a shot from appearing on the far side of
// a 12 px shop wall. Shared by pistol, uzi, shotgun pellets and rockets.
function spawnShot(x, y, finalAng, w, fromPlayer, weaponIdx, pellets, level = 0) {
    // A shot from on top of a barge container roof rides above the steel and must not self-block at the muzzle.
    const elevated = !!surfaceAt(x, y).container;
    const mx = x + Math.cos(finalAng) * 20;
    const my = y + Math.sin(finalAng) * 20;
    // Never spawn the round on the far side of a 12 px shop shell: sweep the shooter->muzzle segment. A wall consumes the
    // shot at the wall face; an intact glass pane shatters instead of letting the round appear outside.
    const blocked = level === 0 && sweepInteriorWall(x, y, mx, my); // shop shells stand on the ground plane
    if (blocked) {
        if (blocked.kind === 'glass') shatterGlassAt(blocked.x, blocked.y);
        else audio.impact(blocked.x, blocked.y, 'wall');
        particles.spawn(
            x + Math.cos(finalAng) * 10,
            y + Math.sin(finalAng) * 10,
            0,
            0,
            w.explosive ? 9 : 5,
            '#fef08a',
            0.07
        );
        return null;
    }
    spawnBullet(
        mx,
        my,
        Math.cos(finalAng) * w.speed,
        Math.sin(finalAng) * w.speed,
        w.damage,
        !!w.explosive,
        fromPlayer,
        w.range / w.speed,
        weaponIdx,
        elevated,
        level ? { level } : null
    );
    particles.spawn(
        x + Math.cos(finalAng) * 22,
        y + Math.sin(finalAng) * 22,
        0,
        0,
        w.explosive ? 12 : pellets > 1 ? 9 : 7,
        '#fef08a',
        0.07
    );
    return true;
}

// Thrown weapons: a 0.75 s ballistic arc that clears waist-high cover. Distance follows the cursor on a desktop, and is
// a fixed 210 px lob along the facing on touch / keyboard-only. Peak height G*T^2/8 = 43.6 px.
const LOB_T = 0.75;
function fireLob(x, y, angle, w, weaponIdx, fromPlayer, level = 0) {
    let aim = angle;
    let dist = 210;
    if (fromPlayer && !game.touchMode && simClock.now - mouse.movedAt < 3) {
        const dx = mouse.worldX - x;
        const dy = mouse.worldY - y;
        const d = Math.hypot(dx, dy);
        if (d > 1) {
            aim = Math.atan2(dy, dx);
            dist = Math.max(70, Math.min(280, d));
        }
    }
    const speed = dist / LOB_T;
    spawnBullet(
        x,
        y,
        Math.cos(aim) * speed,
        Math.sin(aim) * speed,
        w.damage,
        false,
        fromPlayer,
        w.fuse ?? 3,
        weaponIdx,
        false,
        // thrown from a deck: the arc starts at the thrower's floor (z is absolute, the ground plane is 0)
        {
            lob: true,
            z: 2 + (level ? surfaceAt(x, y, level).z : 0),
            vz: 0.5 * GRAVITY * LOB_T,
            fuse: w.fuse ?? 0,
            level
        }
    );
}

// Flamethrower: a short drifting stream of flame packets, spawned 22 px ahead (never inside the player), blocked by the
// same 12 px shop shells bullets respect. Drift is hashed, so the RNG stream is untouched.
let flameSeq = 0;
function fireStream(x, y, angle, w, weaponIdx, fromPlayer, level = 0) {
    const mx = x + Math.cos(angle) * 22;
    const my = y + Math.sin(angle) * 22;
    if (level === 0 && sweepInteriorWall(x, y, mx, my)) {
        audio.impact(mx, my, 'wall');
        return;
    }
    const life = w.range / w.speed;
    const bucket = Math.floor(simClock.now * 60);
    for (let k = 0; k < 3; k++) {
        const n = (++flameSeq * 2654435761) >>> 0;
        const drift = (hash01(n, bucket, k) - 0.5) * 0.21; // up to +/-6 degrees
        const sp = w.speed * (0.86 + hash01(n, bucket + 1, k) * 0.22);
        spawnBullet(
            mx,
            my,
            Math.cos(angle + drift) * sp,
            Math.sin(angle + drift) * sp,
            w.damage,
            false,
            fromPlayer,
            life,
            weaponIdx,
            false,
            { flame: true, level }
        );
        particles.spawn(
            mx,
            my,
            Math.cos(angle + drift) * 90,
            Math.sin(angle + drift) * 90 - 12,
            3,
            k % 2 ? '#ffd400' : '#ff8a2a',
            0.16
        );
    }
}

// level: the stacked floor the shooter stands on; the player's own (or their car's) unless a ped shooter passes theirs
export function fireWeapon(
    x,
    y,
    angle,
    weaponIdx,
    fromPlayer = true,
    level = fromPlayer ? (player.inCar ? player.inCar.level : player.level) : 0
) {
    const w = WEAPONS[weaponIdx];
    audio.shoot(weaponIdx, x, y);
    if (fromPlayer) {
        buzz(w.explosive ? 30 : 10);
        player.lastFireAt = simClock.now; // indoor low-ready clears the instant you fire
    }

    if (weaponIdx === WIDX.fist) {
        // Melee Punch
        const hitX = x + Math.cos(angle) * 28;
        const hitY = y + Math.sin(angle) * 28;
        for (const p of peds) {
            if (p.level === level && Math.hypot(p.x - hitX, p.y - hitY) < 26) {
                damagePed(p, w.damage, fromPlayer);
            }
        }
        if (level === 0) shatterGlassAt(hitX, hitY); // a punch shatters a storefront pane
        return;
    }

    if (w.lob) {
        fireLob(x, y, angle, w, weaponIdx, fromPlayer, level);
        if (fromPlayer) afterPlayerShot(x, y);
        return;
    }

    if (w.stream) {
        fireStream(x, y, angle, w, weaponIdx, fromPlayer, level);
        if (fromPlayer) afterPlayerShot(x, y);
        return;
    }

    if (w.pellets) {
        // Pump shotgun: six pellets across an 18 degree cone. Pure geometry, zero RNG draws.
        const half = (w.spreadDeg * Math.PI) / 360;
        const stepA = (2 * half) / (w.pellets - 1);
        for (let k = 0; k < w.pellets; k++)
            spawnShot(x, y, angle - half + stepA * k, w, fromPlayer, weaponIdx, w.pellets, level);
    } else {
        // The pistol / uzi spread is the ONE gameplay RNG draw in the weapon code — kept bit-identical so the golden
        // seeded run replays exactly.
        const spread = w.key === 'uzi' ? (simRand() - 0.5) * 0.14 : 0.02 * (simRand() - 0.5);
        spawnShot(x, y, angle + spread, w, fromPlayer, weaponIdx, 1, level);
    }

    if (fromPlayer) afterPlayerShot(x, y);
}

// --- SAFE SPATIAL RESULT READS ---
// `carHash` / `pedHash` each own ONE shared `.out` buffer, so a nested query inside a loop would overwrite the
// results being iterated. Chain explosions are deferred through the sim timer queue (`after(...)` inside
// `destroyCar`), so nesting cannot happen today; this snapshot keeps that true if the call graph ever changes.
let scratch = new Int32Array(64);
function snapshotOut(hash, n) {
    if (n > scratch.length) scratch = new Int32Array(Math.max(n, scratch.length * 2));
    for (let k = 0; k < n; k++) scratch[k] = hash.out[k];
    return scratch;
}

// Crime, turf heat and the bystander panic a player gunshot causes (the pre-PR-21 inline block, now shared).
function afterPlayerShot(x, y) {
    addCrime('shots', { x, y });
    alertGangs(x, y); // completes its own query before ours starts
    const n = pedHash.sync(peds).query(x, y, 520 + 48);
    for (let k = 0; k < n; k++) {
        const p = peds[pedHash.out[k]];
        if (isLaw(p) && Math.hypot(p.x - x, p.y - y) < 520) p.provoked = true; // cops return fire once you shoot
        if (Math.hypot(p.x - x, p.y - y) < 340 && p.role === 'civilian') {
            p.panicTimer = 5;
            p.angle = Math.atan2(p.y - y, p.x - x);
        }
    }
}

// level: the stacked floor the blast goes off on. It only hurts bodies on that floor (and cars in the air); storefront
// glass and the bank vault are ground-plane fixtures, so a blast up on a deck leaves them alone.
// `rng`: the random source for the crater and fireball (a cutscene passes a hash01 stream so it never touches the gameplay RNG).
// `fxOnly`: sound, shockwave, glass, crater and flames only: nothing is hurt, no crime, no vault breach (scripted blasts).
export function triggerExplosion(
    x,
    y,
    radius = 125,
    fromPlayer = true,
    dmgMul = 1,
    level = 0,
    rng = simRand,
    fxOnly = false
) {
    audio.explosion(x, y, dmgMul > 1);
    blasts.add(x, y, radius, dmgMul > 1 ? 1.5 : 1); // the renderer's shockwave
    blastLamps(x, y, radius * 1.2);
    if (level === 0) shatterGlassAt(x, y, 2); // a blast blows every storefront pane in reach
    camera.shake = Math.max(camera.shake, 18);
    addDecal('crater', x, y, rng() * 6.28, radius * 0.42, 'rgba(15, 15, 15, 0.72)');

    // PR 19: a blast that lands on the bank vault door, or in the rear alley within 110 px of the vault's rear wall,
    // breaches the vault instantly (blast path -> 3 stars SWAT). Disjoint from the drill's 2-star start, so no 4-star stack.
    const breached = !fxOnly && level === 0 && (breachVaultDoorAt(x, y) || breachBankVaultAt(x, y));
    if (breached) {
        breached.hostile = true;
        breached.alarmT = 3.6;
        audio.vaultOpen(x, y);
        audio.klaxon(x, y);
        addCrime('scripted', { amount: Math.max(1.0, 3.0 - player.wanted), x, y });
        showBigBanner('VAULT BREACHED!', 'GRAB THE PALLETS AND RUN', '#ffd400');
        markShopDirty(breached);
    }

    // Fireball particles
    for (let i = 0; i < 32; i++) {
        const a = rng() * Math.PI * 2;
        const spd = 40 + rng() * 260;
        particles.spawn(
            x,
            y,
            Math.cos(a) * spd,
            Math.sin(a) * spd,
            10 + rng() * 18,
            i % 3 === 0 ? '#fef08a' : i % 2 === 0 ? '#ff8a2a' : '#b8322a',
            0.35 + rng() * 0.45,
            0.8
        );
    }

    if (fxOnly) return;

    // Damage nearby peds. The match list is snapshotted first: `pedHash.out` is a single shared buffer, so a
    // re-entrant query from inside `damagePed` (a future chain reaction, say) must not clobber the loop.
    const nearPeds = pedHash.sync(peds).query(x, y, radius + 48);
    const pedHits = snapshotOut(pedHash, nearPeds);
    for (let k = 0; k < nearPeds; k++) {
        const p = peds[pedHits[k]];
        if (p.level !== level) continue;
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < radius) {
            damagePed(p, (1 - d / radius) * 220 * dmgMul, fromPlayer);
        }
    }

    // Chain-react nearby cars!
    const nearCars = carHash.sync(cars).query(x, y, radius * 1.1 + 48);
    const carHits = snapshotOut(carHash, nearCars);
    for (let k = 0; k < nearCars; k++) {
        const c = cars[carHits[k]];
        if (c.hp <= 0 || (c.level !== level && !c.airborne)) continue;
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < radius * 1.1) {
            damageCar(c, (1 - d / (radius * 1.15)) * 210 * dmgMul);
            if (c.hp <= 0) destroyCar(c, fromPlayer);
        }
    }

    // Damage player if on foot nearby
    if (!player.inCar && player.deadTimer <= 0 && player.level === level) {
        const dp = Math.hypot(player.x - x, player.y - y);
        if (dp < radius) {
            damagePlayer((1 - dp / radius) * 95 * dmgMul);
        }
    }
}

// Every point of damage a car takes goes through here, so an archetype's `armor` multiplier (default 1) applies
// uniformly to ramming, bullets, blasts and landings. Fire burn stays raw. Returns the HP actually removed.
export function damageCar(c, amt) {
    if (cutscene.active && c === player.inCar) return 0; // the player's ride is untouchable mid-scene
    const dealt = amt * (c.spec?.armor ?? 1);
    c.hp -= dealt;
    return dealt;
}

export function destroyCar(car, byPlayer = true) {
    car.hp = 0;
    car.color = '#27272a';
    if (player.inCar === car) {
        player.inCar = null;
        damagePlayer(85);
    }
    if (byPlayer) {
        addScore(car.spec.value, car.x, car.y, 'BOOM!');
        addCrime(car.spec.isPolice ? 'copWreck' : 'wreck', { x: car.x, y: car.y });
        // Armoured van: burst 3-4 $500 cash bags onto the ground around the wreck (physical, on-foot pickup).
        if (car.armoredLoot || car.spec.cashBags) spawnCashBags(car);
    }
    car.burnT = 20 + simRand() * 10; // the wreck burns until a fire truck douses it
    after(0.06, () => triggerExplosion(car.x, car.y, 130, byPlayer, 1, car.level));
}

export function damagePed(ped, amount, byPlayer = true) {
    ped.hp -= amount;
    if (byPlayer && isLaw(ped)) ped.provoked = true;
    if (ped.hp <= 0) {
        const corpse = addCorpse(ped.x, ped.y, simRand() * 6.28, (simRand() * 3) | 0, ped.color, ped.skin || '#fed7aa');
        // Casualties are logged for the paramedics (2+ nearby sends an ambulance). Shop staff (`ped.store`) are
        // deliberately excluded: they die inside an enterable interior that can shutter, so medics must never be
        // dispatched to walk into a locked storefront.
        if (ped.role !== 'medic' && ped.role !== 'boss' && !ped.store) {
            emergency.casualties.push({ x: ped.x, y: ped.y, age: 0, decal: corpse, claimed: false });
        }
    }
    // Only a killing blow, or a real wound, paints the ground: a 6..16 HP low-speed fender-bender must not leave
    // crime-scene blood pools on every crosswalk (the ped still panics and limps off).
    if (ped.hp <= 0 || amount >= 18) addDecal('blood', ped.x, ped.y, 0, 7 + simRand() * 5, 'rgba(185, 28, 28, 0.75)');
    if (ped.hp <= 0) {
        if (byPlayer) {
            const pts = ped.role === 'cop' ? 500 : isLaw(ped) ? 900 : ped.role === 'boss' ? 2500 : 100;
            addScore(pts, ped.x, ped.y);
            addCrime(isLaw(ped) ? 'copKill' : 'assault', { x: ped.x, y: ped.y });
            // A non-law, non-medic corpse always leaves a physical cash wad (law/medic = PTS only, no cash farming).
            dropPedCash(ped);
            // Armed NPCs also leave their gun (cops included: that is where a fresh pistol / shotgun / uzi comes from).
            dropPedWeapon(ped);

            // Check HALLELUJAH! (Did player wipe out all orange joggers?)
            if (ped.role === 'hallelujah') {
                // Counting loop instead of peds.filter(): this runs on every jogger kill and must not allocate.
                let remaining = 0;
                for (let i = 0; i < peds.length; i++) {
                    const other = peds[i];
                    if (other !== ped && other.role === 'hallelujah' && other.hp > 0) remaining++;
                }
                if (remaining === 0) {
                    addScore(5000, ped.x, ped.y - 25, 'HALLELUJAH!');
                    showBigBanner('HALLELUJAH!', 'ALL JOGGERS SPLATTERED! +$5,000 BONUS', '#ff8a2a');
                    audio.cash();
                }
            }
        }
    } else {
        ped.panicTimer = 6;
    }
}

export function damagePlayer(amount) {
    if (player.deadTimer > 0 || game.state !== 'play' || cutscene.active) return;
    if (player.armor > 0) {
        const absorbed = Math.min(player.armor, amount * 0.75);
        player.armor -= absorbed;
        amount -= absorbed;
    }
    player.hp = Math.max(0, player.hp - amount);
    camera.shake = Math.max(camera.shake, 7);
    buzz(25);
    updateHUD();

    if (player.hp <= 0) {
        triggerWastedOrBusted('WASTED!');
    }
}

export function triggerWastedOrBusted(reason, subOverride = null) {
    player.deadTimer = 3.2;
    player.deadReason = reason;
    buzz([60, 40, 120]);
    const left = player.inCar;
    if (left && left.hp > 0 && left.sink <= 0) {
        // the car is abandoned where it stands, not left rolling under a ghost driver
        left.aiMode = 'parked';
        left.driver = false;
    }
    // Only a BUSTED! impounds, and only a civilian/custom car the player was actually in (or just stepped out of
    // within the arrest grace window): applyRespawn() parks it on the precinct's IMPOUND_SLOT.
    const nominee = left ?? (player.exitGrace > 0 ? player.lastDrivenCar : null);
    player.lastVehicle = reason === 'BUSTED!' && impoundableVehicle(nominee) ? nominee : null;
    player.inCar = null;
    hideRadio();
    if (!subOverride) resetSwim(); // a drowning keeps its empty bar up under the banner; any other death clears it
    player.multiplier = 1;
    clearHeat();
    if (mission.active) {
        // The declarative runner turns an aborted mission into a proper failure (and keeps the retry stage) on the next
        // tick; here we only flag it, so the death path stays free of mission imports.
        mission.phase = 'aborted';
        mission.failReason = reason || 'WASTED';
    }
    const sub =
        subOverride ??
        (reason === 'BUSTED!' ? 'Hauled to the nearest NBPD precinct...' : 'Neon Bay EMS is on its way...');
    showBigBanner(reason, sub, reason === 'BUSTED!' ? '#5a8fd6' : '#d23a2a');
    updateHUD();
}
