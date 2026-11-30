import { MAP_SIZE, TILE } from '../config.js';
import { audio } from '../sim/audio.js';
import { particles } from '../state.js';
import { barriersAt } from './barriers.js';

// Bullet-proof glass window segments (seen in a shop's storefront). A hit shatters the pane: it becomes walkable, the
// shop can trip its alarm, and a *fixed* shard fan sprays cyan/white splinters. No simRand() draws at all, so a shot
// into a window never perturbs the deterministic gameplay stream.
const SHARD_ANGLES = [0, 0.7, 1.4, 2.1, 2.8, 3.5, 4.2, 4.9, 5.6, 6.2];

function breakGlass(b, x, y) {
    if (b.kind !== 'glass' || b.broken) return false;
    if (x < b.x0 || x >= b.x1 || y < b.y0 || y >= b.y1) return false;
    b.broken = true; // heals by the 1800 px off-screen rule in river.updateRiver()
    return true;
}

// Shatter any intact glass pane covering (x, y). `pad` widens the search by that many tiles (explosions).
export function shatterGlassAt(x, y, pad = 0) {
    const tx = Math.floor(x / TILE);
    const ty = Math.floor(y / TILE);
    let broke = false;
    for (let oy = -pad; oy <= pad; oy++)
        for (let ox = -pad; ox <= pad; ox++) {
            const cx = tx + ox;
            const cy = ty + oy;
            if (cx < 0 || cy < 0 || cx >= MAP_SIZE || cy >= MAP_SIZE) continue;
            const list = barriersAt(cx, cy);
            if (!list) continue;
            for (const b of list) if (breakGlass(b, x, y)) broke = true;
        }
    if (broke) {
        audio.glassBreak(x, y);
        for (let i = 0; i < 10; i++) {
            const a = SHARD_ANGLES[i % SHARD_ANGLES.length];
            const sp = 55 + (i % 4) * 26;
            particles.spawn(
                x,
                y,
                Math.cos(a) * sp,
                Math.sin(a) * sp,
                2 + (i % 3),
                i % 2 ? '#bfefff' : '#eaffff',
                0.42,
                0.42
            );
        }
    }
    return broke;
}
