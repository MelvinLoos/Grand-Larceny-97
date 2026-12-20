import { PHONE_RING_ON, PHONE_RING_PERIOD } from '../../config.js';
import { addScore, showBigBanner, showPager, spawnFloatingText, updateHUD } from '../../feedback.js';
import { clearHeat } from '../../heat.js';
import { game, mission, payphones, player, story } from '../../state.js';
import { simClock } from '../clock.js';
import { worldClock } from '../worldclock.js';
import { resetScheduledNpcs, updateScheduledNpcs } from '../npcs.js';
import { audio } from '../audio.js';
import { OP, emit } from '../events.js';
import { openRolodex, phoneHasFavors, rolodex } from '../consequences/rolodex.js';
import { resetSites } from '../consequences/sites.js';
import { modsFor } from '../consequences/world.js';
import { updateCalls } from './calls.js';
import { resetMissionBridges } from '../barge.js';
import {
    abortCutscene,
    cutsceneRunning,
    finishCutscene,
    releaseCutscene,
    restoreCutsceneState,
    startCutscene,
    tickCutscene,
    tickCutsceneGhosts
} from './cutscene.js';
import { clearMissionEntities, spawnEntity, spawnOrSchedule, updateScheduledSpawns } from './spawn.js';
import { applyEffects, dialogueAdvance, dialogueClose, dlg, openDialogue } from './dialogue.js';
import { routeNext } from './conditions.js';
import { HANDLERS } from './handlers/index.js';
import {
    availableMissions,
    chainedMissions,
    contactById,
    missionById,
    missionForTrigger,
    missionList,
    requiresMet,
    triggerLocation,
    triggerSpotId
} from './registry.js';
import { payphoneSpotId, resolveLocation, spotLabel } from './spots.js';
import { evalStep } from './stages.js';
import { conditionCtx, storySeen } from './story.js';

// --- COMPOSABLE MISSION RUNNER ---
// Lifecycle: available -> briefing -> active -> completed | failed -> (retry) active.
// Every mission is data (src/data/missions/*.json). This module spawns the entities a step names, keeps the
// `state.mission` facade current for the renderer/HUD/heat, evaluates the step primitive every tick, routes along the
// step graph (`next` edges) and applies the mission's rewards. Deterministic: no simRand draws, no DOM, no localStorage.

// Where a cutscene step resumes (a retry tail re-enters near the end). It starts on the first tick the mission is active, not in
// prepareStep, so a briefing that is still on screen never sits under the letterbox.
let cutsceneFrom = 0;

const CONTACT_RANGE = 90; // how close the player must stand to a contact before [ENTER] talks

const clearMissionCars = clearMissionEntities; // every car and ped the mission owns, and its pending spawns

const spawnAll = (step) => {
    for (const [handle, spec] of Object.entries(step.spawn ?? {})) spawnOrSchedule(handle, spec);
};

// The handle the tailing / escort steps watch when they name none: the ped an `npcId` step spawns for itself.
const NPC_HANDLE = 'npc';
const WALKER_STEPS = new Set(['follow_npc', 'escort']);
// Steps whose marker stays on their own location instead of riding along with the target entity. A delivery / tow marks the
// DESTINATION: riding along with the car you are driving would point at your own bumper and never show where to go.
const FIXED_MARKER = new Set([
    'go_to',
    'deliver_vehicle',
    'tow_vehicle',
    'stunt_jump',
    'escort',
    'pickup_item',
    'survive_area',
    'clear_turf',
    'answer_payphone'
]);

