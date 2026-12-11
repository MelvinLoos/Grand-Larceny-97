// @ts-check
import { MOODS } from './schema.js';
import { nextTargets, unlockSummary } from './conditions.js';

// --- CAMPAIGN LOADER (pure) ---
// Turns the raw JSON files (src/data/**) into the immutable lookup tables the runtime reads. No I/O, no state, no RNG:
// the same files always produce the same campaign, in the same order, so a seeded sim replays exactly.
//
//   - fills the defaults a file may omit, so the runner never guards `undefined` chains
//   - strips every `ui` block (Studio layout, meaningless to the game)
//   - flattens each mission's local dialogues to global ids (`<missionId>.<key>`)
//   - orders missions canonically: unlock-dependency order, ties broken by id
//   - deep-freezes the result

/** Global id of a mission-local dialogue key. @param {string} missionId @param {string} key */
export const dialogueGlobalId = (missionId, key) => `${missionId}.${key}`;

/** @param {any} v */
function stripUi(v) {
    if (Array.isArray(v)) return v.map(stripUi);
    if (v && typeof v === 'object') {
        const out = {};
        for (const [k, x] of Object.entries(v)) if (k !== 'ui') out[k] = stripUi(x);
        return out;
    }
    return v;
}

/** @param {any} v */
function deepFreeze(v) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) {
        Object.freeze(v);
        for (const x of Object.values(v)) deepFreeze(x);
    }
    return v;
}

/** @param {any} raw @param {string} id */
function buildNpc(raw, id) {
    return {
        id,
        name: raw.name ?? id,
        role: raw.role ?? '',
        color: raw.color ?? '#ffffff',
        faction: raw.faction ?? null,
        portrait: raw.portrait ?? null, // PNG key override; null = use the npc id
        moods: raw.moods ?? MOODS,
        voice: raw.voice ?? null,
        defaultLocation: raw.defaultLocation ?? null,
        schedule: raw.schedule ?? []
    };
}

/** @param {any} d @param {string} id @param {string} missionId */
function buildDialogue(d, id, missionId) {
    const nodes = {};
    const mode = d.mode ?? 'modal';
    for (const [nid, n] of Object.entries(d.nodes ?? {})) {
        nodes[nid] = {
            ...n,
            id: nid,
            mode: n.mode ?? mode,
            lines: n.lines ?? [],
            choices: (n.choices ?? []).map((c) => ({ ...c, effects: c.effects ?? [] })),
            effects: n.effects ?? [],
            next: n.next ?? null
        };
    }
    return { id, missionId, mode, entry: d.entry ?? Object.keys(nodes)[0] ?? null, nodes };
}

/** @param {any} f */
function buildMission(f) {
    const id = f.id;
    const nodes = {};
    for (const [sid, s] of Object.entries(f.steps?.nodes ?? {})) {
        const step = {
            ...s,
            id: sid,
            onStart: s.onStart ?? [],
            next: s.next ?? null,
            onFail: s.onFail ?? null,
            spawn: s.spawn ?? null
        };
        if ((s.type === 'talk_to_npc' || s.type === 'answer_payphone') && s.dialogue)
            step.dialogueId = dialogueGlobalId(id, s.dialogue);
        if (s.type === 'cutscene') {
            step.skippable = s.skippable ?? true;
            step.camera = s.camera ?? [];
            step.beats = [...(s.beats ?? [])].sort((a, b) => a.atSec - b.atSec); // stable: ties keep authoring order
            step.handoff = {
                player: null,
                rolling: true,
                ...s.handoff,
                effects: s.handoff?.effects ?? [],
                retry: { tailSec: 3, ...s.handoff?.retry }
            };
        }
        nodes[sid] = step;
    }
    const cash = f.rewards?.cash ?? 0;
    return {
        id,
        title: f.title,
        act: f.act ?? 1,
        borough: f.borough ?? null,
        status: f.status ?? 'live',
        giverId: f.giverId,
        unlockConditions: f.unlockConditions ?? { type: 'all', of: [] },
        startTrigger: f.startTrigger,
        briefing: f.briefing ? dialogueGlobalId(id, f.briefing) : null,
        retryIntro: f.retryIntro ? dialogueGlobalId(id, f.retryIntro) : null,
        rewards: { cash, score: f.rewards?.score ?? cash, effects: f.rewards?.effects ?? [] },
        steps: { entry: f.steps?.entry ?? null, nodes }
    };
}

/**
 * Step ids in discovery order from the entry (depth first, first edge first). Unreachable steps are appended in file
 * order so a broken graph still lists everything. Used by the storyline doc and the Studio.
 * @param {{ steps: { entry: any, nodes: Record<string, any> } }} def
 */
export function stepOrder(def) {
    const seen = new Set();
    const order = [];
    const walk = (/** @type {string} */ id) => {
        if (seen.has(id) || !def.steps.nodes[id]) return;
        seen.add(id);
        order.push(id);
        for (const t of nextTargets(def.steps.nodes[id].next)) walk(t);
    };
    for (const t of nextTargets(def.steps.entry)) walk(t);
    for (const id of Object.keys(def.steps.nodes)) if (!seen.has(id)) order.push(id);
    return order;
}

/** Dependency order (unlock requirements + auto-chain parents first), ties by id. Cycles fall back to id order. */
function orderMissions(missions) {
    const byId = new Map(missions.map((m) => [m.id, m]));
    const deps = (m) => {
        const u = unlockSummary(m.unlockConditions);
        const d = [...u.requires, ...u.anyOf];
        if (m.startTrigger?.type === 'auto_chain') d.push(m.startTrigger.after);
        return d.filter((x) => byId.has(x));
    };
    const rest = [...missions].sort((a, b) => (a.id < b.id ? -1 : 1));
    const placed = new Set();
    const out = [];
    while (rest.length) {
        let i = rest.findIndex((m) => deps(m).every((d) => placed.has(d)));
        if (i < 0) i = 0; // cycle: the validator reports it, the loader just stays total
        const [m] = rest.splice(i, 1);
        placed.add(m.id);
        out.push(m);
    }
    return out;
}

/**
 * @param {import('./types').RawCampaign} raw  the parsed files: { npcs, flags, factions, missions: { [id]: file } }
 */
export function buildCampaign(raw) {
    const src = /** @type {any} */ (stripUi(raw)); // stripUi copies, so the caller's objects are never frozen
    const npcs = {};
    for (const [id, n] of Object.entries(src.npcs?.npcs ?? {})) npcs[id] = buildNpc(n, id);

    const missions = orderMissions(Object.values(src.missions ?? {}).map(buildMission));
    const dialogues = [];
    for (const m of missions) {
        for (const [key, d] of Object.entries(src.missions[m.id].dialogues ?? {})) {
            dialogues.push(buildDialogue(d, dialogueGlobalId(m.id, key), m.id));
        }
    }
    return deepFreeze({
        npcs,
        flags: src.flags?.flags ?? {},
        factions: src.factions?.factions ?? {},
        missions,
        dialogues
    });
}
