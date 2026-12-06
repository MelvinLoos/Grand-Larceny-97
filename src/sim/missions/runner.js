import { PHONE_RING_ON, PHONE_RING_PERIOD } from '../../config.js';
import { addCar, createCar } from '../../entities.js';
import { addScore, showBigBanner, showPager, spawnFloatingText, updateHUD } from '../../feedback.js';
import { clearHeat } from '../../heat.js';
import { cars, game, mission, payphones, player, story } from '../../state.js';
import { freeCar } from '../../ecs/cars.js';
import { simClock } from '../clock.js';
import { audio } from '../audio.js';
import { OP, emit } from '../events.js';
import { applyEffects, dialogueAdvance, dialogueClose, dlg, openDialogue } from './dialogue.js';
import {
    availableMissions,
    chainedMissions,
    contactById,
    missionById,
    missionForTrigger,
    missionList,
    requiresMet
} from './registry.js';
import { payphoneSpotId, resolveSpot, spotLabel } from './spots.js';
import { evalStage } from './stages.js';
import { setFlag, storySeen } from './story.js';

// --- COMPOSABLE MISSION RUNNER ---
// Lifecycle: available -> briefing -> active -> completed | failed -> (retry) active.
// Every mission is data (src/sim/missions/data/*.js). This module spawns the entities a stage names, keeps the
// `state.mission` facade current for the renderer/HUD/heat, evaluates the stage primitive every tick and applies the
// mission's rewards. Deterministic: no simRand draws, no DOM, no localStorage.

const CONTACT_RANGE = 90; // how close the player must stand to a contact before [ENTER] talks

// Frees every car the mission owns (and forgets the entity table). A retry must never stack a second spawn on the
// first, and the tier bubble must stop pinning cars nobody is looking for.
function clearMissionCars() {
    for (let i = cars.length - 1; i >= 0; i--) {
        const c = cars[i];
        if ((c.missionCar || mission.pins.includes(c)) && c !== player.inCar) {
            freeCar(cars.splice(i, 1)[0]);
        }
    }
    mission.pins.length = 0;
    mission.entities = {};
    mission.targetEntity = null;
}

function spawnEntity(tag, spec) {
    const spot = resolveSpot(spec.spot);
    if (!spot) return null;
    const car = createCar(spec.type, spot.x, spot.y, spec.angle ?? 0, spec.aiMode ?? 'parked');
    if (spec.color) car.color = spec.color;
    car.missionCar = true;
    car.missionTag = tag;
    // A tow job must be able to hook a mission car: tow.js rejects `missionCar` unless this explicit flag is set.
    if (spec.towable) car.towableTarget = true;
    addCar(car);
    mission.entities[tag] = car;
    mission.pins.push(car);
    return car;
}

// Sets the facade fields for stage `index` and performs its spawns + onStart effects.
function prepareStage(index) {
    const def = mission.definition;
    const stage = def.stages[index];
    mission.stage = index;
    mission.stageDef = stage;
    mission.stageStart = simClock.now;
    mission.stageHold = 0;
    mission.alerted = false;
    mission.type = stage.kind;
    mission.kind = stage.marker === 'kill' ? 'kill' : stage.marker === 'phone' ? 'goto' : 'goto';
    mission.objective = stage.objective || def.title;
    mission.title = mission.objective;
    mission.retryStage = index;

    if (stage.spawn) {
        if (stage.spawn.truck) {
            spawnEntity(stage.truck, stage.spawn.truck);
            spawnEntity(stage.entity ?? 'van', stage.spawn.target);
        } else {
            spawnEntity(stage.entity ?? 'car', stage.spawn);
        }
    }

    const target = mission.entities[stage.entity ?? (stage.truck ? null : 'car')];
    if (target) mission.targetEntity = target;

    const spot = resolveSpot(stage.spot ?? (stage.spawn && !stage.spawn.truck ? stage.spawn.spot : null));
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

    mission.timer = stage.timeLimit ?? 0;
    mission.deadline = stage.timeLimit ? simClock.now + stage.timeLimit : 0;

    applyEffects(stage.onStart);
    updateHUD();
}

// Re-spawns the cars of every *earlier* stage when a retry resumes mid-mission: a delivery stage binds to the car its
// theft stage spawned, so without this the resumed job would have nothing to deliver.
function replaySpawns(index) {
    const def = mission.definition;
    for (let i = 0; i < index; i++) {
        const s = def.stages[i];
        if (!s.spawn) continue;
        if (s.spawn.truck) {
            spawnEntity(s.truck, s.spawn.truck);
            spawnEntity(s.entity ?? 'van', s.spawn.target);
        } else {
            spawnEntity(s.entity ?? 'car', s.spawn);
        }
    }
}

/**
 * Starts a mission by id. Stage 0's entities are spawned *before* the briefing opens, so a headless caller (and the
 * `cars.test.js` retry assertion) sees `mission.targetEntity` immediately.
 */
export function startMission(id, { retry = false } = {}) {
    const def = missionById(id);
    if (!def) return false;
    clearMissionCars();

    // Answering the phone after a failure resumes the stage you failed on, even without the explicit retry flag:
    // `story.retry` is the player's intent to try again.
    const resume = retry || (story.retry && story.retry.id === id);
    const resumeStage = resume ? (story.retry?.stage ?? 0) : 0;

    mission.active = true;
    mission.id = id;
    mission.definition = def;
    mission.phase = 'briefing';
    mission.params = {};
    mission.failReason = '';
    mission.entities = {};
    mission.pins = [];
    mission.alerted = false;
    replaySpawns(resumeStage);
    prepareStage(resumeStage);

    const graph = resume && def.retry.intro ? def.retry.intro : def.briefing;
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
        dt,
        spot: resolveSpot,
        entity: (tag) => (tag ? (mission.entities[tag] ?? null) : null)
    };
}