// follow_npc / escort: bring the walker (a spawned `target` ped, or the `npcId` at their scheduled spot) onto their errand.
function startWalker(step) {
    const handle = step.target ?? NPC_HANDLE;
    if (!mission.entities[handle] && step.npcId) {
        const n = contactById(step.npcId);
        spawnEntity(handle, {
            entity: 'ped',
            model: 'civilian',
            at: { type: 'npc', id: step.npcId },
            color: n?.color,
            aiMode: step.type === 'escort' ? 'follow' : 'route'
        });
    }
    const ped = mission.entities[handle];
    if (!ped?.missionPed) return;
    if (step.type === 'escort') ped.aiMode = 'follow';
    else if (!ped.route?.length) {
        const dest = resolveLocation(step.at);
        if (dest) {
            ped.aiMode = 'route';
            ped.route = [{ x: dest.x, y: dest.y }];
            ped.routeIdx = 0;
            ped.routeDone = false;
        }
    }
    ped.speed = ped.aiMode === 'follow' ? 92 : 58;
}

// Sets the facade fields for step `id` and performs its spawns + onStart effects.
function prepareStep(id, { fromSec = 0 } = {}) {
    const def = mission.definition;
    const step = def.steps.nodes[id];
    mission.path.push(id);
    mission.step = id;
    mission.stage = mission.path.length - 1;
    mission.stageDef = step;
    mission.stageStart = simClock.now;
    mission.stageHold = 0;
    mission.grace = 0;
    mission.earned = 0;
    mission.ringT = 0;
    mission.stageCash = player.cash; // gather_money counts what is earned from here on
    mission.lastTod = worldClock.tod(); // wait_until_time watches the clock cross its hour from here
    mission.alerted = false;
    mission.type = step.type;
    mission.kind = step.marker === 'kill' ? 'kill' : 'goto';
    mission.objective = step.objective || def.title;
    mission.title = mission.objective;

    spawnAll(step);
    if (WALKER_STEPS.has(step.type)) startWalker(step);

    const target =
        mission.entities[step.target ?? (WALKER_STEPS.has(step.type) ? NPC_HANDLE : step.truck ? null : 'car')];
    if (target) mission.targetEntity = target;

    // The marker sits on the step's location, or on the one entity it spawns (then rides along with it).
    const handles = Object.values(step.spawn ?? {});
    const spot = resolveLocation(step.at ?? (handles.length === 1 ? handles[0].at : null));
    if (spot) {
        mission.targetX = spot.x;
        mission.targetY = spot.y;
        mission.targetLevel = spot.level ?? 0;
        mission.targetZ = spot.z ?? 0;
    } else if (target) {
        mission.targetX = target.x;
        mission.targetY = target.y;
        mission.targetLevel = target.level ?? 0;
        mission.targetZ = target.z ?? 0;
    }

    mission.timer = step.timerSec ?? 0;
    mission.deadline = step.timerSec ? simClock.now + step.timerSec : 0;

    // a cutscene retry tail re-enters mid-step: only the state half of onStart (its spawns) is rebuilt, the rest already ran
    applyEffects(fromSec > 0 ? step.onStart.filter((e) => e.type === 'spawn_entity') : step.onStart);
    cutsceneFrom = step.type === 'cutscene' ? fromSec : 0;
    if (step.type === 'custom') HANDLERS[step.handlerId]?.start?.(api(0));
    updateHUD();
}

// Re-spawns the entities of every *earlier* step when a retry resumes mid-mission: a delivery step binds to the car its
// theft step spawned, so without this the resumed job would have nothing to deliver.
function replaySpawns(ids) {
    const def = mission.definition;
    for (const id of ids) spawnAll(def.steps.nodes[id]);
}

/**
 * Starts a mission by id. Stage 0's entities are spawned *before* the briefing opens, so a headless caller (and the
 * `cars.test.js` retry assertion) sees `mission.targetEntity` immediately.
 */
