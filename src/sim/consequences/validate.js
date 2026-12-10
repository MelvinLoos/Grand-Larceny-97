// @ts-check
// --- WORLD & FAVOR VALIDATION (pure) ---
// The consequence half of validateCampaign (src/sim/missions/validate.js). It runs inside that function so it shares its
// primitives (`err`, `warn`, `checkFields`, `checkCond`) and its issue list, and so CI, the Studio's POST /validate and the
// MCP server all report the same things. `raw.world` / `raw.favors` are optional: absent files skip their checks.

import { evalCondition } from '../missions/conditions.js';
import { conditionRefs, nonStoryTypes, patchTileVerdict } from './evaluate.js';
import {
    BOROUGHS,
    CHECKPOINT_SCANS,
    CURFEW_FIELDS,
    FAVORS_SCHEMA_VERSION,
    FAVOR_ACTIONS,
    FAVOR_FIELDS,
    FAVOR_PASSIVES,
    PATCH_DECALS,
    PATCH_MODES,
    SERVICE_KINDS,
    SERVICE_MODES_BY_KIND,
    SHOP_ITEM_KEYS,
    WORLD_COLLECTIONS,
    WORLD_FIELDS,
    WORLD_SCHEMA_VERSION
} from './schema.js';

const isObj = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const esc = (/** @type {any} */ s) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');
const ptr = (/** @type {...any} */ ...parts) => '/' + parts.map(esc).join('/');
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/** Every `set_flag` key written anywhere in the missions (rewards, steps, dialogue nodes and choices). */
export function flagsEverSet(/** @type {any} */ missions) {
    const out = new Set();
    const walk = (/** @type {any} */ v) => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!isObj(v)) return;
        if (v.type === 'set_flag' && typeof v.key === 'string') out.add(v.key);
        for (const x of Object.values(v)) walk(x);
    };
    walk(missions);
    return out;
}

/**
 * @param {{
 *   raw: any, world: any,
 *   err: (code:string, path:string, msg:string) => void,
 *   warn: (code:string, path:string, msg:string) => void,
 *   checkFields: (obj:any, fields:any, path:string, extra:string[]) => void,
 * }} h
 */
