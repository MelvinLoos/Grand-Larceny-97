// --- DECLARATIVE MISSION SCHEMA ---
// Plain objects only: the registry, the runner, the graph validator and the storyline generator all read the same
// tables. Nothing here touches the DOM and nothing draws random numbers, so `boot()` can replay a mission exactly.

/** Presentation modes for a dialogue graph. `modal` pauses the sim; `comms` never does. */
export const DIALOGUE_MODES = ['modal', 'comms'];

/** Portrait moods every contact can show (a missing PNG falls back to the procedural bust). */
export const MOODS = ['neutral', 'smirk', 'angry', 'panicked'];

/** Stage primitives the composable runner knows how to evaluate. */
export const STAGE_KINDS = [
    'talk',
    'go_to',
    'acquire_car',
    'steal',
    'tow_deliver',
    'ram',
    'destroy',
    'eliminate',
    'stunt_jump',
    'survive_wanted',
    'lose_heat',
    'deliver_car'
];

/** Effects a dialogue choice (or a stage's `onStart`) may apply. */
export const EFFECT_TYPES = [
    'flag',
    'rep',
    'mission_param',
    'objective',
    'reward',
    'map_tip',
    'bark',
    'unlock',
    'heat',
    'banner',
    'pager'
];

/** Marker colours the nav arrow / ring understand (see src/render.js and src/render/pixi.js). */
export const MARKERS = ['goto', 'kill', 'phone'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;

// Fills the defaults a mission may omit, so the runner never has to guard `undefined` chains. Returns the same object
// (the registry is a module-level constant and is never mutated afterwards).
export function defineMission(def) {
    def.act ??= 1;
    def.requires ??= {};
    def.unlocks ??= [];
    def.rewards ??= {};
    def.stages ??= [];
    def.failIf ??= {};
    def.retry ??= { skipSeen: true };
    def.requires.missions ??= [];
    def.requires.anyOf ??= [];
    def.requires.flags ??= {};
    def.requires.notFlags ??= {};
    def.rewards.cash ??= 0;
    def.rewards.score ??= def.rewards.cash;
    def.rewards.flags ??= {};
    return def;
}

// Same idea for a dialogue graph: `entry` defaults to the first declared node.
export function defineDialogue(def) {
    def.mode ??= 'modal';
    def.nodes ??= {};
    def.entry ??= Object.keys(def.nodes)[0] ?? null;
    for (const [id, node] of Object.entries(def.nodes)) {
        node.id = id;
        node.mode = node.mode ?? def.mode;
        node.lines ??= [];
        node.choices ??= [];
        node.effects ??= [];
    }
    return def;
}

/**
 * @typedef {{ x: number, y: number, level?: number, z?: number }} Spot
 * @typedef {{
 *   id: string, kind: string, entity?: string, spot?: string, radius?: number, level?: number,
 *   graph?: string, spawn?: object, timeLimit?: number, minDamage?: number, seconds?: number,
 *   wanted?: number, fromDeck?: boolean, minDist?: number, onStart?: object[], marker?: string
 * }} Stage
 * @typedef {{
 *   id: string, act: number, title: string, giver: string, trigger: object,
 *   requires: { missions: string[], anyOf: string[], flags: object, notFlags: object },
 *   unlocks: string[], briefing: string|null, retry: { skipSeen: boolean, intro?: string },
 *   rewards: { cash: number, score: number, flags: object }, stages: Stage[], failIf: object
 * }} MissionDef
 */

export const isPositive = (v) => isNum(v) && v > 0;
export const isNonEmpty = isStr;