export function advanceStage() {
    const def = mission.definition;
    if (!def) return;
    const next = mission.stage + 1;
    if (next >= def.stages.length) {
        completeMission();
        return;
    }
    mission.phase = 'active';
    prepareStage(next);
    emit(OP.banner, mission.objective, '', mission.kind === 'kill' ? '#d23a2a' : '#ffd400', 'job');
}

export function failMission(reason) {
    if (!mission.active) return;
    story.retry = { id: mission.id, stage: mission.stage };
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

export function completeMission() {
    const def = mission.definition;
    if (!def) return;
    const cash = def.rewards.cash + (mission.params.payout ?? 0);
    mission.active = false;
    mission.phase = 'idle';
    mission.completedCount++;
    if (!story.completed.includes(def.id)) story.completed.push(def.id);
    for (const [k, v] of Object.entries(def.rewards.flags)) setFlag(k, v);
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

    const chained = chainedMissions(def.id);
    clearMissionCars();
    mission.id = null;
    mission.definition = null;
    mission.stageDef = null;
    updateHUD();
    for (const m of chained) startMission(m.id);
}

export function updateMissions(dt) {
    // A death flags the mission 'aborted' but leaves it active (combat.js never touches mission state beyond that).
    // Resolve it here *before* the active-branch, otherwise the mission stays active forever: no payphone can be
    // answered, the booth art stays grey and the HUD job line never clears.
    if (mission.phase === 'aborted') failMission(mission.failReason || 'MISSION ABORTED');
    if (!mission.active) {
        updatePayphones(dt);
        return;
    }
    if (game.dialogue && game.dialogue.mode === 'modal') return;
    if (mission.phase === 'briefing') {
        if (dlg.active) return;
        mission.phase = 'active';
    }
    if (mission.deadline) {
        mission.timer = Math.max(0, mission.deadline - simClock.now);
        if (mission.timer <= 0) {
            failMission('TIME UP');
            return;
        }
    }
    const stage = mission.stageDef;
    if (!stage) return;

    if (stage.kind === 'talk') {
        if (dlg.lastCompleted === stage.graph) {
            dlg.lastCompleted = null;
            advanceStage();
        } else if (!dlg.active) openDialogue(stage.graph, { missionId: mission.id });
        return;
    }
    if (stage.failIf?.entityDestroyed) {
        const t = mission.entities[stage.entity ?? 'car'];
        if (t && t.hp <= 0) {
            failMission('THE TARGET WAS DESTROYED');
            return;
        }
    }
    // The marker rides along with a moving target (a stolen car, a boss, the tow truck).
    const t = mission.targetEntity;
    if (t && stage.kind !== 'go_to' && stage.kind !== 'stunt_jump') {
        mission.targetX = t.x;
        mission.targetY = t.y;
        mission.targetLevel = t.level ?? 0;
        mission.targetZ = t.z ?? 0;
    }
    if (evalStage(stage, api(dt))) advanceStage();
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
    return availableMissions().find((m) => m.trigger.kind === 'payphone') ?? null;
}

// The legacy payphone loop, preserved bit-for-bit: the ringing cadence is part of the golden-run event totals.
function updatePayphones(dt) {
    const jobs = availableMissions().filter((m) => m.trigger.kind === 'payphone');
    for (const ph of payphones) {
        // Stamped for the nav arrow / booth art: does this booth hand out work right now? (The renderer reads the flag
        // instead of importing the mission registry, which keeps the draw path free of the sim's module graph.)
        ph.hasJob = jobs.some((m) => m.trigger.spot === payphoneSpotId(ph));
        ph.ringPhase += dt;
        const d = Math.hypot(player.x - ph.x, player.y - ph.y);
        const ringing = ph.ringPhase % PHONE_RING_PERIOD < PHONE_RING_ON;
        if (ringing && !ph.wasRinging) audio.phoneRing(ph.x, ph.y);
        ph.wasRinging = ringing;
        if (!player.inCar && d < 44 && player.deadTimer <= 0) {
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
        if (m.trigger.kind !== 'contact') continue;
        if (story.completed.includes(m.id) || !requiresMet(m)) continue;
        const spot = resolveSpot(m.trigger.spot);
        if (spot && Math.hypot(player.x - spot.x, player.y - spot.y) <= CONTACT_RANGE) return { mission: m, spot };
    }
    return null;
}

/** Contextual prompt for the HUD: `[ENTER] TALK TO THE DENTIST`, or ''. */
export function missionPrompt(touch = game.touchMode) {
    if (mission.active) return '';
    const near = contactMissionNearby();
    if (!near) return '';
    const who = contactById(near.mission.giver);
    return `${touch ? '[TAP]' : '[ENTER]'} TALK TO ${who ? who.name : 'CONTACT'}`;
}

/** Context action hook: true when the press was consumed by starting a contact mission. */
export function storyContextAction() {
    const near = contactMissionNearby();
    if (!near) return false;
    return startMission(near.mission.id);
}

/** Full reset for a new run / populateWorld(): no active stage, no pins, no dialogue, no progress. */
export function resetMissions() {
    clearMissionCars();
    mission.active = false;
    mission.phase = 'idle';
    mission.id = null;
    mission.definition = null;
    mission.stageDef = null;
    mission.stage = 0;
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
    mission.retryStage = 0;
    dlg.active = false;
    dlg.graphId = null;
    dlg.nodeId = null;
    dlg.lastCompleted = null;
    game.dialogue = null;
}

export { missionList, spotLabel, dialogueAdvance, dialogueClose, dlg };
