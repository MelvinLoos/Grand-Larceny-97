import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

const lcg = (seed) => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

describe('ColorTable', () => {
    it('interns colours to stable ids and falls back to 0 when full', async () => {
        await boot(1997, { populate: false });
        const { colorId, colorStr } = await import('../src/world/colors.js');
        const a = colorId('#ff0000');
        expect(colorId('#ff0000')).toBe(a);
        expect(colorStr[a]).toBe('#ff0000');
        expect(colorId('#000000')).toBe(0);
        for (let i = 0; i < 400; i++) colorId('#' + (0x100000 + i).toString(16));
        expect(colorStr.length).toBe(256); // u8 ids: never more than 256
        expect(colorId('#abcdef')).toBe(0);
        expect(colorStr[a]).toBe('#ff0000'); // existing ids stay valid
    });
});

describe('ParticlePool', () => {
    it('behaves like the old object array: same survivors, same order, same motion', async () => {
        await boot(1997, { populate: false });
        const { particles, PF } = await import('../src/world/pools.js');
        particles.clear();
        const rnd = lcg(5);
        const ref = []; // the pre-pool algorithm, on plain objects
        const dt = 1 / 60;
        for (let step = 0; step < 240; step++) {
            for (let n = Math.floor(rnd() * 4); n > 0; n--) {
                const o = {
                    x: rnd() * 5000,
                    y: rnd() * 5000,
                    vx: (rnd() - 0.5) * 300,
                    vy: (rnd() - 0.5) * 300,
                    size: 2 + rnd() * 6,
                    life: 0.1 + rnd() * 1.4,
                    drag: rnd() < 0.4 ? 3 : 0,
                    amp: 18,
                    phase: rnd() * 6
                };
                o.maxLife = o.life;
                ref.push({ ...o });
                particles.spawn(
                    o.x,
                    o.y,
                    o.vx,
                    o.vy,
                    o.size,
                    '#ffd400',
                    o.life,
                    o.maxLife,
                    PF.SQUARE,
                    0,
                    o.drag,
                    o.amp,
                    o.phase
                );
            }
            for (let i = ref.length - 1; i >= 0; i--) {
                const pt = ref[i];
                if (pt.drag) {
                    const k = Math.max(0, 1 - pt.drag * dt);
                    pt.vx *= k;
                    pt.vy *= k;
                    pt.x += Math.sin(pt.life * 9 + pt.phase) * pt.amp * dt;
                }
                pt.x += pt.vx * dt;
                pt.y += pt.vy * dt;
                pt.life -= dt;
                if (pt.life <= 0) ref.splice(i, 1);
            }
            particles.update(dt);
            expect(particles.count).toBe(ref.length);
        }
        expect(ref.length).toBeGreaterThan(20);
        ref.forEach((pt, i) => {
            expect(Math.abs(particles.x[i] - pt.x)).toBeLessThan(0.5);
            expect(Math.abs(particles.y[i] - pt.y)).toBeLessThan(0.5);
            expect(particles.life[i]).toBe(pt.life); // timers are f64: bit-identical
        });
    });

    it('refuses spawns when full, counts them, and recovers as particles expire', async () => {
        await boot(1997, { populate: false });
        const { particles } = await import('../src/world/pools.js');
        particles.clear();
        for (let i = 0; i < particles.cap; i++) expect(particles.spawn(0, 0, 0, 0, 2, '#fff', 0.5)).toBe(i);
        expect(particles.spawn(0, 0, 0, 0, 2, '#fff', 0.5)).toBe(-1);
        expect(particles.spawn(0, 0, 0, 0, 2, '#fff', 0.5)).toBe(-1);
        expect(particles.dropped).toBe(2);
        particles.update(1);
        expect(particles.count).toBe(0);
        expect(particles.spawn(0, 0, 0, 0, 2, '#fff', 0.5)).toBe(0);
    });

    it('never reallocates its arrays in steady state', async () => {
        await boot(1997, { populate: false });
        const { particles } = await import('../src/world/pools.js');
        particles.clear();
        const arrays = [particles.x, particles.life, particles.color];
        for (let i = 0; i < 20000; i++) {
            particles.spawn(i, i, 1, 1, 2, '#ff8a2a', 0.2);
            if (i % 7 === 0) particles.update(1 / 60);
        }
        expect([particles.x, particles.life, particles.color]).toEqual(arrays);
        expect(particles.x).toBe(arrays[0]);
    });
});

