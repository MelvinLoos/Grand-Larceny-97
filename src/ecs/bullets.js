import { isWallAt } from '../city.js';
import { damageCar, damagePed, damagePlayer, destroyCar, triggerExplosion } from '../combat.js';
import { maybePopByBullet } from '../lawforce.js';
import { bargeContainerSolid } from '../sim/barge.js';
import { shootLamp } from '../world/lamps.js';
import { shatterGlassAt } from '../world/glass.js';
import { segmentHitsInteriorTile, sweepInteriorWall, hitMallAtm, burstAtmData } from '../interiors.js';
import { audio } from '../sim/audio.js';
import { simClock } from '../sim/clock.js';
import { addCrime } from '../heat.js';
import { GRAVITY, WEAPONS, WIDX } from '../config.js';
import { addDecal } from '../entities.js';
import { ignite, spawnFirePool } from '../fire.js';
import { cars, particles, peds, player } from '../state.js';
import { carHash, pedHash } from '../world/spatial.js';
import { deckZAt } from '../world/levels.js';
import { surfaceAt } from '../river.js';
import {
    Lifetime,
    PJ,
    Position,
    Projectile,
    Velocity,
    bulletsNewestFirst,
    removeBullet,
    syncBulletView
} from './world.js';

// Reused for maybePopByBullet(car, b), which wants { x, y, damage }
const shot = { x: 0, y: 0, damage: 0 };

// Stacked floors: a projectile fired on `level` only hits bodies on that level (a car in the air is fair game from any
// floor). Over its own deck a round flies above the ground-plane walls, shop shells and the barge; off the deck edge
// the ground walls (building faces) stop it again. Level 0 is the legacy single plane.
const overDeck = (x, y, level) => level > 0 && deckZAt(x, y, level) >= 0;
const carOnLevel = (c, level) => c.level === level || c.airborne;

// --- LOB (grenade / molotov) ---
// A thrown weapon arcs over waist-high cover: it is never tested against counters, and while it is in the air it cannot
// touch a pedestrian or a car it sails over. Full-height walls (building shells, shop panes) always stop it: a grenade
// bounces off the face, a molotov bursts into a fire pool. No simRand() anywhere.
function stepLob(e, dt, flags) {
    const fromPlayer = (flags & PJ.FROM_PLAYER) !== 0;
    const molotov = Projectile.weapon[e] === WIDX.molotov;
    const level = Projectile.level[e];
    const px0 = Position.x[e];
    const py0 = Position.y[e];
    const ovx = Velocity.vx[e];
    const ovy = Velocity.vy[e];
    let vx = ovx;
    let vy = ovy;
    let vz = Velocity.vz[e];
    const life = (Lifetime.t[e] -= dt);
    const damage = Projectile.damage[e];

    // Axis-split wall slide: never tunnel a 12 px shop shell or a building wall at any altitude. Each axis is probed on
    // its own so the bounce normal is exact (an x face flips vx, a y face flips vy).
    const wallSpan = (x0, y0, x1, y1) =>
        overDeck(x1, y1, level)
            ? null
            : isWallAt(x1, y1, 3)
              ? { x: x1, y: y1, kind: 'wall' }
              : sweepInteriorWall(x0, y0, x1, y1);
    const bx = wallSpan(px0, py0, px0 + ovx * dt, py0);
    const by = wallSpan(px0, py0, px0, py0 + ovy * dt);
    const gx = bx ? px0 : px0 + ovx * dt;
    const gy = by ? py0 : py0 + ovy * dt;
    Position.x[e] = gx;
    Position.y[e] = gy;

    const hit = bx || by;
    if (hit) {
        if (hit.kind === 'glass') shatterGlassAt(hit.x, hit.y);
        if (molotov) {
            spawnFirePool(gx, gy, { fromPlayer });
            audio.molotov(gx, gy);
            removeBullet(e);
            return;
        }
        if (bx) vx = -ovx * 0.45;
        if (by) vy = -ovy * 0.45;
        audio.grenadeBounce(gx, gy);
    }

    // Ballistic height: vz loses gravity every step, ground contact bounces (grenade) or bursts (molotov). Thrown on a
    // deck, the floor is that deck (or whatever lies below once the arc leaves it): z stays absolute.
    vz -= GRAVITY * dt;
    let z = Position.z[e] + vz * dt;
    const floor = level !== 0 ? surfaceAt(gx, gy, level).z : 0;
    if (z <= floor) {
        z = floor;
        if (molotov) {
            spawnFirePool(gx, gy, { fromPlayer });
            audio.molotov(gx, gy);
            removeBullet(e);
            return;
        }
        if (vz < -18) {
            vz = -vz * 0.45;
            vx *= 0.72;
            vy *= 0.72;
            audio.grenadeBounce(gx, gy);
        } else vz = 0;
    }
    Position.z[e] = z;
    Velocity.vx[e] = vx;
    Velocity.vy[e] = vy;
    Velocity.vz[e] = vz;

    // A molotov that comes down onto someone bursts on them; a grenade is a timed bomb and ignores flesh and steel.
    if (molotov && z - floor <= 16) {
        const nearPeds = pedHash.sync(peds).query(gx, gy, 14 + 48); // ascending ped index: same first-hit-wins
        for (let k = 0; k < nearPeds; k++) {
            const p = peds[pedHash.out[k]];
            if (p.hp <= 0 || p.level !== level) continue;
            if (Math.hypot(p.x - gx, p.y - gy) >= 14) continue;
            damagePed(p, damage, fromPlayer);
            spawnFirePool(gx, gy, { fromPlayer });
            audio.molotov(gx, gy);
            removeBullet(e);
            return;
        }
        const nearCars = carHash.query(gx, gy, 60);
        for (let k = 0; k < nearCars; k++) {
            const c = cars[carHash.out[k]];
            if (c.hp <= 0 || (fromPlayer && c === player.inCar) || !carOnLevel(c, level)) continue;
            if (Math.hypot(c.x - gx, c.y - gy) >= c.spec.w * 0.75) continue;
            damageCar(c, damage);
            spawnFirePool(gx, gy, { fromPlayer });
            audio.molotov(gx, gy);
            if (c.hp <= 0) destroyCar(c, fromPlayer);
            removeBullet(e);
            return;
        }
    }

    if (life <= 0) {
        // The 1.3 s fuse: a grenade detonates where it lies, a molotov simply breaks.
        if (!molotov) triggerExplosion(gx, gy, 110, fromPlayer, 1, level);
        else {
            spawnFirePool(gx, gy, { fromPlayer });
            audio.molotov(gx, gy);
        }
        removeBullet(e);
    }
}

