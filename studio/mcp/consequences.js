import { conditionRefs, evaluateWorld, patchTileVerdict } from '../../src/sim/consequences/evaluate.js';
import * as cs from '../../src/sim/consequences/schema.js';
import { MAP_SIZE } from '../../src/config.js';
import { npcRefAt } from '../shared/world-refs.js';
import { spots } from './map.js';

// World consequences for the MCP server: what an agent can target, what a story state does to the city, which rules each
// mission can switch on or off. All of it reads the same pure evaluator the game runs (src/sim/consequences/evaluate.js).

export async function readDefs(ctx) {
    const { raw, etags } = await ctx.store.readAll();
    return { raw, etags, world: raw.world ?? {}, favors: raw.favors ?? { favors: {} } };
}

/** Every id a rule may name, plus the current definitions (studio://world/consequences). */
export async function consequencesResource(ctx) {
    const { raw, etags, world, favors } = await readDefs(ctx);
    const w = await ctx.store.getWorld();
    return {
        services: w.services,
        compounds: w.compounds,
        bridges: w.bridges,
        parkingLots: w.lots,
        payphones: w.payphones,
        vehicleModels: w.vehicleModels,
        world,
        favors,
        etags: { world: etags.world, favors: etags.favors },
        issues: (await ctx.store.validate(raw)).filter(
            (i) => i.path.startsWith('/world') || i.path.startsWith('/favors')
        )
    };
}

/** The consequence part of studio://schema. */
export function describeConsequences() {
    return {
        files: { world: 'src/data/world.json', favors: 'src/data/favors.json' },
        vehicleModels: cs.VEHICLE_MODELS,
        shopItems: cs.SHOP_ITEM_KEYS,
        boroughs: cs.BOROUGHS,
        world: Object.fromEntries(Object.entries(cs.WORLD_FIELDS).map(([k, v]) => [k, v])),
        curfew: cs.CURFEW_FIELDS,
        serviceModesByKind: cs.SERVICE_MODES_BY_KIND,
        patchModes: cs.PATCH_MODES,
        patchDecals: cs.PATCH_DECALS,
        checkpointScans: cs.CHECKPOINT_SCANS,
        favors: cs.FAVOR_FIELDS,
        favorActions: cs.FAVOR_ACTIONS,
        favorPassives: cs.FAVOR_PASSIVES,
        npcScheduleWhen:
            'npcs.json schedule[] entries may carry "when": a Condition. The first entry whose hours AND condition hold wins; entries with a "when" are story branches (relocate an NPC after a mission).',
        storyOnlyConditions: cs.STORY_ONLY_CONDITIONS,
        patchRules: [
            'A patch rect lies inside ONE 3x3 city block and may never touch a road, water, highway, bay, ramp or bridge tile, the map ring, a compound, a shop / safehouse / bank / mall / container building or a parking lot.',
            'rubble_alley: exactly 3x1 or 1x3 through the block centre; both ends must touch a road tile; block-edge tiles are allowed at the two ends only. It makes a player-drivable, civilian-free T_ALLEY shortcut and never touches the AI road graph.',
            'crater / construction / restored may cover whole building footprints inside a block, edge tiles included.',
            'patch.when and gate.whenOpen must be story-only (flag, mission_completed, respect): a clock or wallet condition would leave the baked map stale.',
            'A gate sits on 1-2 tiles that are solid in a new game (a compound wing); it opens to a drive-through while whenOpen holds.',
            'Use query_city_map op:"check_patch_rect" before writing a patch.'
        ],
        applyEffects: {
            add_apb:
                'APB on a vehicle MODEL for durationHours of world time (1 world hour = 20 s of play); respraying does not shake it',
            clear_apb: 'drops the APB on one model, or all of them'
        }
    };
}

const ctxFor = (a) => ({
    done: (id) => (a.completedMissions ?? []).includes(id),
    flags: a.flags ?? {},
    rep: a.respect ?? {},
    cash: a.money ?? 0,
    hour: a.hour ?? 12
});

