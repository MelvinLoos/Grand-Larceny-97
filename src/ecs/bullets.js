import { isWallAt } from '../city.js';
import { damagePed, damagePlayer, destroyCar, triggerExplosion } from '../combat.js';
import { maybePopByBullet } from '../lawforce.js';
import { bargeContainerSolid } from '../sim/barge.js';
import { shootLamp } from '../world/lamps.js';
import { shatterGlassAt } from '../world/glass.js';
import { segmentHitsInteriorTile, sweepInteriorWall, hitMallAtm, burstAtmData } from '../interiors.js';
import { audio } from '../sim/audio.js';
import { simClock } from '../sim/clock.js';
import { addCrime } from '../heat.js';
import { cars, particles, peds, player } from '../state.js';
import { carHash, pedHash } from '../world/spatial.js';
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

// Bullet system: move, test walls, peds, cars and the player, spend the bullet. Same order of work as the old array
// loop (newest bullet first, wall -> ped -> car -> player), so every RNG draw and every "first hit wins" is unchanged.
export function updateBullets(dt) {
    pedHash.build(peds);
    for (const e of bulletsNewestFirst()) {
        const px0 = Position.x[e];
        const py0 = Position.y[e];
        let x = (Position.x[e] += Velocity.vx[e] * dt);
        let y = (Position.y[e] += Velocity.vy[e] * dt);
        const life = (Lifetime.t[e] -= dt);
        const damage = Projectile.damage[e];
        const flags = Projectile.flags[e];
        const explosive = (flags & PJ.EXPLOSIVE) !== 0;
        const fromPlayer = (flags & PJ.FROM_PLAYER) !== 0;
        const elevated = (flags & PJ.ELEVATED) !== 0; // fired from a container roof: rides above the steel

        let hit = false;
        // Enterable shops only: 4 px sub-step sweep from prev->next so a fast Uzi round can never tunnel a 12 px shell.
        // Generic solid buildings keep the exact point test below, so ecs parity / golden stay bit-identical.
        if (segmentHitsInteriorTile(px0, py0, x, y)) {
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
        if (!hit && isWallAt(x, y, 3)) {
            hit = true;
            audio.impact(x, y, 'wall');
        }
        // Storefront plate glass: a round shatters the pane and turns it into an escape route (deterministic shards).
        if (!hit && shatterGlassAt(x, y)) hit = true;
        // Solid steel containers on the barge deck stop a bullet/rocket dead on any approach (E->W, W->E, N->S...).
        // A round fired from a container ROOF is flagged ELEVATED: it rides above the steel and passes over. Fixed spark
        // ring (zero simRand) so a container hit never perturbs the deterministic RNG stream.
        if (!hit && !elevated && bargeContainerSolid(x, y)) {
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
        if (!hit) {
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
                if (Math.hypot(p.x - x, p.y - y) < 14) {
                    if (!explosive) {
                        damagePed(p, damage, fromPlayer);
                        audio.impact(p.x, p.y, 'flesh');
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
                if (c.hp <= 0 || (fromPlayer && c === player.inCar)) continue;
                if (Math.hypot(c.x - x, c.y - y) < c.spec.w * 0.75) {
                    if (!explosive) {
                        audio.impact(c.x, c.y, 'metal');
                        c.hp -= damage;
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
                if (Math.hypot(player.inCar.x - x, player.inCar.y - y) < 26) {
                    player.inCar.hp -= damage * 0.5;
                    hit = true;
                }
            } else if (Math.hypot(player.x - x, player.y - y) < 13) {
                damagePlayer(damage * 0.45);
                hit = true;
            }
        }

        if (explosive) {
            particles.spawn(x, y, 0, 0, 5, '#cbd5e1', 0.2);
        }

        if (hit || life <= 0) {
            if (explosive) {
                triggerExplosion(x, y, 135, fromPlayer);
            }
            removeBullet(e);
        }
    }
    syncBulletView();
}
