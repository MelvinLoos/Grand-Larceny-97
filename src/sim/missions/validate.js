// @ts-check
import {
    CONDITION_TYPES,
    CUTSCENE_BEATS,
    CUTSCENE_FORBIDDEN,
    CUTSCENE_HANDOFF_EFFECTS,
    EASINGS,
    DIALOGUE_MODES,
    EFFECT_TYPES,
    ENTITY_KINDS,
    PED_AI_MODES,
    PED_ROLES,
    ID_RE,
    LOCATION_TYPES,
    MISSION_STATUS,
    MOODS,
    SCHEMA_VERSION,
    START_TRIGGERS,
    STEP_ARCHETYPES,
    STEP_COMMON_FIELDS,
    STEP_MODIFIERS
} from './schema.js';
import { inTimeWindow, nextTargets, unlockSummary } from './conditions.js';
import { VEHICLE_MODELS } from '../consequences/schema.js';
import { validateConsequences } from '../consequences/validate.js';

// --- CAMPAIGN VALIDATOR (pure) ---
// One validator for CI (scripts/missions-graph.mjs), the vitest suite and the Studio's POST /validate. It reads the raw
// JSON files exactly as they sit on disk (so `ui` blocks and typos are visible) and returns `Issue[]`. `path` is a JSON
// pointer into the campaign ("/missions/act1.pinkslip/steps/nodes/steal/at") so an editor can highlight the field.
//
//   raw   = { npcs, flags, factions, missions: { [id]: file } }       (the parsed files)
//   world = { spotIds, portraitKeys, handlerIds, mapSize, tileAt? }   (what only the game knows)
//           tileAt(tx, ty) -> { solid, walkable, drivable } | null    (optional: enables the placement warnings)