export function startMission(id, { retry = false } = {}) {
    const def = missionById(id);
    if (!def) return false;
    clearMissionCars();

    // Answering the phone after a failure resumes the step you failed on, even without the explicit retry flag:
    // `story.retry` is the player's intent to try again.
    const saved = story.retry && story.retry.id === id ? story.retry : null;
    const resume = retry || !!saved;

    mission.active = true;
    mission.id = id;
    mission.definition = def;
    mission.phase = 'briefing';
    mission.params = {};
    mission.failReason = '';
    mission.entities = {};
    mission.pins = [];
    mission.alerted = false;
    mission.step = null;
    mission.stage = 0;
    mission.stageDef = null;
    abortCutscene();
    mission.path = saved?.step ? saved.path.slice(0, -1) : [];
    let entry = saved?.step ?? (typeof def.steps.entry === 'string' ? def.steps.entry : null);
    let fromSec = 0;
    if (resume) resetMissionBridges(); // a retry's hand-off must find the span down again
    // A failed step that follows a cutscene resumes inside it: the scene's last `tailSec` replays (skippable) so the hand-off is live
    const prevId = saved?.step ? mission.path[mission.path.length - 1] : null;
    const prev = prevId ? def.steps.nodes[prevId] : null;
    const tail = prev?.type === 'cutscene' ? prev.handoff.retry.tailSec : 0;
    if (prev?.type === 'cutscene' && tail > 0) {
        mission.path.pop();
        entry = prevId;
        fromSec = Math.max(0, prev.durationSec - tail);
    }
    replaySpawns(mission.path);
    // every cutscene earlier in the path has its end state rebuilt (a `tailSec: 0` retry also seats the player and re-runs the hand-off)
    mission.path.forEach((id, i) => {
        const s = def.steps.nodes[id];
        if (s?.type !== 'cutscene') return;
        const snap = id === prevId && i === mission.path.length - 1;
        restoreCutsceneState(s, { seat: snap, effects: snap });
    });
    if (entry) prepareStep(entry, { fromSec });
    else {
        // A conditional entry resolves *after* the briefing, once its choices have set flags / knobs (updateMissions).
        mission.objective = def.title;
        mission.title = def.title;
    }

    const graph = resume && def.retryIntro ? def.retryIntro : def.briefing;
    // A fresh start always briefs the player (the world resets on every page load, even though the seen-set persists);
    // only a retry resume skips an intro it has already played.
    if (graph && (!resume || !storySeen(graph))) {
        mission.phase = 'briefing';
        openDialogue(graph, { missionId: id });
    } else {
        mission.phase = 'active';
    }
    story.retry = null;
    story.dirty = true;
    updateHUD();
    return true;
}

/** Retry the last failed mission, resuming at the stage it failed on. */
export function retryMission() {
    const r = story.retry;
    if (!r) return false;
    story.retry = { ...r };
    return startMission(r.id, { retry: true });
}
// --- PER-TICK EVALUATION ----------------------------------------------------------------

function api(dt) {
    return {
        player,
        mission,
        now: simClock.now,
        tod: worldClock.tod(),
        dt,
        loc: resolveLocation,
        entity: (handle) => (handle ? (mission.entities[handle] ?? null) : null),
        fail: failStep
    };
}

// Moves along a `next` edge value (step id, conditional edge list, or null = the mission is complete).
function enterNext(next) {
    const id = routeNext(next, conditionCtx());
    if (id == null) {
        completeMission();
        return;
    }
    mission.phase = 'active';
    prepareStep(id);
    emit(OP.banner, mission.objective, '', mission.kind === 'kill' ? '#d23a2a' : '#ffd400', 'job');
}

export function advanceStep() {
    const step = mission.stageDef;
    if (!mission.definition || !step) return;
    enterNext(step.next);
}

// A step failed (timer, destroyed target, modifier, custom handler). An `optional` step is skipped: it follows `onFail`
// when set, else `next`. Any other step fails the whole mission.
function failStep(reason) {
    const step = mission.stageDef;
    if (step?.optional) enterNext(step.onFail ?? step.next);
    else failMission(reason);
}