/** What the world looks like for one story state (simulate_world_state). */
export async function simulate(ctx, a) {
    const { raw, world, favors } = await readDefs(ctx);
    const w = await ctx.store.getWorld();
    const c = ctxFor(a);
    const ev = evaluateWorld({ world, favors }, c, w.services);
    const npcs = Object.entries(raw.npcs?.npcs ?? {}).map(([id, n]) => {
        const { ref, activity, branch } = npcRefAt(n, c.hour, c);
        const t = ref && ref.type !== 'npc' && w.locTile ? w.locTile(ref) : null;
        return {
            id,
            branch,
            ...(t && { tx: t.tx, ty: t.ty }),
            ...(ref?.type === 'landmark' && { landmark: ref.id }),
            ...(activity && { activity })
        };
    });
    const neutral = (m) => JSON.stringify(m) === JSON.stringify(ev.all) && !ev.activeBorough.length;
    return {
        ok: true,
        state: {
            flags: c.flags,
            completedMissions: a.completedMissions ?? [],
            respect: c.rep,
            money: c.cash,
            hour: c.hour
        },
        patches: ev.patches,
        gates: Object.entries(ev.gates).map(([id, g]) => ({
            id,
            ...g,
            state: g.hostile ? 'hostile' : g.open ? 'open' : 'closed'
        })),
        checkpoints: ev.checkpoints,
        services: Object.entries(ev.services).map(([id, s]) => ({ id, ...s })),
        boroughs: Object.fromEntries(
            Object.entries(ev.boroughs).filter(([, m]) => !neutral(m) && ev.activeBorough.length)
        ),
        npcs,
        favors: ev.favors,
        passives: ev.passives
    };
}

/**
 * Which rules a mission can switch on or off, from its set_flag effects and its own completion.
 * `activates` = a rule whose condition becomes true; `revokes` = one that is read negatively (or a favor revokedWhen).
 */
export function lineage(raw, mission) {
    const sets = new Set();
    const walk = (v) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== 'object') return;
        if (v.type === 'set_flag' && v.value !== 0) sets.add(v.key);
        for (const x of Object.values(v)) walk(x);
    };
    walk(mission);
    const reps = new Set();
    const walkRep = (v) => {
        if (Array.isArray(v)) return v.forEach(walkRep);
        if (!v || typeof v !== 'object') return;
        if (v.type === 'add_respect') reps.add(v.npcId);
        for (const x of Object.values(v)) walkRep(x);
    };
    walkRep(mission);
    const hits = (cond) =>
        conditionRefs(cond).filter(
            (r) =>
                (r.kind === 'flag' && sets.has(r.key)) ||
                (r.kind === 'mission' && r.key === mission.id) ||
                (r.kind === 'respect' && reps.has(r.key))
        );
    const out = { activates: [], revokes: [] };
    const add = (collection, id, via, cond, kind = 'activates') => {
        for (const r of hits(cond)) {
            out[r.polarity === 1 ? kind : kind === 'activates' ? 'revokes' : 'activates'].push({
                collection,
                id,
                via: `${r.kind}:${r.key}`
            });
            void via;
        }
    };
    const world = raw.world ?? {};
    for (const [id, r] of Object.entries(world.boroughRules ?? {})) add('boroughRules', id, 'when', r.when);
    for (const [id, r] of Object.entries(world.serviceRules ?? {})) add('serviceRules', id, 'when', r.when);
    for (const [id, r] of Object.entries(world.patches ?? {})) add('patches', id, 'when', r.when);
    for (const [id, r] of Object.entries(world.gates ?? {})) {
        add('gates', id, 'whenOpen', r.whenOpen);
        add('gates', id, 'whenHostile', r.whenHostile);
    }
    for (const [id, r] of Object.entries(world.checkpoints ?? {})) add('checkpoints', id, 'when', r.when);
    for (const [id, f] of Object.entries(raw.favors?.favors ?? {})) {
        add('favors', id, 'unlockWhen', f.unlockWhen);
        add('favors', id, 'revokedWhen', f.revokedWhen, 'revokes');
    }
    for (const [nid, n] of Object.entries(raw.npcs?.npcs ?? {}))
        (n.schedule ?? []).forEach((s, i) => s.when && add('npcSchedule', `${nid}[${i}]`, 'when', s.when));
    return out;
}