// --- FLAME STREAM (flamethrower) ---
// Short-lived drifting flame: never hurts the player who threw it (walk-forward guard), never crosses a shop shell,
// applies damage + a burn to peds and vehicles. Ground fire (firePools) still burns the player normally.
function stepFlame(e, dt, flags) {
    const fromPlayer = (flags & PJ.FROM_PLAYER) !== 0;
    const damage = Projectile.damage[e];
    const level = Projectile.level[e];
    const px0 = Position.x[e];
    const py0 = Position.y[e];
    const x = (Position.x[e] += Velocity.vx[e] * dt);
    const y = (Position.y[e] += Velocity.vy[e] * dt);
    const life = (Lifetime.t[e] -= dt);

    const aboveWalls = overDeck(x, y, level);
    if (!aboveWalls && segmentHitsInteriorTile(px0, py0, x, y)) {
        const sw = sweepInteriorWall(px0, py0, x, y);
        if (sw) {
            addDecal('crater', sw.x, sw.y, 0, 5, 'rgba(24, 18, 12, 0.5)');
            removeBullet(e);
            return;
        }
    }
    if (!aboveWalls && isWallAt(x, y, 3)) {
        addDecal('crater', x, y, 0, 5, 'rgba(24, 18, 12, 0.5)');
        removeBullet(e);
        return;
    }

    const nearPeds = pedHash.query(x, y, 40);
    for (let k = 0; k < nearPeds; k++) {
        const p = peds[pedHash.out[k]];
        if (p.hp <= 0 || p.level !== level) continue;
        if (Math.hypot(p.x - x, p.y - y) >= 14) continue;
        damagePed(p, damage, fromPlayer);
        if (p.hp > 0) ignite(p, 2.4, true);
        removeBullet(e);
        return;
    }
    const nearCars = carHash.query(x, y, 60);
    for (let k = 0; k < nearCars; k++) {
        const c = cars[carHash.out[k]];
        if (c.hp <= 0) continue;
        if (fromPlayer && c === player.inCar) continue; // never roast your own ride
        if (!carOnLevel(c, level)) continue;
        if (Math.hypot(c.x - x, c.y - y) >= c.spec.w * 0.75) continue;
        damageCar(c, damage);
        if (c.hp > 0) ignite(c, 2.0, false);
        else destroyCar(c, fromPlayer);
        removeBullet(e);
        return;
    }
    if (life <= 0) removeBullet(e);
}

