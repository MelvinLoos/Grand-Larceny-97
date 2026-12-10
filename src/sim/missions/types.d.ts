// Hand-written types for the mission JSON (src/data/**) and its loaded runtime form. The descriptor tables in
// schema.js are the source of truth for *which* fields exist; these types only give the pure modules (conditions.js,
// load.js, validate.js) something to check against.

export type LocationRef =
    | { type: 'landmark'; id: string }
    | { type: 'tile'; tx: number; ty: number; radiusTiles?: number }
    | { type: 'rect'; x0: number; y0: number; x1: number; y1: number }
    | { type: 'npc'; id: string };

export type Condition =
    | { type: 'all' | 'any'; of: Condition[] }
    | { type: 'not'; cond: Condition }
    | { type: 'mission_completed'; id: string }
    | { type: 'flag'; key: string; equals?: number }
    | { type: 'respect'; npcId: string; min: number }
    | { type: 'money'; min: number }
    | { type: 'time_window'; startHour: number; endHour: number }
    | { type: 'mission_param'; key: string; equals?: number; min?: number };

export interface ConditionCtx {
    done?: (id: string) => boolean;
    flags?: Record<string, number>;
    rep?: Record<string, number>;
    cash?: number;
    hour?: number | null;
    params?: Record<string, number>;
}

export interface Effect {
    type: string;
    [k: string]: any;
}

export type Edge = { to: string; when?: Condition };
/** A step id, a conditional edge list (first match wins) or null (= mission complete). */
export type Next = string | Edge[] | null | undefined;

export interface Step {
    id?: string;
    type: string;
    next?: Next;
    onFail?: string | null;
    onStart?: Effect[];
    spawn?: Record<string, any> | null;
    [k: string]: any;
}

export interface DialogueChoice {
    id: string;
    label: string;
    hint?: string;
    when?: Condition;
    effects?: Effect[];
    next?: string | null;
}

export interface DialogueNode {
    id?: string;
    speaker: string;
    mood?: string;
    lines?: string[];
    choices?: DialogueChoice[];
    effects?: Effect[];
    next?: string | null;
    completes?: boolean;
}

export interface DialogueGraph {
    id?: string;
    mode?: 'modal' | 'comms';
    entry?: string;
    nodes: Record<string, DialogueNode>;
}

export interface MissionFile {
    schemaVersion: number;
    id: string;
    title: string;
    act?: number;
    borough?: string | null;
    status?: 'live' | 'draft';
    giverId: string;
    unlockConditions?: Condition;
    startTrigger: { type: 'payphone' | 'auto_chain' | 'npc'; at?: LocationRef; after?: string; npcId?: string };
    briefing?: string | null;
    retryIntro?: string | null;
    rewards?: { cash?: number; score?: number; effects?: Effect[] };
    steps: { entry: Next; nodes: Record<string, Step> };
    dialogues?: Record<string, DialogueGraph>;
    ui?: { x: number; y: number };
}

export interface Issue {
    severity: 'error' | 'warning';
    code: string;
    path: string;
    message: string;
}

export interface RawCampaign {
    npcs: { schemaVersion: number; npcs: Record<string, any> };
    flags: { schemaVersion: number; flags: Record<string, any> };
    factions: { schemaVersion: number; factions: Record<string, any> };
    missions: Record<string, MissionFile>;
    /** src/data/world.json (optional: omitted, the world rule checks are skipped) */
    world?: { schemaVersion: number; [collection: string]: any };
    /** src/data/favors.json */
    favors?: { schemaVersion: number; favors: Record<string, any> };
}

export interface ValidationWorld {
    spotIds: string[];
    /** portrait key -> moods that have art, e.g. { bishop: ['neutral','angry'] } */
    portraitKeys: Record<string, string[]>;
    handlerIds: string[];
    mapSize: number;
    /** What a tile is, so a spawn on water or a car in a building is flagged. Optional: omitted, those warnings are off. */
    tileAt?: (
        tx: number,
        ty: number
    ) => { solid: boolean; walkable: boolean; drivable: boolean; road?: boolean } | null;
    /** Phase 6: what the world rule checks know about the built city. All optional; without them those checks are off. */
    tileFacts?: (tx: number, ty: number) => import('../consequences/evaluate.js').TileFacts;
    services?: { id: string; kind: string; borough: string }[];
    compounds?: { id: string }[];
    bridges?: { id: string }[];
    lots?: { id: string }[];
    payphones?: { id: string }[];
    vehicleModels?: string[];
    /** The tile a LocationRef resolves to (a rect: its centre), or null. */
    locTile?: (ref: any) => { tx: number; ty: number } | null;
}
