import { game, mission } from '../../state.js';
import { addCrime, setWanted } from '../../heat.js';
import { useFavor } from '../consequences/favors.js';
import { rolodex } from '../consequences/rolodex.js';
import { addApb, clearApb } from '../consequences/world.js';
import { bridgeRow } from '../consequences/favors.js';
import { forceBridgeForMission } from '../barge.js';
import { OP, emit } from '../events.js';
import { contactById, dialogueById } from './registry.js';
import { evalCondition } from './conditions.js';
import { resolveLocation, spotLabel } from './spots.js';
import { queueCall } from './calls.js';
import { spawnOrSchedule } from './spawn.js';
import { addRep, conditionCtx, markSeen, setFlag } from './story.js';

// --- DIALOGUE WALKER (headless) ---
// The graph is data; this module walks it and applies effects. It never touches the DOM and never draws a random
// number: the shell (src/dialogue/) renders whatever `dialogueNode()` returns and calls back in.
export const dlg = {
    active: false,
    graphId: null,
    nodeId: null,
    lastCompleted: null, // graph id whose final node set `completes: true`
    ctx: null
};

// The node the walker is on. A choice may carry a `when` condition (time of day, a flag, a briefing knob): hidden
// choices are filtered out here so the shell's choice indexes and `dialogueChoose(index)` always agree. Nodes with no
// gated choice are returned as-is (same object every call).
export function dialogueNode() {
    if (!dlg.active) return null;
    const graph = dialogueById(dlg.graphId);
    const node = graph ? (graph.nodes[dlg.nodeId] ?? null) : null;
    if (!node || !node.choices.some((c) => c.when)) return node;
    const ctx = conditionCtx();
    return { ...node, choices: node.choices.filter((c) => !c.when || evalCondition(c.when, ctx)) };
}

export function openDialogue(graphId, ctx = {}) {
    const graph = dialogueById(graphId);
    if (!graph || !graph.entry) return false;
    dlg.active = true;
    dlg.graphId = graphId;
    dlg.ctx = ctx;
    dlg.nodeId = null;
    enterNode(graph.entry);
    game.dialogue = { mode: graph.mode, graphId };
    emit(OP.dialogue, graphId, graph.mode);
    return true;
}

// Moves the walker to `id` and applies that node's own effects (a "map tip" node, a bark line, a flag stamp).
function enterNode(id) {
    dlg.nodeId = id;
    const node = dialogueNode();
    if (node && node.effects.length) applyEffects(node.effects);
    return node;
}

// Applies a list of effects. Used by dialogue choices, a step's `onStart` and a mission's reward effects.
export function applyEffects(effects = []) {
    for (const e of effects) {
        switch (e.type) {
            case 'set_flag':
                setFlag(e.key, e.value ?? 1);
                break;
            case 'add_respect':
                addRep(e.npcId, e.amount ?? 0);
                break;
            case 'mission_param':
                mission.params[e.key] = e.delta != null ? (mission.params[e.key] ?? 0) + e.delta : e.value;
                break;
            case 'set_objective':
                mission.objective = e.text;
                mission.title = e.text;
                emit(OP.hudDirty);
                break;
            case 'add_money':
                mission.params.payout = (mission.params.payout ?? 0) + (e.amount ?? 0);
                break;
            case 'map_tip': {
                const spot = resolveLocation(e.at);
                const id = e.at?.type === 'landmark' ? e.at.id : null;
                mission.params.tip = id;
                if (spot) emit(OP.pager, `MAP TIP: ${id ? spotLabel(id) : 'LOCATION'} MARKED`);
                break;
            }
            case 'bark':
                emit(OP.bark, e.speaker, e.mood || 'neutral', e.text);
                break;
            case 'add_wanted': {
                const scale = e.scale ? (mission.params.heat ?? 1) : 1;
                addCrime(e.source || 'scripted', { amount: (e.amount ?? 1) * scale });
                break;
            }
            case 'set_wanted':
                setWanted(e.stars);
                break;
            case 'add_apb':
                addApb(e.model, e.durationHours);
                break;
            case 'clear_apb':
                clearApb(e.model);
                break;
            // Rolodex menu choices (runtime-built graphs only; never in mission data)
            case 'use_favor':
                useFavor(e.favorId);
                break;
            case 'answer_briefing':
                rolodex.pending = e.missionId;
                break;
            case 'spawn_entity':
                // an effect (here, or in a choice) can only place something into a mission that is running
                if (mission.active) spawnOrSchedule(e.handle, e);
                break;
            case 'queue_call':
                queueCall(e);
                break;
            case 'lift_bridge':
                if (!forceBridgeForMission(bridgeRow(e.bridge), e.holdSec ?? 0))
                    emit(OP.pager, "THE BRIDGE WON'T GO UP RIGHT NOW");
                break;
            case 'banner':
                emit(OP.banner, e.title, e.sub || '', e.color || '#ffd400', e.variant || 'job');
                break;
            case 'pager':
                emit(OP.pager, e.text);
                break;
            default:
                break;
        }
    }
}

function closeOn(node) {
    if (node.completes) {
        dlg.lastCompleted = dlg.graphId;
        markSeen(dlg.graphId);
    }
    const graphId = dlg.graphId;
    dlg.active = false;
    dlg.graphId = null;
    dlg.nodeId = null;
    dlg.ctx = null;
    game.dialogue = null;
    emit(OP.dialogueClose, graphId);
    emit(OP.hudDirty);
}

// Moves past a line-less step: to `next`, or closes. A node with choices never auto-advances.
export function dialogueAdvance() {
    const node = dialogueNode();
    if (!node) return null;
    if (node.choices.length) return node;
    if (node.next) return enterNode(node.next);
    closeOn(node);
    return null;
}

export function dialogueChoose(index) {
    const node = dialogueNode();
    if (!node) return null;
    const choice = node.choices[index];
    if (!choice) return null;
    applyEffects(choice.effects);
    const target = choice.next ?? node.next ?? null;
    if (target) return enterNode(target);
    closeOn(node);
    return null;
}

export function dialogueClose() {
    const node = dialogueNode();
    if (node) closeOn(node);
}

// Convenience for the shell: the speaker record of the current node.
export function dialogueSpeaker() {
    const node = dialogueNode();
    return node ? contactById(node.speaker) : null;
}

export { contactById };
