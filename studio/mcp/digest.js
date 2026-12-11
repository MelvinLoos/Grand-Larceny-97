import { TILE, MAP_SIZE } from '../../src/config.js';
import { unlockSummary } from '../../src/sim/missions/conditions.js';
import * as schema from '../../src/sim/missions/schema.js';
import { MAX_CHOICES } from '../../src/sim/missions/validate.js';
import { STRUCTURAL } from '../server/store.js';
import { missionFootprint, npcRefAt, passesHour, refTile } from '../shared/world-refs.js';
import { describeConsequences } from './consequences.js';
import { BOROUGHS, boroughAt, spotTiles, spots, tileInfo } from './map.js';

// Compact, domain-shaped views of the campaign. Every function takes the raw campaign (`store.readAll().raw`) and the
// validator's issue list, and returns plain JSON sized for an agent's context window.

const under = (issues, path) => issues.filter((i) => i.path === path || i.path.startsWith(`${path}/`));
const tally = (issues) => ({
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length
});

export function overview(raw, etags, issues) {
    const missions = Object.values(raw.missions);
    const edges = [];
    const rows = missions.map((m) => {
        const u = unlockSummary(m.unlockConditions);
        for (const id of u.requires) edges.push({ from: id, to: m.id, kind: 'req' });
        for (const id of u.anyOf) edges.push({ from: id, to: m.id, kind: 'any' });
        if (m.startTrigger?.type === 'auto_chain') edges.push({ from: m.startTrigger.after, to: m.id, kind: 'chain' });
        const t = m.startTrigger ?? {};
        return {
            id: m.id,
            title: m.title,
            act: m.act,
            borough: m.borough ?? null,
            status: m.status,
            giverId: m.giverId,
            trigger:
                t.type === 'auto_chain'
                    ? `auto_chain after ${t.after}`
                    : `${t.type} ${t.at?.id ?? t.npcId ?? ''}`.trim(),
            requires: u.requires,
            anyOf: u.anyOf,
            flags: u.flags.map((f) => (f.equals === undefined ? f.key : `${f.key}=${f.equals}`)),
            notFlags: u.notFlags,
            steps: Object.keys(m.steps?.nodes ?? {}).length,
            dialogues: Object.keys(m.dialogues ?? {}),
            ...tally(under(issues, `/missions/${m.id}`)),
            etag: etags.missions[m.id]
        };
    });
    const byCode = {};
    for (const i of issues) byCode[i.code] = (byCode[i.code] ?? 0) + 1;
    return {
        missions: rows,
        edges,
        registries: {
            npcs: Object.keys(raw.npcs?.npcs ?? {}).length,
            flags: Object.keys(raw.flags?.flags ?? {}).length,
            factions: Object.keys(raw.factions?.factions ?? {}).length,
            etags: { npcs: etags.npcs, flags: etags.flags, factions: etags.factions }
        },
        totals: { missions: rows.length, live: rows.filter((r) => r.status === 'live').length, ...tally(issues) },
        issueCodes: byCode
    };
}