export function failMission(reason) {
    if (!mission.active) return;
    abortCutscene();
    resetMissionBridges();
    story.retry = { id: mission.id, step: mission.step, path: [...mission.path] };
    story.lastResult = 'failed';
    story.dirty = true;
    mission.phase = 'failed';
    mission.active = false;
    mission.failReason = reason;
    mission.stageDef = null;
    clearMissionCars();
    showBigBanner('MISSION FAILED!', reason, '#d23a2a');
    showPager('JOB FAILED — ANSWER A RINGING PAYPHONE TO TRY AGAIN.');
    updateHUD();
}

const fmtCash = (n) => `$${n.toLocaleString('en-US')}`;

export function completeMission() {
    const def = mission.definition;
    if (!def) return;
    abortCutscene();
    applyEffects(def.rewards.effects); // flags, plus any add_money which joins the payout below
    const gross = def.rewards.cash + (mission.params.payout ?? 0);
    // world.json borough rules: a leak in the organisation skims the job, a rival's grip shrinks it
    const mods = modsFor(def.borough);
    const cash =
        mods.payoutMul === 1 && mods.skimPct === 0 ? gross : Math.round(gross * mods.payoutMul * (1 - mods.skimPct));
    mission.active = false;
    mission.phase = 'idle';
    mission.completedCount++;
    if (!story.completed.includes(def.id)) story.completed.push(def.id);
    story.rev++; // a finished mission can open or close world rules
    story.lastResult = 'completed';
    story.lastCompleted = def.id;
    story.retry = null;
    story.dirty = true;

    clearHeat();
    spawnFloatingText('HEAT CLEARED!', player.x, player.y - 56, '#7fb2f0', 1.3);
    player.multiplier = Math.min(9, player.multiplier + 1);
    addScore(def.rewards.score, player.x, player.y - 30, 'MISSION');
    player.cash += cash; // flat payout, NOT multiplied by the mayhem combo
    spawnFloatingText(`+$${cash.toLocaleString('en-US')}`, player.x, player.y - 52, '#ffd400', 1.2);
    audio.cash();
    const pts = Math.round(def.rewards.score * player.multiplier).toLocaleString('en-US');
    showBigBanner('MISSION COMPLETE!', `HEAT CLEARED! +$${cash.toLocaleString('en-US')} CASH • +${pts} PTS`, '#ffd400');
    showPager('NICE WORK KID! ANSWER ANOTHER PAYPHONE FOR MORE WORK!');
    if (cash < gross) showPager(`SOMEONE TALKED: THE JOB PAID ${fmtCash(cash)} INSTEAD OF ${fmtCash(gross)}`);

    const chained = chainedMissions(def.id);
    clearMissionCars();
    mission.id = null;
    mission.definition = null;
    mission.stageDef = null;
    updateHUD();
    for (const m of chained) startMission(m.id);
}