describe('TextPool', () => {
    it('counts texts down and removes them in order', async () => {
        await boot(1997, { populate: false });
        const { texts } = await import('../src/world/pools.js');
        texts.clear();
        texts.spawn('A', 1, 10, -42, 1, 1, '#ffd400', 1);
        texts.spawn('B', 2, 20, -42, 2, 2, '#ff3b30', 0.9);
        texts.update(0.5);
        expect([texts.count, texts.text[0], texts.text[1]]).toEqual([2, 'A', 'B']);
        expect(texts.y[0]).toBeCloseTo(10 - 21, 4);
        texts.update(0.6); // A (life 1) is gone
        expect([texts.count, texts.text[0]]).toEqual([1, 'B']);
        expect(texts.color[0]).toBeGreaterThan(0);
        texts.update(2);
        expect(texts.count).toBe(0);
    });

    it('a full pool drops its oldest text so the newest always shows', async () => {
        await boot(1997, { populate: false });
        const { texts } = await import('../src/world/pools.js');
        texts.clear();
        for (let i = 0; i < texts.cap + 5; i++) texts.spawn('t' + i, 0, 0, 0, 9, 9, '#fff', 1);
        expect(texts.count).toBe(texts.cap);
        expect(texts.text[0]).toBe('t5');
        expect(texts.text[texts.cap - 1]).toBe('t' + (texts.cap + 4));
    });
});

describe('DecalRing', () => {
    async function make() {
        await boot(1997, { populate: false });
        const d = await import('../src/world/decals.js');
        const c = await import('../src/world/chunks.js');
        d.clearDecals();
        return { d, c };
    }
    // records of a chunk, oldest first
    const records = (d, c, chunk) => {
        const out = [];
        for (let k = 0; k < c.chunks.decalCount[chunk]; k++) {
            const i = chunk * d.RING + ((d.ringStart(chunk) + k) % d.RING);
            out.push({
                type: d.ring.type[i],
                lx: d.ring.lx[i],
                ly: d.ring.ly[i],
                size: d.ring.size[i],
                angle: d.ring.angle[i]
            });
        }
        return out;
    };

    it('stores position, angle, size and colour in 8 bytes and reads them back', async () => {
        const { d, c } = await make();
        d.addDecalMark('skid', 3000.4, 100.6, 1.0, 6, 'rgba(0,0,0,0.5)'); // chunk (1, 0)
        const chunk = c.chunkOf(3000.4, 100.6);
        expect(chunk).toBe(1);
        const [r] = records(d, c, chunk);
        expect(r.type).toBe(d.DT.SKID);
        expect(r.lx + 1 * c.CHUNK_PX).toBeCloseTo(3000.4, 0);
        expect(r.ly).toBe(101);
        expect(r.angle * d.ANGLE_STEP).toBeCloseTo(1.0, 1);
        expect(r.size).toBe(6);
        // negative and over-2pi angles wrap
        d.addDecalMark('blood', 3000, 100, -0.5, 9.4, 'rgba(185,28,28,0.75)');
        d.addDecalMark('blood', 3000, 100, 7.0, 300, 'rgba(185,28,28,0.75)');
        const rs = records(d, c, chunk);
        expect(rs[1].angle * d.ANGLE_STEP).toBeCloseTo(2 * Math.PI - 0.5, 1);
        expect(rs[2].angle * d.ANGLE_STEP).toBeCloseTo(7.0 - 2 * Math.PI, 1);
        expect(rs[2].size).toBe(255); // clamped
    });

    it('overwrites the oldest record first when a chunk ring is full', async () => {
        const { d, c } = await make();
        for (let i = 0; i < 300; i++) d.addDecalMark('skid', 100 + i, 50, 0, 5, 'rgba(0,0,0,0.3)');
        expect(c.chunks.decalCount[0]).toBe(256);
        const rs = records(d, c, 0);
        expect(rs.length).toBe(256);
        expect(rs[0].lx).toBe(100 + 44); // 0..43 were pushed out
        expect(rs[255].lx).toBe(100 + 299);
        for (let k = 1; k < rs.length; k++) expect(rs[k].lx).toBe(rs[k - 1].lx + 1); // oldest -> newest, no gaps
    });

    it('chunks have independent budgets: a flood in one never evicts marks in another', async () => {
        const { d, c } = await make();
        d.addDecalMark('crater', 5000, 5000, 0, 50, 'rgba(15,15,15,0.7)');
        const far = c.chunkOf(5000, 5000);
        for (let i = 0; i < 2000; i++) d.addDecalMark('skid', 200, 200, 0, 5, 'rgba(0,0,0,0.3)');
        expect(records(d, c, far).map((r) => r.type)).toEqual([d.DT.CRATER]);
        expect(c.chunks.decalCount[c.chunkOf(200, 200)]).toBe(256);
    });

    it('a corpse is two records, counted once, and removeCorpse takes exactly that one away', async () => {
        const { d, c } = await make();
        d.addDecalMark('blood', 400, 400, 0, 8, 'rgba(185,28,28,0.75)');
        const a = d.addCorpse(410, 410, 1, 2, '#60a5fa', '#e0ac69');
        d.addDecalMark('blood', 420, 420, 0, 8, 'rgba(185,28,28,0.75)');
        const b = d.addCorpse(430, 430, 2, 1, '#f472b6', '#c68642');
        expect(d.decalCount()).toBe(4); // 2 blood + 2 corpses
        expect(c.chunks.decalCount[0]).toBe(6); // ...but 6 ring records

        expect(d.removeCorpse(a)).toBe(true);
        expect(d.decalCount()).toBe(3);
        const types = records(d, c, 0).map((r) => r.type);
        expect(types).toEqual([d.DT.BLOOD, d.DT.NONE, d.DT.NONE, d.DT.BLOOD, d.DT.CORPSE, d.DT.CORPSE_HEAD]);
        expect(d.removeCorpse(a)).toBe(false); // already taken away
        expect(d.removeCorpse(b)).toBe(true);
        expect(d.decalCount()).toBe(2);
    });

    it('reviving a corpse whose records were overwritten does nothing to the marks that took their place', async () => {
        const { d, c } = await make();
        const old = d.addCorpse(500, 500, 0, 0, '#60a5fa', '#e0ac69');
        for (let i = 0; i < 255; i++) d.addDecalMark('skid', 510, 500, 0, 5, 'rgba(0,0,0,0.3)'); // 257 writes: corpse slot reused
        const fresh = d.addCorpse(520, 500, 0, 1, '#f472b6', '#c68642'); // lands in the slots `old` used
        expect(d.removeCorpse(old)).toBe(false);
        expect(d.decalCount()).toBe(256 - 1); // ring full: nothing was removed by the stale handle
        expect(records(d, c, 0).some((r) => r.type === d.DT.CORPSE && r.lx === 520)).toBe(true);
        expect(d.removeCorpse(fresh)).toBe(true);
        expect(d.removeCorpse(null)).toBe(false);
    });

    it('marks off the map edge are kept in the nearest chunk', async () => {
        const { d, c } = await make();
        d.addDecalMark('blood', -30, -40, 0, 8, 'rgba(185,28,28,0.75)');
        const [r] = records(d, c, 0);
        expect([r.lx, r.ly]).toEqual([-30, -40]);
    });

    it('clearDecals empties every ring', async () => {
        const { d, c } = await make();
        d.addCorpse(100, 100, 0, 0, '#fff', '#eee');
        d.clearDecals();
        expect(d.decalCount()).toBe(0);
        expect(Array.from(c.chunks.decalCount).every((n) => n === 0)).toBe(true);
    });
});