/** Rules nothing in the campaign can ever trigger: every positive flag / mission it reads is never set or completed. */
export function orphanRules(raw) {
    const everSet = new Set();
    const walk = (v) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== 'object') return;
        if (v.type === 'set_flag' && v.value !== 0) everSet.add(v.key);
        for (const x of Object.values(v)) walk(x);
    };
    walk(raw.missions);
    const missions = new Set(Object.keys(raw.missions ?? {}));
    const dead = (cond) => {
        const refs = conditionRefs(cond).filter((r) => r.polarity === 1 && (r.kind === 'flag' || r.kind === 'mission'));
        return refs.length > 0 && refs.every((r) => (r.kind === 'flag' ? !everSet.has(r.key) : !missions.has(r.key)));
    };
    const out = [];
    const world = raw.world ?? {};
    for (const col of ['boroughRules', 'serviceRules', 'patches', 'checkpoints'])
        for (const [id, r] of Object.entries(world[col] ?? {})) if (dead(r.when)) out.push(`${col}/${id}`);
    for (const [id, r] of Object.entries(world.gates ?? {})) if (dead(r.whenOpen)) out.push(`gates/${id}`);
    for (const [id, f] of Object.entries(raw.favors?.favors ?? {})) if (dead(f.unlockWhen)) out.push(`favors/${id}`);
    return out;
}

/** op:"check_patch_rect": is this rect a legal patch, what does it hit, what does an alley connect? */
export async function checkPatchRect(ctx, a) {
    const w = await ctx.store.getWorld();
    const { raw } = await readDefs(ctx);
    const mode = a.mode ?? 'crater';
    const v = patchTileVerdict(a, mode, w.tileFacts);
    const npcs = [];
    for (const [id, n] of Object.entries(raw.npcs?.npcs ?? {})) {
        const refs = [
            ['default', n.defaultLocation],
            ...(n.schedule ?? []).map((s, i) => [`schedule[${i}]${s.when ? ' (conditional)' : ''}`, s.location])
        ];
        for (const [entry, ref] of refs) {
            const t = ref && ref.type !== 'npc' && w.locTile ? w.locTile(ref) : null;
            if (t && t.tx >= a.x0 && t.tx <= a.x1 && t.ty >= a.y0 && t.ty <= a.y1) npcs.push({ id, entry });
        }
    }
    const bad = new Set(v.illegal.map((i) => `${i.tx},${i.ty}`));
    const lines = [];
    for (let y = a.y0; y <= a.y1; y++) {
        let row = '';
        for (let x = a.x0; x <= a.x1; x++)
            row += bad.has(`${x},${y}`)
                ? 'X'
                : ({ bldg: 'B', pavement: 'p', grass: 'g', alley: 'a' }[w.tileFacts(x, y).terrain] ?? '?');
        lines.push(row);
    }
    const inRect = (s) => s.tx >= a.x0 && s.tx <= a.x1 && s.ty >= a.y0 && s.ty <= a.y1;
    return {
        ok: true,
        legal: v.legal,
        mode,
        size: v.size,
        breakdown: v.breakdown,
        illegal: v.illegal,
        collisions: {
            landmarks: spots()
                .filter(inRect)
                .map((s) => s.id),
            services: w.services.filter(inRect).map((s) => s.id),
            payphones: v.covers.payphones,
            npcs
        },
        partialBuildings: v.partialBuildings,
        connects: v.connects && {
            ...v.connects,
            from: `${v.connects.axis === 'x' ? 'avenue x' : 'avenue y'}=${v.connects.from}`,
            to: `${v.connects.axis === 'x' ? 'avenue x' : 'avenue y'}=${v.connects.to}`
        },
        legend: 'B building, p pavement, g grass, a alley, X illegal',
        ascii: lines.join('\n'),
        mapSize: MAP_SIZE
    };
}

/** Landmark-like entries for the consequence catalogue (op:"landmarks" kinds service / compound / bridge / parking). */
export async function consequenceLandmarks(ctx) {
    const w = await ctx.store.getWorld();
    const tile = (r) => ({ tx: r.tx, ty: r.ty });
    return [
        ...w.services.map((s) => ({
            id: s.id,
            label: s.label,
            kind: 'service',
            service: s.kind,
            borough: s.borough,
            ...tile(s)
        })),
        ...w.compounds.map((c) => ({
            id: `compound:${c.id}`,
            label: c.label,
            kind: 'compound',
            borough: c.borough,
            ...tile(c)
        })),
        ...w.bridges.map((b) => ({ id: b.id, label: b.label, kind: 'bridge', borough: b.borough, tx: 48, ty: b.row })),
        ...w.lots.map((l) => ({
            id: l.id,
            label: l.label,
            kind: 'parking',
            borough: l.borough,
            tx: l.rect[0],
            ty: l.rect[1]
        }))
    ];
}