export const MAX_CHOICES = 4;
const isObj = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const esc = (/** @type {any} */ s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');
/** @param {...any} parts */
const ptr = (...parts) => '/' + parts.map(esc).join('/');

/**
 * @param {import('./types').RawCampaign} raw
 * @param {import('./types').ValidationWorld} world
 * @returns {import('./types').Issue[]}
 */
export function validateCampaign(raw, world) {
    /** @type {import('./types').Issue[]} */
    const issues = [];
    const err = (/** @type {string} */ code, /** @type {string} */ path, /** @type {string} */ message) =>
        issues.push({ severity: 'error', code, path, message });
    const warn = (/** @type {string} */ code, /** @type {string} */ path, /** @type {string} */ message) =>
        issues.push({ severity: 'warning', code, path, message });

    const npcs = raw.npcs?.npcs ?? {};
    const flags = raw.flags?.flags ?? {};
    const factions = raw.factions?.factions ?? {};
    const missions = raw.missions ?? {};
    const spots = new Set(world.spotIds);
    const missionIds = new Set(Object.keys(missions));
    const allDialogueIds = new Set();
    for (const [mid, m] of Object.entries(missions)) {
        for (const key of Object.keys(m.dialogues ?? {})) allDialogueIds.add(`${mid}.${key}`);
    }

    // ---- per-mission scope (set while a mission is being checked) --------------------------------------------------
    /** @type {{ id: string, live: boolean, dialogues: Set<string>, handles: Set<string>, steps: Set<string> } | null} */
    let M = null;
    const live = () => !!M && M.live;

    // ---- primitives ------------------------------------------------------------------------------------------------
    /** @param {any} f @param {any} v @param {string} path @param {string} name */
    function checkField(f, v, path, name) {
        const kind = f.kind;
        const wrong = (/** @type {string} */ what) => err('bad-type', path, `"${name}" must be ${what}`);
        switch (kind) {
            case 'str':
                if (typeof v !== 'string') wrong('a string');
                break;
            case 'num':
            case 'int':
                if (typeof v !== 'number' || !Number.isFinite(v)) return wrong('a number');
                if (kind === 'int' && !Number.isInteger(v)) return wrong('an integer');
                if (f.min !== undefined && v < f.min) err('out-of-range', path, `"${name}" must be >= ${f.min}`);
                if (f.max !== undefined && v > f.max) err('out-of-range', path, `"${name}" must be <= ${f.max}`);
                break;
            case 'bool':
                if (typeof v !== 'boolean') wrong('true or false');
                break;
            case 'hour':
                if (!Number.isInteger(v) || v < 0 || v > 23)
                    err('bad-hour', path, `"${name}" must be an integer hour 0..23`);
                break;
            case 'enum':
                if (!f.values.includes(v)) err('bad-enum', path, `"${name}" must be one of ${f.values.join(', ')}`);
                break;
            case 'loc':
                checkLoc(v, path);
                break;
            case 'cond':
                checkCond(v, path);
                break;
            case 'loc[]':
                if (!Array.isArray(v) || !v.length) return wrong('a non-empty list of locations');
                v.forEach((r, i) => checkLoc(r, `${path}/${i}`));
                break;
            case 'anchor':
                checkAnchor(v, path);
                break;
            case 'cond[]':
                if (!Array.isArray(v)) return wrong('a list');
                v.forEach((c, i) => checkCond(c, `${path}/${i}`));
                break;
            case 'effects':
                checkEffects(v, path);
                break;
            case 'npcId':
                if (typeof v !== 'string' || !npcs[v]) err('unknown-npc', path, `"${v}" is not a known NPC`);
                break;
            case 'vehicle':
                if (typeof v !== 'string' || !(world.vehicleModels ?? VEHICLE_MODELS).includes(v))
                    err('unknown-vehicle', path, `"${v}" is not a vehicle model`);
                break;
            case 'flagKey':
                if (typeof v !== 'string' || !flags[v]) err('unknown-flag', path, `flag "${v}" is not in flags.json`);
                break;
            case 'missionId':
                if (typeof v !== 'string' || !missionIds.has(v))
                    err('unknown-mission', path, `"${v}" is not a known mission`);
                break;
            case 'dialogueKey':
                if (!M?.dialogues.has(v))
                    err('unknown-dialogue', path, `"${v}" is not one of this mission's dialogues`);
                break;
            case 'handle':
                if (typeof v !== 'string' || !M?.handles.has(v))
                    err('unknown-handle', path, `"${v}" is not a spawned entity handle`);
                break;
            default:
                break;
        }
    }

    /** Checks `obj` against a descriptor `fields` table; `extra` = additional allowed keys. */
    function checkFields(
        /** @type {any} */ obj,
        /** @type {any} */ fields,
        /** @type {string} */ path,
        /** @type {string[]} */ extra
    ) {
        for (const [name, f] of Object.entries(fields)) {
            const v = obj[name];
            if (v === undefined) {
                if (f.req) err('missing-field', `${path}/${name}`, `missing required "${name}"`);
                continue;
            }
            checkField(f, v, `${path}/${name}`, name);
        }
        for (const k of Object.keys(obj)) {
            if (!(k in fields) && !extra.includes(k)) warn('unknown-field', `${path}/${k}`, `unknown field "${k}"`);
        }
    }

    /** @param {any} ref @param {string} path */
    function checkLoc(ref, path) {
        if (!isObj(ref)) return err('bad-location', path, 'a location must be an object');
        if ('radius' in ref) err('bare-radius', `${path}/radius`, 'use "radiusTiles" (a location radius is in tiles)');
        const t = LOCATION_TYPES[ref.type];
        if (!t) return err('bad-location', path, `unknown location type "${ref.type}"`);
        if (!t.implemented && live())
            err('unimplemented-location', path, `"${ref.type}" locations are not supported by the runtime yet`);
        const max = world.mapSize - 1;
        const tileOk = (/** @type {any} */ n) => Number.isInteger(n) && n >= 0 && n <= max;
        if (ref.type === 'landmark') {
            if (!spots.has(ref.id)) err('unknown-landmark', `${path}/id`, `landmark "${ref.id}" does not exist`);
        } else if (ref.type === 'tile') {
            for (const k of ['tx', 'ty']) {
                if (!tileOk(ref[k]))
                    err('tile-out-of-bounds', `${path}/${k}`, `"${k}" must be an integer tile 0..${max}`);
            }
            if (ref.radiusTiles !== undefined && !(typeof ref.radiusTiles === 'number' && ref.radiusTiles >= 0)) {
                err('bad-type', `${path}/radiusTiles`, '"radiusTiles" must be a number >= 0');
            }
            if (tileOk(ref.tx) && tileOk(ref.ty) && world.tileAt?.(ref.tx, ref.ty)?.solid)
                warn(
                    'loc-solid',
                    path,
                    `tile (${ref.tx}, ${ref.ty}) is water or a building: nothing can stand or drive there`
                );
        } else if (ref.type === 'rect') {
            for (const k of ['x0', 'y0', 'x1', 'y1']) {
                if (!tileOk(ref[k]))
                    err('tile-out-of-bounds', `${path}/${k}`, `"${k}" must be an integer tile 0..${max}`);
            }
            if (ref.x0 > ref.x1 || ref.y0 > ref.y1)
                err('bad-rect', path, 'rect corners must satisfy x0 <= x1 and y0 <= y1');
        } else if (ref.type === 'npc') {
            if (!npcs[ref.id]) err('unknown-npc', `${path}/id`, `"${ref.id}" is not a known NPC`);
        }
    }

    /** A cutscene anchor: "player", a spawn handle, or a LocationRef. @param {any} v @param {string} path */
    function checkAnchor(v, path) {
        if (typeof v === 'string') {
            if (v !== 'player' && !M?.handles.has(v))
                err('unknown-handle', path, `"${v}" is not "player" or a spawned entity handle`);
        } else checkLoc(v, path);
    }

    /**
     * Warns when something is placed on a tile that cannot hold it. Tile refs, and a rect's centre tile; a landmark has no
     * tile here, and a solid tile is already reported by `loc-solid`.
     * @param {any} ref @param {string} path @param {'walk' | 'drive'} use
     */
    function checkPlacement(ref, path, use) {
        if (!world.tileAt || !isObj(ref)) return;
        const tx = ref.type === 'tile' ? ref.tx : ref.type === 'rect' ? Math.floor((ref.x0 + ref.x1) / 2) : null;
        const ty = ref.type === 'tile' ? ref.ty : ref.type === 'rect' ? Math.floor((ref.y0 + ref.y1) / 2) : null;
        if (tx === null || !Number.isInteger(tx) || !Number.isInteger(ty)) return;
        const t = world.tileAt(tx, ty);
        if (!t || t.solid) return;
        if (use === 'drive' && !t.drivable)
            warn('spawn-undrivable', path, `a vehicle placed on tile (${tx}, ${ty}), which the player cannot drive on`);
        if (use === 'walk' && !t.walkable) warn('spawn-unwalkable', path, `tile (${tx}, ${ty}) cannot be walked on`);
    }

    /** @param {any} c @param {string} path */
    function checkCond(c, path) {
        if (!isObj(c)) return err('bad-condition', path, 'a condition must be an object');
        const d = CONDITION_TYPES[c.type];
        if (!d) return err('unknown-condition', `${path}/type`, `unknown condition "${c.type}"`);
        checkFields(c, d.fields, path, ['type']);
        if (c.type === 'time_window' && c.startHour === c.endHour) {
            warn('whole-day-window', path, 'startHour equals endHour: the window covers the whole day');
        }
        if (c.type === 'all' || c.type === 'any') return; // children already checked through the 'cond[]' field
        if (c.type === 'mission_param' && c.equals === undefined && c.min === undefined) {
            err('missing-field', path, 'mission_param needs "equals" or "min"');
        }
    }

    /** @param {any} list @param {string} path */
    function checkEffects(list, path) {
        if (!Array.isArray(list)) return err('bad-type', path, 'effects must be a list');
        list.forEach((e, i) => {
            const p = `${path}/${i}`;
            if (!isObj(e)) return err('bad-effect', p, 'an effect must be an object');
            const d = EFFECT_TYPES[e.type];
            if (!d) return err('unknown-effect', `${p}/type`, `unknown effect "${e.type}"`);
            if (!d.implemented && live())
                err('unimplemented-effect', p, `"${e.type}" is not supported by the runtime yet`);
            checkFields(e, d.fields, p, ['type']);
            if (e.type === 'mission_param' && e.value === undefined && e.delta === undefined) {
                err('missing-field', p, 'mission_param needs "value" or "delta"');
            }
            if (e.type === 'queue_call') {
                if (!allDialogueIds.has(e.dialogueId) && !M?.dialogues.has(e.dialogueId))
                    err('unknown-dialogue', `${p}/dialogueId`, `"${e.dialogueId}" is not a dialogue`);
                checkFields(
                    e.trigger,
                    {
                        afterDistanceTiles: { kind: 'num', min: 0, unit: 'tiles' },
                        minDelaySec: { kind: 'num', min: 0, unit: 'sec' }
                    },
                    `${p}/trigger`,
                    []
                );
            }
            if (e.type === 'spawn_entity') checkSpawnSpec(e, p);
            if (e.type === 'lift_bridge') {
                const ids = world.bridges ? world.bridges.map((b) => b.id) : null;
                if (typeof e.bridge === 'string' && (ids ? !ids.includes(e.bridge) : !/^bridge:\d+$/.test(e.bridge)))
                    err('unknown-bridge', `${p}/bridge`, `"${e.bridge}" is not a bridge id`);
            }
        });
    }

    /** Walks a `next`/`entry` value; `ownerOptional` unused for entry. */
    function checkNext(/** @type {any} */ next, /** @type {string} */ path) {
        if (next == null) return;
        if (typeof next === 'string') {
            if (!M?.steps.has(next)) err('unknown-step', path, `step "${next}" does not exist`);
            return;
        }
        if (!Array.isArray(next)) return err('bad-type', path, '"next" must be a step id, an edge list or null');
        next.forEach((e, i) => {
            const p = `${path}/${i}`;
            if (!isObj(e) || typeof e.to !== 'string') return err('bad-edge', p, 'an edge needs a "to" step id');
            if (!M?.steps.has(e.to)) err('unknown-step', `${p}/to`, `step "${e.to}" does not exist`);
            if (e.when !== undefined) checkCond(e.when, `${p}/when`);
        });
        const last = next[next.length - 1];
        if (next.length && last && last.when !== undefined) {
            err('edges-no-default', path, 'the last edge must have no "when", so some route always matches');
        }
    }

    // ---- registries ------------------------------------------------------------------------------------------------
    for (const [file, label] of /** @type {const} */ ([
        ['npcs', 'npcs'],
        ['flags', 'flags'],
        ['factions', 'factions']
    ])) {
        if (raw[file]?.schemaVersion !== SCHEMA_VERSION) {
            err(
                'bad-schema-version',
                ptr(label, 'schemaVersion'),
                `${label}.json must have schemaVersion ${SCHEMA_VERSION}`
            );
        }
    }
    for (const [id, f] of Object.entries(factions)) {
        if (!ID_RE.test(id)) err('bad-id', ptr('factions', id), `faction id "${id}" is not a valid id`);
        if (typeof f.name !== 'string' || !f.name)
            err('missing-field', ptr('factions', id, 'name'), 'faction needs a name');
    }
    for (const [key, f] of Object.entries(flags)) {
        if (f.type !== 'number') err('bad-type', ptr('flags', key, 'type'), 'flag type must be "number"');
        if (typeof f.default !== 'number')
            err('bad-type', ptr('flags', key, 'default'), 'flag default must be a number');
    }
    for (const [id, n] of Object.entries(npcs)) {
        const base = ptr('npcs', id);
        if (!ID_RE.test(id)) err('bad-id', base, `npc id "${id}" is not a valid id`);
        if (typeof n.name !== 'string' || !n.name) err('missing-field', `${base}/name`, 'npc needs a name');
        if (n.faction != null && !factions[n.faction])
            err('unknown-faction', `${base}/faction`, `"${n.faction}" is not a faction`);
        for (const m of n.moods ?? []) if (!MOODS.includes(m)) err('bad-mood', `${base}/moods`, `unknown mood "${m}"`);
        if (n.portrait != null && !world.portraitKeys[n.portrait]) {
            err('unknown-portrait', `${base}/portrait`, `no portrait art for key "${n.portrait}"`);
        }
        if (n.defaultLocation != null) checkLoc(n.defaultLocation, `${base}/defaultLocation`);
        const schedule = n.schedule ?? [];
        const covered = new Array(24).fill(0);
        schedule.forEach((s, i) => {
            const p = `${base}/schedule/${i}`;
            for (const k of ['startHour', 'endHour']) checkField({ kind: 'hour' }, s[k], `${p}/${k}`, k);
            if (s.location == null) err('missing-field', `${p}/location`, 'schedule entry needs a location');
            else checkLoc(s.location, `${p}/location`);
            if (s.when !== undefined) {
                // a conditional entry is a branch, not part of the unconditional day: it is left out of the overlap / gap check
                checkCond(s.when, `${p}/when`);
                return;
            }
            if (Number.isInteger(s.startHour) && Number.isInteger(s.endHour)) {
                for (let h = 0; h < 24; h++) if (inTimeWindow(h, s.startHour, s.endHour)) covered[h]++;
            }
        });
        if (schedule.some((/** @type {any} */ s) => s.when === undefined)) {
            if (covered.some((c) => c > 1)) err('schedule-overlap', `${base}/schedule`, 'schedule entries overlap');
            if (covered.some((c) => c === 0)) {
                warn(
                    'schedule-gap',
                    `${base}/schedule`,
                    'schedule leaves hours uncovered; defaultLocation applies there'
                );
            }
        }
    }

    // ---- missions --------------------------------------------------------------------------------------------------
    for (const [fileId, m] of Object.entries(missions)) {
        const base = ptr('missions', fileId);
        if (m.schemaVersion !== SCHEMA_VERSION)
            err('bad-schema-version', `${base}/schemaVersion`, `schemaVersion must be ${SCHEMA_VERSION}`);
        if (m.id !== fileId) err('id-mismatch', `${base}/id`, `file is ${fileId}.json but id is "${m.id}"`);
        if (!ID_RE.test(fileId)) err('bad-id', base, `mission id "${fileId}" is not a valid id`);
        if (typeof m.title !== 'string' || !m.title) err('missing-field', `${base}/title`, 'mission needs a title');
        if (m.status !== undefined && !MISSION_STATUS.includes(m.status)) {
            err('bad-enum', `${base}/status`, `status must be one of ${MISSION_STATUS.join(', ')}`);
        }
        if (m.act !== undefined && !(Number.isInteger(m.act) && m.act >= 1))
            err('bad-type', `${base}/act`, '"act" must be an integer >= 1');
        if (!npcs[m.giverId]) err('unknown-npc', `${base}/giverId`, `giver "${m.giverId}" is not a known NPC`);

        const nodes = m.steps?.nodes ?? {};
        const dialogues = m.dialogues ?? {};
        const handles = new Set();
        for (const s of Object.values(nodes))
            for (const h of Object.keys(isObj(s.spawn) ? s.spawn : {})) handles.add(h);
        // a spawn_entity effect (a step's onStart, a dialogue choice, a reward) also names a handle
        const scan = (/** @type {any} */ v) => {
            if (Array.isArray(v)) v.forEach(scan);
            else if (isObj(v)) {
                if (v.type === 'spawn_entity' && typeof v.handle === 'string') handles.add(v.handle);
                Object.values(v).forEach(scan);
            }
        };
        scan(nodes);
        scan(dialogues);
        scan(m.rewards);
        M = {
            id: fileId,
            live: (m.status ?? 'live') === 'live',
            dialogues: new Set(Object.keys(dialogues)),
            handles,
            steps: new Set(Object.keys(nodes))
        };

        // start trigger
        const t = m.startTrigger;
        if (!isObj(t) || !START_TRIGGERS.includes(t.type)) {
            err('bad-trigger', `${base}/startTrigger`, `startTrigger.type must be one of ${START_TRIGGERS.join(', ')}`);
        } else if (t.type === 'payphone') {
            if (t.at?.type !== 'landmark')
                err(
                    'payphone-needs-landmark',
                    `${base}/startTrigger/at`,
                    'a payphone trigger needs a landmark location'
                );
            else checkLoc(t.at, `${base}/startTrigger/at`);
        } else if (t.type === 'auto_chain') {
            if (!missionIds.has(t.after))
                err('unknown-mission', `${base}/startTrigger/after`, `"${t.after}" is not a known mission`);
            else if (
                ![...unlockSummary(m.unlockConditions).requires, ...unlockSummary(m.unlockConditions).anyOf].includes(
                    t.after
                )
            ) {
                err(
                    'chain-not-required',
                    `${base}/startTrigger/after`,
                    `auto-chain after "${t.after}" is not part of the unlock conditions`
                );
            }
        } else if (t.type === 'npc') {
            if (!npcs[t.npcId]) err('unknown-npc', `${base}/startTrigger/npcId`, `"${t.npcId}" is not a known NPC`);
            else if (!t.at && !npcs[t.npcId].defaultLocation) {
                err(
                    'npc-trigger-no-location',
                    `${base}/startTrigger`,
                    'an npc trigger needs "at" or the npc needs a defaultLocation'
                );
            }
            if (t.at) checkLoc(t.at, `${base}/startTrigger/at`);
        }

        if (m.unlockConditions !== undefined) checkCond(m.unlockConditions, `${base}/unlockConditions`);

        for (const k of ['briefing', 'retryIntro']) {
            if (m[k] != null && !M.dialogues.has(m[k]))
                err('unknown-dialogue', `${base}/${k}`, `"${m[k]}" is not one of this mission's dialogues`);
        }

        const rw = m.rewards ?? {};
        for (const k of ['cash', 'score']) {
            if (rw[k] !== undefined) checkField({ kind: 'num', min: 0 }, rw[k], `${base}/rewards/${k}`, k);
        }
        if (rw.effects !== undefined) checkEffects(rw.effects, `${base}/rewards/effects`);

        // steps
        const stepIds = Object.keys(nodes);
        if (!stepIds.length) err('no-steps', `${base}/steps/nodes`, 'a mission needs at least one step');
        if (stepIds.length && m.steps?.entry == null)
            err('no-entry', `${base}/steps/entry`, 'a mission with steps needs an entry');
        checkNext(m.steps?.entry, `${base}/steps/entry`);
        for (const [sid, s] of Object.entries(nodes)) checkStep(m, sid, s, `${base}/steps/nodes/${esc(sid)}`);
        checkStepGraph(m, base);

        // dialogues
        for (const [key, d] of Object.entries(dialogues)) checkDialogue(key, d, `${base}/dialogues/${esc(key)}`);
        M = null;
    }

    function checkStep(
        /** @type {any} */ m,
        /** @type {string} */ sid,
        /** @type {any} */ s,
        /** @type {string} */ path
    ) {
        if (!ID_RE.test(sid)) err('bad-id', path, `step id "${sid}" is not a valid id`);
        if (!isObj(s)) return err('bad-step', path, 'a step must be an object');
        const d = STEP_ARCHETYPES[s.type];
        if (!d) return err('unknown-step-type', `${path}/type`, `unknown step type "${s.type}"`);
        if (!d.implemented && live())
            err('unimplemented-step', `${path}/type`, `"${s.type}" is not supported by the runtime yet`);
        if ('radius' in s) err('bare-radius', `${path}/radius`, 'use "radiusPx" (a step radius is in pixels)');
        if ('minDist' in s) err('bare-radius', `${path}/minDist`, 'use "minDistPx" (pixels)');
        const fields = { ...STEP_COMMON_FIELDS, ...STEP_MODIFIERS, ...d.fields };
        checkFields(s, fields, path, ['type']);
        if (s.type === 'pickup_item' || s.type === 'answer_payphone') checkPlacement(s.at, `${path}/at`, 'walk');
        if (s.type === 'custom' && !world.handlerIds.includes(s.handlerId)) {
            err('unknown-handler', `${path}/handlerId`, `no custom handler "${s.handlerId}"`);
        }
        if ((s.type === 'follow_npc' || s.type === 'escort') && !s.npcId && !s.target)
            err('missing-field', path, `${s.type} needs an "npcId" or a spawned "target" ped`);
        if (s.type === 'cutscene') checkCutscene(m, sid, s, path);
        checkNext(s.next, `${path}/next`);
        if (s.onFail != null) {
            if (typeof s.onFail !== 'string' || !M?.steps.has(s.onFail))
                err('unknown-step', `${path}/onFail`, `step "${s.onFail}" does not exist`);
            if (!s.optional)
                warn('onfail-not-optional', `${path}/onFail`, 'onFail is only followed when the step is "optional"');
        }
        if (s.failIf !== undefined) {
            if (!isObj(s.failIf)) err('bad-type', `${path}/failIf`, 'failIf must be an object');
            else {
                for (const k of Object.keys(s.failIf)) {
                    if (k !== 'targetDestroyed')
                        warn('unknown-field', `${path}/failIf/${k}`, `unknown failIf key "${k}"`);
                }
            }
        }
        if (s.spawn != null) {
            if (!isObj(s.spawn)) return err('bad-type', `${path}/spawn`, 'spawn must map handle -> spec');
            for (const [h, spec] of Object.entries(s.spawn)) {
                const p = `${path}/spawn/${esc(h)}`;
                if (!ID_RE.test(h)) err('bad-id', p, `handle "${h}" is not a valid id`);
                if (!isObj(spec)) {
                    err('bad-type', p, 'a spawn spec must be an object');
                    continue;
                }
                if ('spot' in spec || 'type' in spec) err('bad-field', p, 'use { entity, model, at } (see schema.js)');
                checkFields(
                    spec,
                    {
                        entity: { kind: 'enum', values: ENTITY_KINDS, req: true },
                        model: { kind: 'str', req: true },
                        at: { kind: 'loc', req: true },
                        color: { kind: 'str' },
                        towable: { kind: 'bool' },
                        angle: { kind: 'num' },
                        aiMode: { kind: 'str' },
                        route: { kind: 'json' },
                        atHour: { kind: 'hour' }
                    },
                    p,
                    []
                );
                checkSpawnSpec(spec, p);
            }
        }
    }

    // ---- cutscene (Phase 7) ----------------------------------------------------------------------------------------
    /** Which entity kind a handle names anywhere in the mission ('vehicle' | 'ped'), or null. @param {any} m @param {string} h */
    function handleKind(m, h) {
        let kind = null;
        const walk = (/** @type {any} */ v) => {
            if (Array.isArray(v)) return v.forEach(walk);
            if (!isObj(v)) return;
            if (v.type === 'spawn_entity' && v.handle === h) kind = v.entity;
            Object.values(v).forEach(walk);
        };
        for (const s of Object.values(m.steps?.nodes ?? {})) {
            if (isObj(s.spawn) && isObj(s.spawn[h])) kind = s.spawn[h].entity;
        }
        walk(m.steps?.nodes);
        walk(m.dialogues);
        walk(m.rewards);
        return kind;
    }

    /** @param {any} ref @param {string} path @param {'walk'|'drive'} use @param {string} code */
    function cutPlacement(ref, path, use, code) {
        if (!world.tileAt || !isObj(ref) || ref.type !== 'tile') return;
        const t = world.tileAt(ref.tx, ref.ty);
        if (!t || t.solid) return;
        if (use === 'drive' && !t.drivable) warn(code, path, `tile (${ref.tx}, ${ref.ty}) is not drivable`);
        if (use === 'walk' && !t.walkable) warn(code, path, `tile (${ref.tx}, ${ref.ty}) cannot be walked on`);
    }

    /** @param {any} m @param {string} sid @param {any} s @param {string} path */
    function checkCutscene(m, sid, s, path) {
        const dur = typeof s.durationSec === 'number' ? s.durationSec : NaN;
        for (const k of CUTSCENE_FORBIDDEN) {
            if (k in s) err('cutscene-modifier', `${path}/${k}`, `a cutscene cannot carry "${k}": it never fails`);
        }
        if (Number.isFinite(dur) && (dur < 0.5 || dur > 90))
            err('cutscene-duration', `${path}/durationSec`, 'durationSec must be 0.5..90');
        if (dur > 30)
            warn('cutscene-long', `${path}/durationSec`, 'a cutscene longer than 30 s is a long time to wait');
        const inTime = (/** @type {any} */ t, /** @type {string} */ p) => {
            if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || (Number.isFinite(dur) && t > dur))
                err('cutscene-bad-time', p, `atSec must be a number within 0..durationSec (${dur})`);
        };

        // camera keyframes
        const cam = s.camera ?? [];
        if (!Array.isArray(cam)) err('bad-type', `${path}/camera`, 'camera must be a list of keyframes');
        else {
            if (!cam.length)
                warn('cutscene-no-camera', `${path}/camera`, 'no camera keyframes: the camera stays on the player');
            let prev = -Infinity;
            cam.forEach((k, i) => {
                const p = `${path}/camera/${i}`;
                if (!isObj(k)) return err('bad-type', p, 'a keyframe must be an object');
                inTime(k.atSec, `${p}/atSec`);
                if (typeof k.atSec === 'number') {
                    if (k.atSec < prev) err('cutscene-camera-order', `${p}/atSec`, 'keyframes must be in time order');
                    prev = k.atSec;
                }
                if (k.target === undefined) err('missing-field', `${p}/target`, 'missing required "target"');
                else checkAnchor(k.target, `${p}/target`);
                if (k.zoom !== undefined && k.zoom !== 'auto' && !(typeof k.zoom === 'number' && k.zoom > 0))
                    err('bad-type', `${p}/zoom`, 'zoom must be a positive number or "auto"');
                if (k.ease !== undefined && !EASINGS.includes(k.ease))
                    err('cutscene-bad-ease', `${p}/ease`, `ease must be one of ${EASINGS.join(', ')}`);
                if (k.cut !== undefined && typeof k.cut !== 'boolean')
                    err('bad-type', `${p}/cut`, '"cut" must be true or false');
            });
        }

        if (s.suppress !== undefined) {
            if (!isObj(s.suppress)) err('bad-type', `${path}/suppress`, 'suppress must be an object');
            else {
                if (s.suppress.trafficRadiusPx !== undefined)
                    checkField(
                        { kind: 'num', min: 0 },
                        s.suppress.trafficRadiusPx,
                        `${path}/suppress/trafficRadiusPx`,
                        'trafficRadiusPx'
                    );
                if (s.suppress.center !== undefined) checkAnchor(s.suppress.center, `${path}/suppress/center`);
            }
        }

        // beats
        const beats = s.beats ?? [];
        /** @type {Record<string, number>} */
        const spawnedAt = {}; // handle -> atSec of the beat that spawns it (this step only)
        const driveStarts = new Set();
        /** @type {Record<string, any>} */
        const lastDrive = {};
        if (!Array.isArray(beats)) err('bad-type', `${path}/beats`, 'beats must be a list');
        else {
            beats.forEach((b, i) => {
                if (isObj(b) && b.type === 'effects' && Array.isArray(b.effects))
                    for (const e of b.effects)
                        if (isObj(e) && e.type === 'spawn_entity' && typeof e.handle === 'string')
                            spawnedAt[e.handle] = Math.min(spawnedAt[e.handle] ?? Infinity, b.atSec ?? 0);
            });
            beats.forEach((b, i) => {
                const p = `${path}/beats/${i}`;
                if (!isObj(b)) return err('bad-type', p, 'a beat must be an object');
                const d = CUTSCENE_BEATS[b.type];
                if (!d) return err('cutscene-unknown-beat', `${p}/type`, `unknown beat "${b.type}"`);
                inTime(b.atSec, `${p}/atSec`);
                checkFields(b, { atSec: { kind: 'num', req: true }, ...d.fields }, p, ['type']);
                const early = (/** @type {any} */ h, /** @type {string} */ hp) => {
                    if (
                        typeof h === 'string' &&
                        h in spawnedAt &&
                        typeof b.atSec === 'number' &&
                        b.atSec < spawnedAt[h]
                    )
                        err('cutscene-handle-early', hp, `"${h}" is not spawned until ${spawnedAt[h]}s`);
                };
                for (const k of ['handle', 'from', 'at']) if (typeof b[k] === 'string') early(b[k], `${p}/${k}`);
                const wantKind = { drive: 'vehicle', seat_player: 'vehicle', walk: 'ped' }[
                    /** @type {'drive'} */ (b.type)
                ];
                if (wantKind && typeof b.handle === 'string' && M?.handles.has(b.handle)) {
                    const k = handleKind(m, b.handle);
                    if (k && k !== wantKind)
                        err(
                            'cutscene-handle-kind',
                            `${p}/handle`,
                            `"${b.type}" needs a ${wantKind}, but "${b.handle}" is a ${k}`
                        );
                }
                if (b.type === 'drive' && typeof b.handle === 'string') {
                    const key = `${b.handle}@${b.atSec}`;
                    if (driveStarts.has(key))
                        err('cutscene-drive-overlap', p, `"${b.handle}" already has a drive starting at ${b.atSec}s`);
                    driveStarts.add(key);
                    lastDrive[b.handle] = b;
                }
                if ((b.type === 'drive' || b.type === 'walk') && Array.isArray(b.path)) {
                    const use = b.type === 'drive' ? 'drive' : 'walk';
                    b.path.forEach((r, j) =>
                        cutPlacement(
                            r,
                            `${p}/path/${j}`,
                            use,
                            use === 'drive' ? 'cutscene-path-undrivable' : 'cutscene-path-unwalkable'
                        )
                    );
                }
                if (b.type === 'effects' && Array.isArray(b.effects)) {
                    b.effects.forEach((e, j) => {
                        if (!isObj(e)) return;
                        const ep = `${p}/effects/${j}`;
                        if (e.type === 'spawn_entity' && e.atHour !== undefined)
                            err('cutscene-scheduled-spawn', `${ep}/atHour`, 'atHour is meaningless inside a cutscene');
                        if (CUTSCENE_HANDOFF_EFFECTS.includes(e.type))
                            warn(
                                'cutscene-retry-effect',
                                ep,
                                `"${e.type}" in a beat is skipped by a retry tail: move it to handoff.effects`
                            );
                    });
                }
            });
        }

        // hand-off
        const h = s.handoff;
        if (h !== undefined) {
            if (!isObj(h)) err('bad-type', `${path}/handoff`, 'handoff must be an object');
            else {
                checkFields(
                    h,
                    {
                        player: { kind: 'handle' },
                        rolling: { kind: 'bool' },
                        effects: { kind: 'effects' },
                        retry: { kind: 'json' }
                    },
                    `${path}/handoff`,
                    []
                );
                if (h.retry !== undefined) {
                    if (!isObj(h.retry)) err('bad-type', `${path}/handoff/retry`, 'retry must be an object');
                    else if (h.retry.tailSec !== undefined)
                        checkField(
                            { kind: 'num', min: 0, max: 30 },
                            h.retry.tailSec,
                            `${path}/handoff/retry/tailSec`,
                            'tailSec'
                        );
                }
                if (typeof h.player === 'string') {
                    const last = lastDrive[h.player];
                    if (h.rolling !== false && (!last || last.then === 'stop' || last.then === undefined))
                        warn(
                            'cutscene-handoff-stopped',
                            `${path}/handoff/rolling`,
                            `"${h.player}" never drives on at the end, so a rolling hand-off hands over a stopped car`
                        );
                    const end = last?.path?.[last.path.length - 1];
                    cutPlacement(end, `${path}/handoff/player`, 'drive', 'cutscene-handoff-solid');
                }
            }
        }
        // a retry tail re-enters the step: an edge that tests a knob a beat may have set routes differently
        const edges = Array.isArray(s.next) ? s.next : [];
        const usesParam = (/** @type {any} */ c) =>
            isObj(c) &&
            (c.type === 'mission_param' || (Array.isArray(c.of) && c.of.some(usesParam)) || usesParam(c.cond));
        edges.forEach((e, i) => {
            if (isObj(e) && usesParam(e.when))
                warn(
                    'cutscene-retry-route',
                    `${path}/next/${i}/when`,
                    'a mission_param edge after a cutscene can route differently on a retry tail'
                );
        });
        void sid;
    }

    /** Ped specs: `model` is a role, `aiMode` one of PED_AI_MODES, `route` a list of locations. @param {any} spec @param {string} p */
    function checkSpawnSpec(spec, p) {
        if (spec.entity === 'vehicle' || spec.entity === 'ped')
            checkPlacement(spec.at, `${p}/at`, spec.entity === 'vehicle' ? 'drive' : 'walk');
        if (spec.entity !== 'ped') return;
        if (typeof spec.model === 'string' && !PED_ROLES.includes(spec.model))
            err('bad-enum', `${p}/model`, `a ped's model is its role: ${PED_ROLES.join(', ')}`);
        if (spec.aiMode !== undefined && !PED_AI_MODES.includes(spec.aiMode))
            err('bad-enum', `${p}/aiMode`, `a ped's aiMode must be one of ${PED_AI_MODES.join(', ')}`);
        if (spec.route !== undefined) {
            if (!Array.isArray(spec.route)) err('bad-type', `${p}/route`, 'route must be a list of locations');
            else spec.route.forEach((r, i) => checkLoc(r, `${p}/route/${i}`));
        }
        if (spec.aiMode === 'route' && !spec.route?.length)
            warn('empty-route', `${p}/route`, 'a "route" ped with no route stands still (follow_npc gives it one)');
    }

    function checkStepGraph(/** @type {any} */ m, /** @type {string} */ base) {
        const nodes = m.steps?.nodes ?? {};
        const succ = (/** @type {string} */ id) => {
            const s = nodes[id];
            return s ? [...nextTargets(s.next), ...(s.onFail ? [s.onFail] : [])].filter((x) => nodes[x]) : [];
        };
        const seen = new Set();
        const queue = nextTargets(m.steps?.entry).filter((x) => nodes[x]);
        while (queue.length) {
            const id = /** @type {string} */ (queue.shift());
            if (seen.has(id)) continue;
            seen.add(id);
            queue.push(...succ(id));
        }
        for (const id of Object.keys(nodes)) {
            if (!seen.has(id))
                err('unreachable-step', `${base}/steps/nodes/${esc(id)}`, `step "${id}" is unreachable from the entry`);
        }
        const state = new Map();
        const visit = (/** @type {string} */ id, /** @type {string[]} */ stack) => {
            if (state.get(id) === 2) return;
            if (state.get(id) === 1)
                return err(
                    'step-cycle',
                    `${base}/steps/nodes/${esc(id)}`,
                    `step cycle: ${[...stack, id].join(' -> ')}`
                );
            state.set(id, 1);
            for (const n of succ(id)) visit(n, [...stack, id]);
            state.set(id, 2);
        };
        for (const id of nextTargets(m.steps?.entry)) if (nodes[id]) visit(id, []);
    }

    function checkDialogue(/** @type {string} */ key, /** @type {any} */ d, /** @type {string} */ path) {
        if (!ID_RE.test(key)) err('bad-id', path, `dialogue key "${key}" is not a valid id`);
        if (d.mode !== undefined && !DIALOGUE_MODES.includes(d.mode))
            err('bad-enum', `${path}/mode`, `mode must be one of ${DIALOGUE_MODES.join(', ')}`);
        const nodes = d.nodes ?? {};
        const ids = Object.keys(nodes);
        if (!ids.length) err('empty-graph', `${path}/nodes`, 'a dialogue needs at least one node');
        const entry = d.entry ?? ids[0];
        if (ids.length && !nodes[entry]) err('unknown-node', `${path}/entry`, `entry "${entry}" is not a node`);
        for (const [id, node] of Object.entries(nodes)) {
            const np = `${path}/nodes/${esc(id)}`;
            if (!ID_RE.test(id)) err('bad-id', np, `node id "${id}" is not a valid id`);
            const speaker = npcs[node.speaker];
            if (!speaker) err('unknown-npc', `${np}/speaker`, `speaker "${node.speaker}" is not a known NPC`);
            if (node.mood !== undefined && !MOODS.includes(node.mood))
                err('bad-enum', `${np}/mood`, `mood "${node.mood}" is invalid`);
            if (
                speaker?.portrait &&
                node.mood &&
                world.portraitKeys[speaker.portrait] &&
                !world.portraitKeys[speaker.portrait].includes(node.mood)
            ) {
                warn('portrait-mood-missing', `${np}/mood`, `portrait "${speaker.portrait}" has no "${node.mood}" art`);
            }
            const choices = node.choices ?? [];
            if (choices.length > MAX_CHOICES)
                err('too-many-choices', `${np}/choices`, `${choices.length} choices (max ${MAX_CHOICES})`);
            if (!(node.lines ?? []).length && !choices.length)
                err('empty-node', np, 'node has no lines and no choices');
            choices.forEach((c, i) => {
                const cp = `${np}/choices/${i}`;
                if ('goto' in c) err('goto-removed', `${cp}/goto`, 'use "next" instead of "goto"');
                if (typeof c.label !== 'string' || !c.label)
                    err('missing-label', `${cp}/label`, 'choice needs a label');
                const target = c.next ?? node.next;
                if (target && !nodes[target])
                    err('unknown-node', `${cp}/next`, `choice points at unknown node "${target}"`);
                if (c.when !== undefined) checkCond(c.when, `${cp}/when`);
                if (c.effects !== undefined) checkEffects(c.effects, `${cp}/effects`);
            });
            if (node.next && !nodes[node.next])
                err('unknown-node', `${np}/next`, `next points at unknown node "${node.next}"`);
            if (node.effects !== undefined) checkEffects(node.effects, `${np}/effects`);
        }
        const seen = new Set();
        const walk = (/** @type {string} */ id) => {
            if (!id || seen.has(id) || !nodes[id]) return;
            seen.add(id);
            const n = nodes[id];
            walk(n.next);
            for (const c of n.choices ?? []) walk(c.next ?? n.next);
        };
        walk(entry);
        for (const id of ids) {
            if (!seen.has(id))
                err('unreachable-node', `${path}/nodes/${esc(id)}`, `node "${id}" is unreachable from "${entry}"`);
        }
    }

    // ---- campaign graph --------------------------------------------------------------------------------------------
    const state = new Map();
    const deps = (/** @type {string} */ id) => {
        const m = missions[id];
        if (!m) return [];
        const u = unlockSummary(m.unlockConditions);
        const d = [...u.requires, ...u.anyOf];
        if (m.startTrigger?.type === 'auto_chain') d.push(m.startTrigger.after);
        return d.filter((x) => missions[x]);
    };
    const visit = (/** @type {string} */ id, /** @type {string[]} */ stack) => {
        if (state.get(id) === 2) return;
        if (state.get(id) === 1)
            return err('unlock-cycle', ptr('missions', id), `unlock cycle: ${[...stack, id].join(' -> ')}`);
        state.set(id, 1);
        for (const d of deps(id)) visit(d, [...stack, id]);
        state.set(id, 2);
    };
    for (const id of Object.keys(missions)) visit(id, []);

    // ---- world.json / favors.json (consequences) ---------------------------------------------------------------------
    validateConsequences({ raw, world, err, warn, checkFields });

    return issues;
}
