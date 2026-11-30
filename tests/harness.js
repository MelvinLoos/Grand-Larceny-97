import { vi } from 'vitest';

const DT = 1 / 60;

// Boots a fresh, seeded simulation (new module graph each call, so no state leaks between runs)
export async function boot(seed = 1997, { populate = true } = {}) {
    vi.resetModules();
    const rng = await import('../src/sim/rng.js');
    rng.seed(seed);
    const events = await import('../src/sim/events.js');
    const state = await import('../src/state.js');
    const city = await import('../src/city.js');
    const entities = await import('../src/entities.js');
    const foliage = await import('../src/foliage.js');
    const combat = await import('../src/combat.js');
    const heat = await import('../src/heat.js');
    const river = await import('../src/river.js');
    const config = await import('../src/config.js');
    const timers = await import('../src/sim/timers.js');
    const clock = await import('../src/sim/clock.js');
    const decals = await import('../src/world/decals.js');
    const tiers = await import('../src/sim/tiers.js');
    const { update } = await import('../src/update.js');

    city.buildCity();
    if (populate) {
        entities.populateWorld();
        foliage.plantFoliage();
    }
    state.game.state = 'play';
    events.clear();
    events.resetCounts();

    const log = [];
    const sim = {
        rng,
        events,
        state,
        city,
        entities,
        combat,
        heat,
        river,
        config,
        timers,
        clock,
        decals,
        tiers,
        log,
        // Advances n fixed steps; script(i) may set keys / call game functions before step i
        tick(n, script) {
            for (let i = 0; i < n; i++) {
                script?.(i);
                update(DT);
                events.drain((name) => log.push(name));
            }
        }
    };
    return sim;
}

const round = (v) => Math.round(v * 1000) / 1000;

// Stable, rounded picture of the world for snapshots
// Every car in the world in creation order, live or shelved as a tier record, so snapshots do not depend on tiers
export function allCars(sim) {
    const { records } = sim.tiers;
    const keys = Object.keys(sim.config.CAR_TYPES);
    const shelved = [];
    for (let r = 0; r < records.used.length; r++)
        if (records.used[r])
            shelved.push({
                id: records.legacyId[r],
                typeKey: keys[records.archetype[r]],
                x: records.x[r],
                y: records.y[r],
                hp: records.hp[r],
                aiMode: 'parked'
            });
    return [...sim.state.cars, ...shelved].sort((a, b) => a.id - b.id);
}

export function snapshot(sim) {
    const { player, peds, bullets, particles } = sim.state;
    return {
        t: round(sim.clock.simClock.now),
        rng: sim.rng.getState(),
        player: {
            x: round(player.x),
            y: round(player.y),
            hp: round(player.hp),
            armor: round(player.armor),
            score: player.score,
            cash: player.cash,
            wanted: round(player.wanted),
            weaponIdx: player.weaponIdx,
            inCar: player.inCar?.typeKey ?? null
        },
        counts: {
            cars: allCars(sim).length,
            peds: peds.length,
            bullets: bullets.length,
            particles: particles.count,
            decals: sim.decals.decalCount()
        },
        cars: allCars(sim)
            .slice(0, 8)
            .map((c) => [c.typeKey, round(c.x), round(c.y), round(c.hp), c.aiMode]),
        peds: peds.slice(0, 8).map((p) => [p.role, round(p.x), round(p.y), round(p.hp)]),
        events: sim.events.totals()
    };
}

export function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}