export function validateConsequences({ raw, world, err, warn, checkFields }) {
    const W = raw.world;
    const F = raw.favors;
    if (!W && !F) return;
    const npcs = raw.npcs?.npcs ?? {};
    const missions = raw.missions ?? {};
    const everSet = flagsEverSet(missions);

    const services = new Map((world.services ?? []).map((/** @type {any} */ s) => [s.id, s]));
    const compounds = new Set((world.compounds ?? []).map((/** @type {any} */ c) => c.id));
    const bridges = new Set((world.bridges ?? []).map((/** @type {any} */ b) => b.id));
    const lots = new Set((world.lots ?? []).map((/** @type {any} */ l) => l.id));
    const phones = new Set((world.payphones ?? []).map((/** @type {any} */ p) => p.id));
    const haveCatalogue = !!world.services;

    // the world as it is before the player has done anything
    const startCtx = { done: () => false, flags: {}, rep: {}, cash: 0, hour: null };
    // the most generous world the story could ever produce: every flag that is ever set, every mission done
    const bestCtx = {
        done: (/** @type {string} */ id) => !!missions[id],
        flags: Object.fromEntries([...everSet].map((k) => [k, 1])),
        rep: new Proxy({}, { get: () => 999 }),
        cash: 1e9,
        hour: 12
    };

    /** Reference checks shared by every condition in these files. */
    function checkWhen(
        /** @type {any} */ cond,
        /** @type {string} */ path,
        /** @type {{storyOnly?: boolean, label: string, startOk?: boolean}} */ o
    ) {
        // the shape itself was already checked through the field table (kind 'cond'); this is the semantic part
        if (cond === undefined) return;
        if (o.storyOnly) {
            const bad = [...new Set(nonStoryTypes(cond))];
            if (bad.length)
                err(
                    'patch-time-gated',
                    path,
                    `${o.label}: ${bad.join(', ')} changes without a story event, so the world would go stale; use flag, mission_completed or respect`
                );
        }
        for (const r of conditionRefs(cond)) {
            if (r.kind === 'flag' && r.polarity === 1 && raw.flags?.flags?.[r.key] && !everSet.has(r.key))
                warn(
                    'rule-flag-never-set',
                    path,
                    `${o.label} needs flag "${r.key}", which no mission or dialogue ever sets`
                );
        }
        if (!o.startOk) {
            try {
                if (evalCondition(cond, startCtx))
                    warn(
                        'active-at-start',
                        path,
                        `${o.label} is already active in a new game: it would change the world before any story event`
                    );
            } catch {
                /* a malformed condition is reported by checkCond */
            }
        }
    }

    const rectOf = (/** @type {any} */ r, /** @type {string} */ path) => {
        const ok = isObj(r) && ['x0', 'y0', 'x1', 'y1'].every((k) => Number.isInteger(r[k]));
        if (!ok) {
            err('bad-rect', path, 'a rect needs integer x0, y0, x1, y1');
            return null;
        }
        if (r.x0 > r.x1 || r.y0 > r.y1) {
            err('bad-rect', path, 'rect corners must satisfy x0 <= x1 and y0 <= y1');
            return null;
        }
        if (r.x0 < 0 || r.y0 < 0 || r.x1 >= world.mapSize || r.y1 >= world.mapSize) {
            err('patch-out-of-bounds', path, `rect is outside the ${world.mapSize}x${world.mapSize} map`);
            return null;
        }
        return /** @type {{x0:number,y0:number,x1:number,y1:number}} */ (r);
    };
    const listOf = (
        /** @type {any} */ v,
        /** @type {string} */ path,
        /** @type {string[]} */ allowed,
        /** @type {string} */ code,
        /** @type {string} */ what
    ) => {
        if (!Array.isArray(v)) return err('bad-type', path, `${what} must be a list`);
        v.forEach((x, i) => {
            if (!allowed.includes(x))
                err(code, `${path}/${i}`, `"${x}" is not a valid ${what} (${allowed.join(', ')})`);
        });
    };

    // ---- world.json -----------------------------------------------------------------------------------------------
    if (W) {
        if (W.schemaVersion !== WORLD_SCHEMA_VERSION)
            err(
                'bad-schema-version',
                ptr('world', 'schemaVersion'),
                `world.json schemaVersion must be ${WORLD_SCHEMA_VERSION}`
            );
        for (const col of WORLD_COLLECTIONS) {
            if (W[col] !== undefined && !isObj(W[col]))
                err('bad-world-file', ptr('world', col), `"${col}" must be an object keyed by rule id`);
        }
        const each = (/** @type {string} */ col) => Object.entries(isObj(W[col]) ? W[col] : {});

        for (const [id, r] of each('boroughRules')) {
            const base = ptr('world', 'boroughRules', id);
            if (!ID_RE.test(id)) err('bad-id', base, `rule id "${id}" is not a valid id`);
            if (!isObj(r)) {
                err('bad-world-file', base, 'a rule must be an object');
                continue;
            }
            checkFields(r, WORLD_FIELDS.boroughRules, base, []);
            checkWhen(r.when, `${base}/when`, { label: `borough rule "${id}"` });
            if (r.curfew != null) {
                if (!isObj(r.curfew)) err('bad-type', `${base}/curfew`, '"curfew" must be an object');
                else {
                    checkFields(r.curfew, CURFEW_FIELDS, `${base}/curfew`, []);
                    if (!conditionRefs(r.when).some((x) => x.kind === 'time'))
                        warn('curfew-without-time', `${base}/when`, 'a curfew without a time_window applies all day');
                }
            }
        }

        for (const [id, r] of each('serviceRules')) {
            const base = ptr('world', 'serviceRules', id);
            if (!ID_RE.test(id)) err('bad-id', base, `rule id "${id}" is not a valid id`);
            if (!isObj(r)) {
                err('bad-world-file', base, 'a rule must be an object');
                continue;
            }
            checkFields(r, WORLD_FIELDS.serviceRules, base, []);
            checkWhen(r.when, `${base}/when`, { label: `service rule "${id}"` });
            const t = r.target;
            /** @type {string|null} */
            let kind = null;
            if (!isObj(t)) err('bad-type', `${base}/target`, '"target" must be { id } or { kind, borough? }');
            else if (t.id !== undefined) {
                const s = services.get(t.id);
                if (haveCatalogue && !s)
                    err(
                        'unknown-service',
                        `${base}/target/id`,
                        `"${t.id}" is not a service (see studio://world/consequences)`
                    );
                kind = s?.kind ?? null;
            } else {
                if (!SERVICE_KINDS.includes(t.kind))
                    err('bad-enum', `${base}/target/kind`, `"kind" must be one of ${SERVICE_KINDS.join(', ')}`);
                else kind = t.kind;
                if (t.borough !== undefined && ![...BOROUGHS, 'all'].includes(t.borough))
                    err('unknown-borough', `${base}/target/borough`, `"${t.borough}" is not a borough`);
            }
            if (
                kind &&
                r.mode &&
                !SERVICE_MODES_BY_KIND[/** @type {keyof typeof SERVICE_MODES_BY_KIND} */ (kind)]?.includes(r.mode)
            )
                err(
                    'bad-service-mode',
                    `${base}/mode`,
                    `a ${kind} service cannot be "${r.mode}" (use ${SERVICE_MODES_BY_KIND[/** @type {keyof typeof SERVICE_MODES_BY_KIND} */ (kind)]?.join(' or ')})`
                );
            for (const k of ['lockedItems', 'unlockedItems']) {
                if (r[k] !== undefined) listOf(r[k], `${base}/${k}`, SHOP_ITEM_KEYS, 'unknown-shop-item', 'shop item');
            }
            if (r.bark !== undefined) {
                if (!isObj(r.bark) || typeof r.bark.text !== 'string')
                    err('bad-type', `${base}/bark`, '"bark" must be { speaker, mood?, text }');
                else if (r.bark.speaker !== 'cop' && !npcs[r.bark.speaker])
                    err('unknown-npc', `${base}/bark/speaker`, `"${r.bark.speaker}" is not a known NPC (or "cop")`);
            }
        }

        const patchRects = /** @type {{id:string, rect:any, mode:string}[]} */ ([]);
        for (const [id, p] of each('patches')) {
            const base = ptr('world', 'patches', id);
            if (!ID_RE.test(id)) err('bad-id', base, `patch id "${id}" is not a valid id`);
            if (!isObj(p)) {
                err('bad-world-file', base, 'a patch must be an object');
                continue;
            }
            checkFields(p, WORLD_FIELDS.patches, base, []);
            checkWhen(p.when, `${base}/when`, { storyOnly: true, label: `patch "${id}"` });
            if (p.decals !== undefined) listOf(p.decals, `${base}/decals`, PATCH_DECALS, 'bad-enum', 'decal');
            const rect = rectOf(p.rect, `${base}/rect`);
            if (!rect || !PATCH_MODES.includes(p.mode)) continue;
            patchRects.push({ id, rect, mode: p.mode });
            if (!world.tileFacts) continue;
            const v = patchTileVerdict(rect, p.mode, world.tileFacts);
            const seen = new Set();
            for (const bad of v.illegal) {
                const key = `${bad.code}|${bad.reason}`;
                if (seen.has(key)) continue;
                seen.add(key);
                err(bad.code, `${base}/rect`, `patch "${id}" at (${bad.tx}, ${bad.ty}): ${bad.reason}`);
            }
            if (v.partialBuildings)
                warn(
                    'patch-partial-building',
                    `${base}/rect`,
                    `patch "${id}" cuts through a building: ${v.partialBuildings} tile(s) leave part of a mass standing`
                );
            if (v.covers.payphones.length)
                warn(
                    'patch-covers-payphone',
                    `${base}/rect`,
                    `patch "${id}" covers a payphone at (${v.covers.payphones[0].join(', ')})`
                );
            if (v.covers.entrances.length)
                warn(
                    'patch-covers-entrance',
                    `${base}/rect`,
                    `patch "${id}" covers the entrance of ${v.covers.entrances.join(', ')}`
                );
            if (p.mode !== 'restored' && world.locTile) {
                const refs = new Set(conditionRefs(p.when).map((r) => `${r.kind}:${r.key}`));
                for (const nid of Object.keys(npcs)) {
                    const n = npcs[nid];
                    const spots = [n.defaultLocation, ...(n.schedule ?? []).map((/** @type {any} */ s) => s.location)]
                        .map((ref) => (ref && ref.type !== 'npc' ? world.locTile(ref) : null))
                        .filter(Boolean);
                    const hit = spots.find(
                        (/** @type {any} */ s) =>
                            s.tx >= rect.x0 && s.tx <= rect.x1 && s.ty >= rect.y0 && s.ty <= rect.y1
                    );
                    if (!hit) continue;
                    // fine when the NPC has a schedule branch keyed on the same story event
                    const handled = (npcs[nid].schedule ?? []).some(
                        (/** @type {any} */ s) =>
                            s.when && conditionRefs(s.when).some((r) => refs.has(`${r.kind}:${r.key}`))
                    );
                    if (!handled)
                        warn(
                            'patch-strands-npc',
                            `${base}/rect`,
                            `patch "${id}" covers where ${nid} stands (${hit.tx}, ${hit.ty}); give them a schedule entry with a "when" for the same event`
                        );
                }
            }
        }
        for (let a = 0; a < patchRects.length; a++) {
            for (let b = a + 1; b < patchRects.length; b++) {
                const A = patchRects[a];
                const B = patchRects[b];
                if (A.mode === 'restored' || B.mode === 'restored') continue;
                if (
                    A.rect.x0 <= B.rect.x1 &&
                    B.rect.x0 <= A.rect.x1 &&
                    A.rect.y0 <= B.rect.y1 &&
                    B.rect.y0 <= A.rect.y1
                )
                    warn(
                        'patch-overlap',
                        ptr('world', 'patches', B.id, 'rect'),
                        `patches "${A.id}" and "${B.id}" overlap; the later one wins where both are active`
                    );
            }
        }

        for (const [id, g] of each('gates')) {
            const base = ptr('world', 'gates', id);
            if (!ID_RE.test(id)) err('bad-id', base, `gate id "${id}" is not a valid id`);
            if (!isObj(g)) {
                err('bad-world-file', base, 'a gate must be an object');
                continue;
            }
            checkFields(g, WORLD_FIELDS.gates, base, []);
            if (haveCatalogue && g.compound !== undefined && !compounds.has(g.compound))
                err('unknown-compound', `${base}/compound`, `"${g.compound}" is not a compound`);
            checkWhen(g.whenOpen, `${base}/whenOpen`, { storyOnly: true, label: `gate "${id}"` });
            checkWhen(g.whenHostile, `${base}/whenHostile`, { label: `gate "${id}" hostility`, startOk: true });
            const rect = rectOf(g.at, `${base}/at`);
            if (rect) {
                if ((rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1) > 2)
                    err('bad-rect', `${base}/at`, 'a gate is one or two tiles');
                else if (world.tileFacts) {
                    for (let y = rect.y0; y <= rect.y1; y++)
                        for (let x = rect.x0; x <= rect.x1; x++) {
                            const f = world.tileFacts(x, y);
                            if (f.terrain !== 'bldg')
                                err(
                                    'gate-not-solid',
                                    `${base}/at`,
                                    `tile (${x}, ${y}) is ${f.terrain}: a gate must sit on a tile that is solid in a new game, so opening it is the only change`
                                );
                        }
                }
            }
        }

        for (const [id, c] of each('checkpoints')) {
            const base = ptr('world', 'checkpoints', id);
            if (!ID_RE.test(id)) err('bad-id', base, `checkpoint id "${id}" is not a valid id`);
            if (!isObj(c)) {
                err('bad-world-file', base, 'a checkpoint must be an object');
                continue;
            }
            checkFields(c, WORLD_FIELDS.checkpoints, base, []);
            checkWhen(c.when, `${base}/when`, { label: `checkpoint "${id}"` });
            if (c.scan !== undefined) {
                listOf(c.scan, `${base}/scan`, CHECKPOINT_SCANS, 'bad-enum', 'scan');
                if (Array.isArray(c.scan) && !c.scan.length)
                    warn('checkpoint-scan-empty', `${base}/scan`, 'a checkpoint with no scans never checks anything');
            }
            const at = c.at;
            if (isObj(at) && at.bridge !== undefined) {
                if (haveCatalogue && !bridges.has(at.bridge))
                    err('unknown-bridge', `${base}/at/bridge`, `"${at.bridge}" is not a bascule bridge`);
                if (!['west', 'east'].includes(at.side))
                    err('bad-enum', `${base}/at/side`, '"side" must be west or east');
            } else if (isObj(at) && Number.isInteger(at.tx) && Number.isInteger(at.ty)) {
                const f = world.tileFacts?.(at.tx, at.ty);
                if (f && f.terrain !== 'road')
                    err(
                        'checkpoint-not-road',
                        `${base}/at`,
                        `tile (${at.tx}, ${at.ty}) is ${f.terrain}, not a road tile`
                    );
            } else err('bad-type', `${base}/at`, '"at" must be { bridge, side } or { tx, ty }');
        }
    }

    // ---- favors.json ----------------------------------------------------------------------------------------------
    if (F) {
        if (F.schemaVersion !== FAVORS_SCHEMA_VERSION)
            err(
                'bad-schema-version',
                ptr('favors', 'schemaVersion'),
                `favors.json schemaVersion must be ${FAVORS_SCHEMA_VERSION}`
            );
        if (F.favors !== undefined && !isObj(F.favors))
            err('bad-favor-file', ptr('favors', 'favors'), '"favors" must be an object keyed by favor id');
        for (const [id, f] of Object.entries(isObj(F.favors) ? F.favors : {})) {
            const base = ptr('favors', 'favors', id);
            if (!ID_RE.test(id)) err('bad-id', base, `favor id "${id}" is not a valid id`);
            if (!isObj(f)) {
                err('bad-favor-file', base, 'a favor must be an object');
                continue;
            }
            checkFields(f, FAVOR_FIELDS, base, []);
            checkWhen(f.unlockWhen, `${base}/unlockWhen`, { label: `favor "${id}"`, startOk: true });
            checkWhen(f.revokedWhen, `${base}/revokedWhen`, { label: `favor "${id}" revocation`, startOk: true });
            if (f.unlockWhen && !evalCondition(f.unlockWhen, bestCtx))
                warn(
                    'favor-never-unlocks',
                    `${base}/unlockWhen`,
                    `nothing in the campaign can make favor "${id}" unlock`
                );
            if (f.revokedWhen && JSON.stringify(f.revokedWhen) === JSON.stringify(f.unlockWhen))
                warn(
                    'favor-unlock-revoke-overlap',
                    `${base}/revokedWhen`,
                    'unlockWhen and revokedWhen are the same condition: the favor can never be available'
                );
            if (f.phones !== undefined) {
                if (!Array.isArray(f.phones))
                    err('bad-type', `${base}/phones`, '"phones" must be a list of payphone spot ids');
                else
                    f.phones.forEach((/** @type {string} */ p, /** @type {number} */ i) => {
                        if (world.payphones && !phones.has(p))
                            err('unknown-payphone', `${base}/phones/${i}`, `"${p}" is not a payphone`);
                    });
            }
            const a = f.action;
            if (!isObj(a) || !(a.type in FAVOR_ACTIONS))
                err(
                    'unknown-favor-action',
                    `${base}/action`,
                    `action.type must be one of ${Object.keys(FAVOR_ACTIONS).join(', ')}`
                );
            else {
                checkFields(a, FAVOR_ACTIONS[/** @type {keyof typeof FAVOR_ACTIONS} */ (a.type)], `${base}/action`, [
                    'type'
                ]);
                if (a.bridge !== undefined && a.bridge !== 'nearest' && haveCatalogue && !bridges.has(a.bridge))
                    err('unknown-bridge', `${base}/action/bridge`, `"${a.bridge}" is not a bascule bridge`);
                if (a.lot !== undefined && a.lot !== 'nearest' && haveCatalogue && !lots.has(a.lot))
                    err('unknown-lot', `${base}/action/lot`, `"${a.lot}" is not a parking lot`);
            }
            const p = f.onRevokedPassive;
            if (p !== undefined) {
                if (!isObj(p) || !(p.type in FAVOR_PASSIVES))
                    err(
                        'unknown-favor-passive',
                        `${base}/onRevokedPassive`,
                        `passive type must be one of ${Object.keys(FAVOR_PASSIVES).join(', ')}`
                    );
                else {
                    checkFields(
                        p,
                        FAVOR_PASSIVES[/** @type {keyof typeof FAVOR_PASSIVES} */ (p.type)],
                        `${base}/onRevokedPassive`,
                        ['type']
                    );
                    if (!f.revokedWhen)
                        warn(
                            'passive-without-revocation',
                            `${base}/onRevokedPassive`,
                            'a passive only runs while revokedWhen holds, and this favor has none'
                        );
                }
            }
        }
    }
}