// Bullet system: move, test walls, peds, cars and the player, spend the bullet. Same order of work as the old array
// loop (newest bullet first, wall -> ped -> car -> player), so every RNG draw and every "first hit wins" is unchanged.
export function updateBullets(dt) {
    pedHash.build(peds);
    for (const e of bulletsNewestFirst()) {
        const flags = Projectile.flags[e];
        if (flags & PJ.LOB) {
            stepLob(e, dt, flags);
            continue;
        }
        if (flags & PJ.FLAME) {
            stepFlame(e, dt, flags);
            continue;
        }
        const px0 = Position.x[e];
        const py0 = Position.y[e];
        let x = (Position.x[e] += Velocity.vx[e] * dt);
        let y = (Position.y[e] += Velocity.vy[e] * dt);
        const life = (Lifetime.t[e] -= dt);
        const damage = Projectile.damage[e];
        const explosive = (flags & PJ.EXPLOSIVE) !== 0;
        const fromPlayer = (flags & PJ.FROM_PLAYER) !== 0;
        const elevated = (flags & PJ.ELEVATED) !== 0; // fired from a container roof: rides above the steel
        const level = Projectile.level[e];
        const aboveWalls = overDeck(x, y, level);

        let hit = false;
        // Enterable shops only: 4 px sub-step sweep from prev->next so a fast Uzi round can never tunnel a 12 px shell.
        // Generic solid buildings keep the exact point test below, so ecs parity / golden stay bit-identical.
        if (!aboveWalls && segmentHitsInteriorTile(px0, py0, x, y)) {
            const sw = sweepInteriorWall(px0, py0, x, y);
            if (sw) {
                if (sw.kind === 'glass') shatterGlassAt(sw.x, sw.y);
                else audio.impact(sw.x, sw.y, 'wall');
                hit = true;
                x = Position.x[e] = sw.x;
                y = Position.y[e] = sw.y;
            }
        }
        shootLamp(x, y); // a streetlight shot out; the bullet flies on
        if (!hit && !aboveWalls && isWallAt(x, y, 3)) {
            hit = true;
            audio.impact(x, y, 'wall');
        }
        // Storefront plate glass: a round shatters the pane and turns it into an escape route (deterministic shards).
        if (!hit && !aboveWalls && shatterGlassAt(x, y)) hit = true;
        // Solid steel containers on the barge deck stop a bullet/rocket dead on any approach (E->W, W->E, N->S...).
        // A round fired from a container ROOF is flagged ELEVATED: it rides above the steel and passes over. Fixed spark
        // ring (zero simRand) so a container hit never perturbs the deterministic RNG stream.
        if (!hit && !elevated && !aboveWalls && bargeContainerSolid(x, y)) {
            hit = true;
            audio.impact(x, y, 'metal');
            for (let k = 0; k < 6; k++) {
                const a = k * 1.047;
                particles.spawn(
                    x,
                    y,
                    Math.cos(a) * (70 + (k % 3) * 30),
                    Math.sin(a) * (70 + (k % 3) * 30),
                    2,
                    '#ffd86b',
                    0.25,
                    0.25
                );
            }
        }

        // PR 19: gunfire can smash the Mall ATM (hp 60) — it bursts 2-3 cash bundles onto the concourse floor.
        if (!hit && !aboveWalls) {
            const atmMall = hitMallAtm(x, y, damage);
            if (atmMall) {
                burstAtmData(atmMall, simClock.now);
                atmMall.hostile = true;
                atmMall.alarmT = 3.2;
                audio.alarmBell(x, y);
                audio.cash();
                if (fromPlayer) addCrime('robbery', { amount: 1.0, x, y });
                hit = true;
            }
        }

        // Check Ped hits
        if (!hit) {
            const nearPeds = pedHash.query(x, y, 62);
            for (let k = 0; k < nearPeds; k++) {
                const p = peds[pedHash.out[k]];
                if (p.level !== level) continue;
                if (Math.hypot(p.x - x, p.y - y) < 14) {
                    if (!explosive) {
                        damagePed(p, damage, fromPlayer);
                        audio.impact(p.x, p.y, 'flesh');
                        // A shotgun blast bowls the target over: a strong, deterministic knockback (no RNG).
                        const w = WEAPONS[Projectile.weapon[e]];
                        if (w?.pellets) {
                            const spd = Math.hypot(Velocity.vx[e], Velocity.vy[e]) || 1;
                            p.kbx = (Velocity.vx[e] / spd) * 180;
                            p.kby = (Velocity.vy[e] / spd) * 180;
                        }
                    }
                    hit = true;
                    break;
                }
            }
        }

        // Check Car hits
        if (!hit) {
            const nearCars = carHash.query(x, y, 80);
            for (let k = 0; k < nearCars; k++) {
                const c = cars[carHash.out[k]];
                if (c.hp <= 0 || (fromPlayer && c === player.inCar) || !carOnLevel(c, level)) continue;
                if (Math.hypot(c.x - x, c.y - y) < c.spec.w * 0.75) {
                    if (!explosive) {
                        audio.impact(c.x, c.y, 'metal');
                        damageCar(c, damage);
                        shot.x = x;
                        shot.y = y;
                        shot.damage = damage;
                        maybePopByBullet(c, shot);
                        if (c.hp <= 0) destroyCar(c, fromPlayer);
                    }
                    hit = true;
                    break;
                }
            }
        }

        // Check Player hit from enemy bullets
        if (!hit && !fromPlayer && player.deadTimer <= 0) {
            if (player.inCar) {
                if (carOnLevel(player.inCar, level) && Math.hypot(player.inCar.x - x, player.inCar.y - y) < 26) {
                    damageCar(player.inCar, damage * 0.5);
                    hit = true;
                }
            } else if (player.level === level && Math.hypot(player.x - x, player.y - y) < 13) {
                damagePlayer(damage * 0.45);
                hit = true;
            }
        }

        if (explosive) {
            particles.spawn(x, y, 0, 0, 5, '#cbd5e1', 0.2);
        }

        if (hit || life <= 0) {
            if (explosive) {
                triggerExplosion(x, y, 135, fromPlayer, 1, level);
            }
            removeBullet(e);
        }
    }
    syncBulletView();
}