/** Where the campaign touches the map, which landmarks it never uses, and where every NPC stands at `hour`. */
export function footprint(raw, { hour, includeDrafts = true } = {}) {
    const world = { spots: spotTiles() };
    const npcs = raw.npcs?.npcs ?? {};
    const missions = Object.values(raw.missions).filter((m) => includeDrafts || m.status === 'live');
    const byBorough = Object.fromEntries(
        BOROUGHS.map((b) => [b, { missions: 0, steps: 0, spawns: 0, triggers: 0, cameraPoints: 0, pathPoints: 0 }])
    );
    const spotUse = {};
    const cells = {}; // 12x12-tile cell -> refs inside it
    const CELL = 12;
    const used = [];
    for (const m of missions) {
        const seen = new Set();
        // a cutscene actor path is one footprint entry but several places on the map: count each waypoint
        const points = missionFootprint(m).flatMap((f) =>
            f.kind === 'path' ? f.refs.map((ref) => ({ ...f, ref })) : [f]
        );
        for (const f of points) {
            if (f.ref.type === 'landmark') spotUse[f.ref.id] = (spotUse[f.ref.id] ?? 0) + 1;
            const at = refTile(f.ref, world, npcs);
            if (!at) continue;
            const tx = Math.min(MAP_SIZE - 1, Math.max(0, Math.floor(at.tx)));
            const ty = Math.min(MAP_SIZE - 1, Math.max(0, Math.floor(at.ty)));
            const b = byBorough[boroughAt(tx, ty)];
            const kind = f.kind ?? (f.label.endsWith(': start') ? 'trigger' : f.label.includes('/') ? 'spawn' : 'step');
            if (kind === 'trigger') b.triggers++;
            else if (kind === 'spawn') b.spawns++;
            else if (kind === 'camera') b.cameraPoints++;
            else if (kind === 'path') b.pathPoints++;
            else b.steps++;
            seen.add(boroughAt(tx, ty));
            const k = `${Math.floor(tx / CELL)},${Math.floor(ty / CELL)}`;
            cells[k] = (cells[k] ?? 0) + 1;
            used.push({ tx, ty });
        }
        for (const bo of seen) byBorough[bo].missions++;
    }
    const all = spots();
    const unusedSpots = all
        .filter((s) => !spotUse[s.id])
        .map((s) => ({ id: s.id, borough: s.borough, tx: s.tx, ty: s.ty }));
    const deadZones = [];
    for (let cy = 0; cy < MAP_SIZE / CELL; cy++) {
        for (let cx = 0; cx < MAP_SIZE / CELL; cx++) {
            if (cells[`${cx},${cy}`]) continue;
            const r = {
                x0: cx * CELL,
                y0: cy * CELL,
                x1: Math.min(MAP_SIZE, (cx + 1) * CELL) - 1,
                y1: Math.min(MAP_SIZE, (cy + 1) * CELL) - 1
            };
            let walkable = 0;
            for (let y = r.y0; y <= r.y1; y++)
                for (let x = r.x0; x <= r.x1; x++) if (tileInfo(x, y)?.walkable) walkable++;
            const area = (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
            if (walkable / area < 0.3) continue; // mostly water / rooftops: not a place a mission could go
            const mid = { tx: (r.x0 + r.x1) / 2, ty: (r.y0 + r.y1) / 2 };
            const near = all
                .map((s) => ({ id: s.id, d: Math.round(Math.hypot(s.tx - mid.tx, s.ty - mid.ty)) }))
                .sort((a, b) => a.d - b.d)[0];
            deadZones.push({
                borough: boroughAt(Math.floor(mid.tx), Math.floor(mid.ty)),
                rect: r,
                walkablePct: Math.round((walkable / area) * 100),
                nearestSpot: near ?? null
            });
        }
    }
    const out = {
        byBorough,
        spotUse,
        unusedSpots,
        deadZones: deadZones.sort((a, b) => b.walkablePct - a.walkablePct).slice(0, 12)
    };
    if (hour !== undefined) {
        out.hour = hour;
        out.npcsAt = {};
        for (const [id, npc] of Object.entries(npcs)) {
            const { ref, activity } = npcRefAt(npc, hour);
            const at = refTile(ref, world, npcs);
            out.npcsAt[id] = at
                ? {
                      tx: Math.floor(at.tx),
                      ty: Math.floor(at.ty),
                      borough: boroughAt(Math.floor(at.tx), Math.floor(at.ty)),
                      activity
                  }
                : { tx: null, ty: null, borough: null, activity };
        }
        out.hourGates = {
            available: missions.filter((m) => passesHour(m.unlockConditions, hour)).map((m) => m.id),
            closed: missions.filter((m) => !passesHour(m.unlockConditions, hour)).map((m) => m.id)
        };
    }
    return out;
}

export function roster(raw, portraitMoods, handlerIds) {
    return {
        npcs: Object.entries(raw.npcs?.npcs ?? {}).map(([id, n]) => ({
            id,
            name: n.name,
            role: n.role,
            faction: n.faction,
            portrait: n.portrait,
            moods: n.moods,
            portraitMoodsOnDisk: n.portrait ? (portraitMoods[n.portrait] ?? []) : [],
            voice: n.voice,
            defaultLocation: n.defaultLocation,
            schedule: n.schedule
        })),
        flags: raw.flags?.flags ?? {},
        factions: raw.factions?.factions ?? {},
        handlerIds,
        boroughs: BOROUGHS
    };
}

/** The `cutscene` step archetype: shape, beat vocabulary, hand-off rules and a worked example (studio://schema -> cutscene). */
function describeCutscene() {
    const tile = (tx, ty) => ({ type: 'tile', tx, ty });
    return {
        summary:
            'A scripted widescreen sequence: input locked, player invulnerable, a keyframed camera and timed beats. The step always completes (it cannot fail) and then follows `next`.',
        stepFields: schema.STEP_ARCHETYPES.cutscene.fields,
        forbiddenOnStep: schema.CUTSCENE_FORBIDDEN,
        anchor: 'A camera target / aim point: a LocationRef object, a spawned entity handle (string; tracked as it moves), or "player".',
        camera: '[{ atSec, target: anchor, zoom?: number | "auto", ease?: one of easings, cut?: true }] in time order. An omitted zoom inherits the previous one; "auto" is the live gameplay zoom, so end on { target: "player", zoom: "auto" } to hand the camera back smoothly.',
        easings: schema.EASINGS,
        beats: schema.CUTSCENE_BEATS,
        beatNote:
            'Every beat also needs atSec (0..durationSec) and type. replay: S = state (rebuilt if a retry replays the scene tail), P = presentation (dropped when skipped), O = fires once (its flags persist).',
        limits: { durationSec: '0.5..90 (a warning above 30)', retryTailSec: '0..30' },
        handoffRules: [
            "handoff.player: the vehicle handle the player is seated in when the scene ends. rolling (default true) keeps that car's rail speed, so steering returns at speed.",
            'handoff.effects run on EVERY exit path: watched, skipped (a fast-forward of the same ticks) and a retry tail. Put anything that must happen exactly once per attempt there: set_wanted, add_wanted, lift_bridge, add_apb, mission_param, add_money, queue_call. The validator warns (cutscene-retry-effect) when one sits in a beat.',
            'set_flag and spawn_entity are safe in beats: flags persist across a retry and spawns are rebuilt. A set_flag beat is how a world.json patch swaps on camera.',
            'handoff.retry.tailSec (default 3): after the NEXT step fails, a retry replays the last tailSec of the scene (skippable) so the hand-off is live; 0 snaps straight to the hand-off. Earlier cutscenes on the path have their end state rebuilt, never replayed.',
            'drive rails ignore collisions: pick waypoints on drivable tiles (the validator warns with cutscene-path-undrivable). A later drive of the same handle starts from where the previous one stood at that moment.',
            'lift_bridge refuses while another bridge is open; a mission-raised bridge is put back when the mission fails or is retried.'
        ],
        issueCodes: [
            'cutscene-duration',
            'cutscene-bad-time',
            'cutscene-camera-order',
            'cutscene-unknown-beat',
            'cutscene-bad-ease',
            'cutscene-handle-early',
            'cutscene-handle-kind',
            'cutscene-drive-overlap',
            'cutscene-modifier',
            'cutscene-scheduled-spawn',
            'unknown-bridge',
            'cutscene-path-undrivable (warning)',
            'cutscene-path-unwalkable (warning)',
            'cutscene-handoff-solid (warning)',
            'cutscene-handoff-stopped (warning)',
            'cutscene-long (warning)',
            'cutscene-no-camera (warning)',
            'cutscene-retry-effect (warning)',
            'cutscene-retry-route (warning)'
        ],
        example: {
            type: 'cutscene',
            objective: 'PIER 4 — 02:10',
            durationSec: 14,
            spawn: {
                getaway: { entity: 'vehicle', model: 'blitz', at: tile(61, 74), angle: 0 },
                van2: { entity: 'vehicle', model: 'hellcrab', at: tile(57, 70), angle: 1.57 },
                gun1: { entity: 'ped', model: 'gangster', at: tile(56, 72), aiMode: 'hostile' }
            },
            suppress: { trafficRadiusPx: 900 },
            camera: [
                { atSec: 0, target: { type: 'landmark', id: 'hub:pier-4' }, zoom: 0.7 },
                { atSec: 8, target: 'getaway', zoom: 1.05, ease: 'inOut' },
                { atSec: 12.5, target: 'player', zoom: 'auto', ease: 'out' }
            ],
            beats: [
                {
                    atSec: 0.4,
                    type: 'caption',
                    speaker: 'cousin-ricky',
                    mood: 'panicked',
                    text: 'GO, GO!',
                    durationSec: 3
                },
                { atSec: 3, type: 'gunfire', from: 'gun1', at: 'getaway', durationSec: 2.5 },
                { atSec: 5.5, type: 'explode', at: 'van2', radiusPx: 120, wreck: true },
                { atSec: 5.6, type: 'effects', effects: [{ type: 'set_flag', key: 'act1.pier4_burned', value: 1 }] },
                { atSec: 7, type: 'seat_player', handle: 'getaway' },
                {
                    atSec: 7.2,
                    type: 'drive',
                    handle: 'getaway',
                    path: [tile(64, 74), tile(68, 72), tile(70, 66)],
                    speedPx: 420,
                    fromSpeedPx: 0,
                    accelSec: 2.5,
                    then: 'cruise'
                }
            ],
            handoff: {
                player: 'getaway',
                rolling: true,
                effects: [
                    { type: 'lift_bridge', bridge: 'bridge:70', holdSec: 20 },
                    { type: 'set_wanted', stars: 2 }
                ],
                retry: { tailSec: 3 }
            },
            next: 'escape'
        }
    };
}

/** What the JSON may contain, with the units spelled out (studio://schema). */
export function describeSchema(raw, template) {
    const firstDialogue = Object.values(raw.missions)
        .flatMap((m) => Object.entries(m.dialogues ?? {}))
        .find(([, d]) => Object.keys(d.nodes ?? {}).length > 1);
    const firstStep = Object.values(raw.missions)[0]?.steps?.nodes ?? {};
    return {
        schemaVersion: schema.SCHEMA_VERSION,
        limits: {
            maxChoices: MAX_CHOICES,
            note: 'A dialogue node may have at most 4 choices; the validator errors on a 5th.'
        },
        units: {
            tile: `1 tile = ${TILE} world px; the map is ${MAP_SIZE}x${MAP_SIZE} tiles (0..${MAP_SIZE - 1})`,
            radiusPx: 'step radii (radiusPx, minDistPx, maxDistPx) are world PIXELS',
            radiusTiles: 'LocationRef.radiusTiles is TILES. A bare "radius" is rejected so the two cannot be mixed',
            add_wanted: 'amount is HEAT POINTS (through addCrime), not stars; set_wanted.stars is 0-4',
            gather_money: 'amount is cash EARNED during the step, not the wallet balance',
            hours: '0-23; time_window start > end wraps midnight, start === end is the whole day'
        },
        enums: {
            moods: schema.MOODS,
            markers: schema.MARKERS,
            missionStatus: schema.MISSION_STATUS,
            startTriggers: schema.START_TRIGGERS,
            dialogueModes: schema.DIALOGUE_MODES,
            entityKinds: schema.ENTITY_KINDS,
            pedRoles: schema.PED_ROLES,
            pedAiModes: schema.PED_AI_MODES,
            missionParamKeys: schema.MISSION_PARAM_KEYS
        },
        stepArchetypes: schema.STEP_ARCHETYPES,
        stepCommonFields: schema.STEP_COMMON_FIELDS,
        stepModifiers: schema.STEP_MODIFIERS,
        effectTypes: schema.EFFECT_TYPES,
        conditionTypes: schema.CONDITION_TYPES,
        locationTypes: schema.LOCATION_TYPES,
        locationRefs: {
            landmark: '{ type: "landmark", id }  id from studio://world/spots',
            tile: '{ type: "tile", tx, ty }  snap to a walkable/drivable tile with query_city_map',
            rect: '{ type: "rect", x0, y0, x1, y1 }  inclusive tiles',
            npc: '{ type: "npc", id }  wherever the NPC\'s schedule puts them now'
        },
        saveRules: {
            structuralCodes: [...STRUCTURAL],
            note: 'Structural errors are rejected and nothing is written. Everything else (unknown refs, unreachable steps, placement warnings) is saved as a draft and reported back.'
        },
        examples: {
            step: Object.values(firstStep)[0] ?? null,
            dialogue: firstDialogue ? { key: firstDialogue[0], dialogue: firstDialogue[1] } : null
        },
        cutscene: describeCutscene(),
        consequences: describeConsequences(),
        missionTemplate: template
    };
}