export function updateMissions(dt) {
    if (rolodex.pending && !dlg.active) {
        const id = rolodex.pending;
        rolodex.pending = null;
        if (!mission.active) startMission(id);
    }
    // A death flags the mission 'aborted' but leaves it active (combat.js never touches mission state beyond that).
    // Resolve it here *before* the active-branch, otherwise the mission stays active forever: no payphone can be
    // answered, the booth art stays grey and the HUD job line never clears.
    if (mission.phase === 'aborted') failMission(mission.failReason || 'MISSION ABORTED');
    updateScheduledNpcs(player, undefined, conditionCtx()); // schedule-bound contacts stand where the clock puts them (no-op without schedules)
    updateCalls(); // queued phone calls that have come due
    updateScheduledSpawns(); // spawn_entity atHour: fires when the clock crosses the hour
    tickCutsceneGhosts(); // hidden traffic returns once it is off screen
    if (!mission.active) {
        updatePayphones(dt);
        return;
    }
    if (game.dialogue && game.dialogue.mode === 'modal') return;
    if (mission.phase === 'briefing') {
        if (dlg.active) return;
        mission.phase = 'active';
    }
    if (!mission.stageDef) {
        // Conditional entry: the briefing is over, so its choices have set whatever the edges test.
        enterNext(mission.definition.steps.entry);
        return;
    }
    if (mission.deadline) {
        mission.timer = Math.max(0, mission.deadline - simClock.now);
        if (mission.timer <= 0) {
            failStep('TIME UP');
            return;
        }
    }
    const step = mission.stageDef;

    if (step.type === 'cutscene') {
        if (!cutsceneRunning(step)) {
            startCutscene(step, { fromSec: cutsceneFrom });
            cutsceneFrom = 0;
        }
        if (tickCutscene(step, dt)) {
            finishCutscene(step); // may set the flags the next edge tests, so route afterwards
            const id = routeNext(step.next, conditionCtx());
            releaseCutscene(id != null && mission.definition.steps.nodes[id]?.type === 'cutscene');
            advanceStep();
        }
        return;
    }
    if (step.type === 'talk_to_npc') {
        if (dlg.lastCompleted === step.dialogueId) {
            dlg.lastCompleted = null;
            advanceStep();
        } else if (!dlg.active) openDialogue(step.dialogueId, { missionId: mission.id });
        return;
    }
    if (step.type === 'answer_payphone') {
        const booth = resolveLocation(step.at);
        if (booth) {
            const ph = payphones.find((p) => Math.hypot(p.x - booth.x, p.y - booth.y) < 4);
            if (ph) ph.hasJob = true; // the booth art / nav arrow show it as live
            mission.ringT += dt;
            if (mission.ringT >= PHONE_RING_PERIOD || mission.ringT === dt) {
                if (mission.ringT >= PHONE_RING_PERIOD) mission.ringT = 0;
                audio.phoneRing(booth.x, booth.y);
            }
            const near = !player.inCar && Math.hypot(player.x - booth.x, player.y - booth.y) < 44;
            if (step.dialogueId) {
                if (dlg.lastCompleted === step.dialogueId) {
                    dlg.lastCompleted = null;
                    audio.hushPhones();
                    advanceStep();
                } else if (near && !dlg.active) openDialogue(step.dialogueId, { missionId: mission.id });
                return;
            }
            if (near) audio.hushPhones();
        }
    }
    if (step.failIf?.targetDestroyed) {
        const t = mission.entities[step.target ?? 'car'];
        if (t && t.hp <= 0) {
            failStep('THE TARGET WAS DESTROYED');
            return;
        }
    }
    if (step.maxWanted != null && player.wanted > step.maxWanted) {
        failStep('TOO MUCH HEAT');
        return;
    }
    if (step.minHealthPct != null && (player.hp / player.maxHp) * 100 < step.minHealthPct) {
        failStep('TOO BADLY HURT');
        return;
    }
    // The marker rides along with a moving target (a stolen car, a boss, the tow truck).
    const t = mission.targetEntity;
    if (t && !FIXED_MARKER.has(step.type)) {
        mission.targetX = t.x;
        mission.targetY = t.y;
        mission.targetLevel = t.level ?? 0;
        mission.targetZ = t.z ?? 0;
    }
    if (evalStep(step, api(dt))) advanceStep();
}

// --- TRIGGERS ---------------------------------------------------------------------------

/**
 * Which job a booth hands out. The booth named by the trigger wins; any other ringing booth falls back to the first
 * available payphone job, so respawning across town (or answering the wrong corner) never leaves the player stuck.
 */
export function nextPayphoneMission(phone) {
    const spot = payphoneSpotId(phone);
    const bound = spot ? missionForTrigger('payphone', spot) : null;
    if (bound) return bound;
    return availableMissions().find((m) => m.startTrigger.type === 'payphone') ?? null;
}