describe('in the live sim', () => {
    it('a kill leaves a revivable corpse; the paramedic handle removes only that body', async () => {
        const sim = await boot(1997);
        const { combat, state } = sim;
        const d = sim.decals;
        d.clearDecals();
        sim.state.emergency.casualties.length = 0;
        const victims = state.peds.filter((p) => p.role === 'civilian').slice(0, 2);
        for (const p of victims) combat.damagePed(p, 999, true);
        expect(state.emergency.casualties.length).toBe(2);
        const [q1, q2] = state.emergency.casualties;
        expect(q1.decal).toEqual(expect.objectContaining({ c: expect.any(Number), n: expect.any(Number) }));
        const bodies = d.decalCount() - 2; // minus the two blood splatters
        expect(bodies).toBe(2);
        expect(d.removeCorpse(q1.decal)).toBe(true);
        expect(d.decalCount()).toBe(3);
        expect(d.removeCorpse(q2.decal)).toBe(true);
        expect(d.decalCount()).toBe(2);
    });

    it('explosions and wrecks fill the pools, and a restart empties them', async () => {
        const sim = await boot(1997);
        const { particles, floatingTexts } = sim.state;
        sim.combat.triggerExplosion(sim.state.player.x + 400, sim.state.player.y, 125, true);
        expect(particles.count).toBeGreaterThanOrEqual(32);
        expect(sim.decals.decalCount()).toBeGreaterThanOrEqual(1);
        sim.tick(240); // 4 s: fireballs (<= 0.8 s) are gone
        expect(particles.count).toBeLessThan(10);
        expect(floatingTexts.count).toBeLessThanOrEqual(floatingTexts.cap);
        sim.entities.populateWorld();
        expect(particles.count).toBe(0);
        expect(floatingTexts.count).toBe(0);
        expect(sim.decals.decalCount()).toBe(0);
    });
});
