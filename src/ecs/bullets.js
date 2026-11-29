import { isWallAt } from '../city.js';
import { damagePed, damagePlayer, destroyCar, triggerExplosion } from '../combat.js';
import { maybePopByBullet } from '../lawforce.js';
import { shootLamp } from '../world/lamps.js';
import { audio } from '../sim/audio.js';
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
        const x = (Position.x[e] += Velocity.vx[e] * dt);
        const y = (Position.y[e] += Velocity.vy[e] * dt);
        const life = (Lifetime.t[e] -= dt);
        const damage = Projectile.damage[e];
        const flags = Projectile.flags[e];
        const explosive = (flags & PJ.EXPLOSIVE) !== 0;
        const fromPlayer = (flags & PJ.FROM_PLAYER) !== 0;

        let hit = false;
        shootLamp(x, y); // a streetlight shot out; the bullet flies on
        if (isWallAt(x, y, 3)) {
            hit = true;
            audio.impact(x, y, 'wall');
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