// The legacy payphone loop, preserved bit-for-bit: the ringing cadence is part of the golden-run event totals.
function updatePayphones(dt) {
    const jobs = availableMissions().filter((m) => m.startTrigger.type === 'payphone');
    for (const ph of payphones) {
        // Stamped for the nav arrow / booth art: does this booth hand out work right now? (The renderer reads the flag
        // instead of importing the mission registry, which keeps the draw path free of the sim's module graph.)
        ph.hasJob = jobs.some((m) => triggerSpotId(m) === payphoneSpotId(ph));
        ph.ringPhase += dt;
        const d = Math.hypot(player.x - ph.x, player.y - ph.y);
        const ringing = ph.ringPhase % PHONE_RING_PERIOD < PHONE_RING_ON;
        if (ringing && !ph.wasRinging) audio.phoneRing(ph.x, ph.y);
        ph.wasRinging = ringing;
        if (!player.inCar && d < 44 && player.deadTimer <= 0) {
            if (phoneHasFavors(payphoneSpotId(ph))) continue; // a booth with favors waits for the player to choose (Rolodex)
            const m = nextPayphoneMission(ph);
            if (m) {
                audio.hushPhones();
                startMission(m.id);
                break;
            }
        }
    }
}

/** The available contact mission whose contact is within talking range, or null. */
export function contactMissionNearby() {
    for (const m of missionList()) {
        if (m.startTrigger.type !== 'npc') continue;
        if (story.completed.includes(m.id) || !requiresMet(m)) continue;
        const spot = resolveLocation(triggerLocation(m));
        if (spot && Math.hypot(player.x - spot.x, player.y - spot.y) <= CONTACT_RANGE) return { mission: m, spot };
    }
    return null;
}

/** The booth the player stands at (on foot, within reach) that has unlocked favors, or null. */
function favorPhoneNearby() {
    if (player.inCar || player.deadTimer > 0) return null;
    for (const ph of payphones) {
        if (Math.hypot(player.x - ph.x, player.y - ph.y) < 44 && phoneHasFavors(payphoneSpotId(ph))) return ph;
    }
    return null;
}

/** Contextual prompt for the HUD: `[ENTER] TALK TO THE DENTIST`, or ''. */
export function missionPrompt(touch = game.touchMode) {
    if (favorPhoneNearby() && !dlg.active) return `${touch ? '[TAP]' : '[ENTER]'} USE PAYPHONE`;
    if (mission.active) return '';
    const near = contactMissionNearby();
    if (!near) return '';
    const who = contactById(near.mission.giverId);
    return `${touch ? '[TAP]' : '[ENTER]'} TALK TO ${who ? who.name : 'CONTACT'}`;
}

/** Context action hook: true when the press was consumed by starting a contact mission. */
export function storyContextAction() {
    const ph = favorPhoneNearby();
    if (ph && !dlg.active) {
        const job = mission.active ? null : nextPayphoneMission(ph);
        return openRolodex(payphoneSpotId(ph), job);
    }
    const near = contactMissionNearby();
    if (!near) return false;
    return startMission(near.mission.id);
}

/** Full reset for a new run / populateWorld(): no active stage, no pins, no dialogue, no progress. */
export function resetMissions() {
    abortCutscene();
    resetMissionBridges();
    clearMissionCars();
    resetScheduledNpcs();
    resetSites();
    mission.active = false;
    mission.phase = 'idle';
    mission.id = null;
    mission.definition = null;
    mission.stageDef = null;
    mission.stage = 0;
    mission.step = null;
    mission.path = [];
    mission.type = '';
    mission.kind = '';
    mission.title = '';
    mission.objective = '';
    mission.targetEntity = null;
    mission.targetX = mission.targetY = 0;
    mission.targetLevel = mission.targetZ = 0;
    mission.timer = 0;
    mission.deadline = 0;
    mission.alerted = false;
    mission.completedCount = 0;
    mission.params = {};
    mission.failReason = '';
    dlg.active = false;
    dlg.graphId = null;
    dlg.nodeId = null;
    dlg.lastCompleted = null;
    game.dialogue = null;
}

export { missionList, spotLabel, dialogueAdvance, dialogueClose, dlg };
